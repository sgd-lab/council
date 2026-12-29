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

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const MODELS_DEV_URL = 'https://models.dev/api.json';
export const MODELS_DEV_TTL_MS = 24 * 60 * 60 * 1000;
export const MODELS_DEV_TIMEOUT_MS = 8_000;

const DEFAULT_CACHE_PATH = path.resolve(process.cwd(), '.council-workspaces', 'cache', 'models_dev.json');
const DEFAULT_OVERRIDES_PATH = path.resolve(process.cwd(), '.council-workspaces', 'model_reasoning_overrides.json');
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

type OverlayEntry = Omit<ReasoningSupport, 'source'>;

const LV_5 = ['minimal', 'low', 'medium', 'high', 'xhigh'];
const LV_4X = ['low', 'medium', 'high', 'xhigh'];
const LV_4 = ['minimal', 'low', 'medium', 'high'];
const LV_3 = ['low', 'medium', 'high'];
const LV_4M = ['low', 'medium', 'high', 'max'];
const LV_SUBQ = ['low', 'high', 'max'];

const eff = (levels: string[], def: string): OverlayEntry => ({
  supported: true,
  mode: 'effort',
  levels,
  default: def,
});
const FIXED_ENTRY: OverlayEntry = { supported: true, mode: 'fixed', levels: [], default: null };
const NONE_ENTRY: OverlayEntry = { supported: false, mode: 'none', levels: [], default: null };

const OVERLAY_GROUPS: Array<[string[], OverlayEntry]> = [
  [['gemini-4-hydrogen', 'gemini-4-neon'], eff(LV_4X, 'high')],
  [['gemini-4-carbon', 'gemini-4-argon'], eff(LV_3, 'medium')],
  [['gemini-3.1-pro-preview', 'gemini-2.5-pro', 'claude-opus-4-1'], eff(LV_3, 'high')],
  [['gemini-3-flash-preview'], eff(LV_4, 'high')],
  [['gemini-3.1-flash-lite'], eff(LV_4, 'minimal')],
  [['gemini-2.5-flash', 'gpt-5'], eff(LV_4, 'medium')],
  [['gpt-5-mini'], eff(LV_4, 'low')],
  [['subq-savant-1.4', 'subq-savant-latest'], eff(LV_SUBQ, 'high')],
  [['subq-snap-1.3', 'subq-snap-latest', 'gpt-4o', 'gpt-4o-mini'], NONE_ENTRY],
  [['deepseek-r1', 'deepseek-reasoner', 'qwq'], FIXED_ENTRY],
  [['claude-opus-4-5', 'claude-sonnet-4-5'], eff(LV_4M, 'high')],
  [['claude-sonnet-4-0', 'claude-3-7-sonnet', 'o3', 'o4-mini'], eff(LV_3, 'medium')],
  [['claude-haiku-4-5'], eff(LV_3, 'low')],
];

export const LOCAL_REASONING_OVERLAY: Record<string, OverlayEntry> = Object.fromEntries(
  OVERLAY_GROUPS.flatMap(([ids, cfg]) => ids.map((id) => [id, cfg])),
);

const EFFORT_CAPABLE_PROVIDERS = new Set([
  'openai', 'google', 'gemini', 'anthropic', 'subq', 'coarena', 'crowllm',
  'openrouter', 'ollama', 'lmstudio', 'custom', 'xai', 'x-ai', 'groq',
  'together', 'fireworks', 'cerebras',
]);

const AGGREGATOR_PREFIX_RE =
  /^(?:models\/|gemini:|openai:|anthropic:|openrouter:|ollama:|lmstudio:|custom:|subq:|coarena:|crowllm:|openai\/|anthropic\/|google\/|deepseek\/|x-ai\/|xai\/|meta-llama\/|qwen\/|mistralai\/|z-ai\/|moonshotai\/|minimax\/|nvidia\/|cohere\/)/i;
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

let liveCacheIndex: SnapshotIndex | null = null;
let liveCacheLoadedFromDisk = false;
let liveCacheMtimeMs: number | null = null;

let snapshotIndex: SnapshotIndex | null = null;
let snapshotLoaded = false;

interface OverridesCacheEntry {
  checkedAtMs: number;
  mtimeMs: number | null;
  size: number | null;
  overrides: Record<string, ReasoningOverrideEntry>;
  lowerMap: Map<string, ReasoningOverrideEntry>;
}

const OVERRIDES_STAT_TTL_MS = 1_000;
const overridesCache = new Map<string, OverridesCacheEntry>();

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
  liveCacheIndex = null;
  liveCacheLoadedFromDisk = false;
  liveCacheMtimeMs = null;
  snapshotIndex = null;
  snapshotLoaded = false;
  overridesCache.clear();
  inFlightSync = null;
  lastSyncError = undefined;
}

const getCachePath = () => cachePathOverride ?? DEFAULT_CACHE_PATH;
const getOverridesPath = () => overridesPathOverride ?? DEFAULT_OVERRIDES_PATH;
const getSnapshotPath = () => snapshotPathOverride ?? DEFAULT_SNAPSHOT_PATH;

function supportOf(
  mode: ReasoningMode,
  source: ReasoningSource,
  levels: string[] = [],
  def: string | null = null,
): ReasoningSupport {
  return {
    supported: mode !== 'none',
    mode,
    levels: mode === 'toggle' ? ['off', 'on'] : levels,
    default: mode === 'toggle' ? (def ?? 'on') : mode === 'effort' ? def : null,
    source,
  };
}

function hasExplicitReasoningOptions(entry: ModelsDevSnapshotModel): boolean {
  return 'reasoning_options' in entry && entry.reasoning_options !== undefined;
}

function buildIndex(data: ModelsDevSnapshot): SnapshotIndex {
  const byProviderAndModel = new Map<string, ModelsDevSnapshotModel>();
  const byModelId = new Map<string, ModelsDevSnapshotModel>();
  const byCanonicalId = new Map<string, ModelsDevSnapshotModel>();
  let modelCount = 0;

  const setPreferExplicit = (map: Map<string, ModelsDevSnapshotModel>, key: string, model: ModelsDevSnapshotModel) => {
    if (!map.has(key) || hasExplicitReasoningOptions(model)) map.set(key, model);
  };

  const providerEntries = Object.entries(data.providers ?? {});
  for (const [providerKey, provider] of providerEntries) {
    const pKey = providerKey.toLowerCase();
    for (const [modelKey, model] of Object.entries(provider.models ?? {})) {
      modelCount += 1;
      const keyLower = modelKey.toLowerCase();
      const idLower = (model.id || modelKey).toLowerCase();
      byProviderAndModel.set(`${pKey}::${keyLower}`, model);
      byProviderAndModel.set(`${pKey}::${idLower}`, model);
      setPreferExplicit(byModelId, keyLower, model);
      setPreferExplicit(byModelId, idLower, model);
      if (model.canonical_model_id) {
        setPreferExplicit(byCanonicalId, model.canonical_model_id.toLowerCase(), model);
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

function loadIndexFromFile(filePath: string): { index: SnapshotIndex; mtimeMs: number } | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as ModelsDevSnapshot;
    if (parsed && typeof parsed === 'object' && parsed.providers) {
      return { index: buildIndex(parsed), mtimeMs: stat.mtimeMs };
    }
  } catch {
  }
  return null;
}

function ensureLiveCacheLoaded(): SnapshotIndex | null {
  if (liveCacheLoadedFromDisk) return liveCacheIndex;
  liveCacheLoadedFromDisk = true;
  const loaded = loadIndexFromFile(getCachePath());
  if (loaded) {
    liveCacheIndex = loaded.index;
    liveCacheMtimeMs = loaded.mtimeMs;
  }
  return liveCacheIndex;
}

function ensureSnapshotLoaded(): SnapshotIndex | null {
  if (snapshotLoaded) return snapshotIndex;
  snapshotLoaded = true;
  snapshotIndex = loadIndexFromFile(getSnapshotPath())?.index ?? null;
  return snapshotIndex;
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
  const base = { syncing: Boolean(inFlightSync), ...(lastSyncError ? { lastError: lastSyncError } : {}) };
  const live = ensureLiveCacheLoaded();
  if (live) {
    const syncedAtMs = live.generatedAt ? Date.parse(live.generatedAt) : liveCacheMtimeMs;
    const ageMs = syncedAtMs && Number.isFinite(syncedAtMs) ? Math.max(0, Date.now() - syncedAtMs) : null;
    return {
      source: 'live_cache',
      lastSyncedAt: live.generatedAt ?? (liveCacheMtimeMs ? new Date(liveCacheMtimeMs).toISOString() : null),
      cacheAgeMs: ageMs,
      stale: ageMs !== null ? ageMs > MODELS_DEV_TTL_MS : false,
      providerCount: live.providerCount,
      modelCount: live.modelCount,
      ...base,
    };
  }
  const snap = ensureSnapshotLoaded();
  return {
    source: snap ? 'snapshot' : 'none',
    lastSyncedAt: snap?.generatedAt ?? null,
    cacheAgeMs: null,
    stale: true,
    providerCount: snap?.providerCount ?? 0,
    modelCount: snap?.modelCount ?? 0,
    ...base,
  };
}

export async function syncModelsDevCache(
  force = false,
  fetchImpl: typeof fetch = fetch,
): Promise<ModelsDevMeta> {
  if (inFlightSync) return inFlightSync;
  const currentMeta = getModelsDevMeta();
  if (!force && currentMeta.source === 'live_cache' && !currentMeta.stale) return currentMeta;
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
      if (!res.ok) throw new Error(`models.dev HTTP ${res.status}`);
      const compact = compactModelsDevPayload((await res.json()) as unknown);
      if (!cachePathOverride) ensureRootDir();
      atomicWriteFile(getCachePath(), JSON.stringify(compact, null, 2));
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
    if (cleaned && !candidates.includes(cleaned)) candidates.push(cleaned);
  };

  const initial = modelId.trim().toLowerCase();
  if (!initial) return [];
  add(initial);

  let stripped = initial;
  for (let i = 0; i < 3; i++) {
    const next = stripped.replace(AGGREGATOR_PREFIX_RE, '');
    if (next === stripped) break;
    stripped = next;
    add(stripped);
  }

  for (const c of [...candidates]) {
    const noVariant = c.replace(VARIANT_SUFFIX_RE, '');
    if (noVariant !== c) {
      add(noVariant);
      add(noVariant.replace(AGGREGATOR_PREFIX_RE, ''));
    }
  }

  for (const c of [...candidates]) {
    const noDate = c.replace(DATE_SUFFIX_RE, '');
    if (noDate !== c) add(noDate);
    const noShortDate = c.replace(/-\d{4}$/, '');
    if (noShortDate !== c && noShortDate.length >= 6) add(noShortDate);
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
  if (reasoningFlag === false) return supportOf('none', source);

  if (Array.isArray(reasoningOptions)) {
    const levels = normalizeEffortList(reasoningOptions);
    if (levels.length === 0) return supportOf(reasoningFlag === true ? 'fixed' : 'none', source);
    if (levels.length === 2 && levels.includes('on') && levels.includes('off')) {
      return supportOf('toggle', source);
    }
    return supportOf('effort', source, levels, pickDefaultEffort(levels));
  }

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

    if (rawType === 'none' || rawType === 'fixed') return supportOf(rawType, source);
    if (rawType === 'toggle' || rawType === 'boolean') {
      const def =
        typeof obj.default === 'boolean'
          ? obj.default ? 'on' : 'off'
          : typeof obj.default === 'string' && normalizeEffortToken(obj.default) === 'off'
            ? 'off'
            : 'on';
      return supportOf('toggle', source, [], def);
    }
    if (rawType === 'effort' || rawValues !== undefined) {
      if (rawValues && rawValues.length === 0) return supportOf('fixed', source);
      const levels = rawValues ? normalizeEffortList(rawValues) : [...LV_3];
      return supportOf('effort', source, levels, pickDefaultEffort(levels, obj.default));
    }
  }

  if (reasoningFlag === true && reasoningOptions === undefined) {
    return EFFORT_CAPABLE_PROVIDERS.has(providerId.trim().toLowerCase())
      ? supportOf('effort', source, [...LV_3], 'medium')
      : supportOf('fixed', source);
  }

  return null;
}

function parseProviderApiReasoning(
  rawMeta: Record<string, unknown> | undefined,
  providerId: string,
): ReasoningSupport | null {
  if (!rawMeta || typeof rawMeta !== 'object') return null;

  if ('reasoning_options' in rawMeta && rawMeta.reasoning_options !== undefined) {
    const parsed = parseReasoningOptionsField(
      rawMeta.reasoning_options,
      typeof rawMeta.reasoning === 'boolean' ? rawMeta.reasoning : true,
      'provider_api',
      providerId,
    );
    if (parsed) return parsed;
  }

  const explicitArray =
    (Array.isArray(rawMeta.thinking_levels) && rawMeta.thinking_levels) ||
    (Array.isArray(rawMeta.supportedThinkingLevels) && rawMeta.supportedThinkingLevels) ||
    (Array.isArray(rawMeta.reasoning_effort) && rawMeta.reasoning_effort) ||
    null;

  if (explicitArray) {
    if (explicitArray.length === 0) {
      return supportOf(rawMeta.reasoning === true ? 'fixed' : 'none', 'provider_api');
    }
    const levels = normalizeEffortList(explicitArray);
    if (levels.length > 0) return supportOf('effort', 'provider_api', levels, pickDefaultEffort(levels));
  }

  if (Array.isArray(rawMeta.supported_parameters)) {
    const params = rawMeta.supported_parameters
      .filter((p): p is string => typeof p === 'string')
      .map((p) => p.trim().toLowerCase());
    if (params.includes('reasoning_effort')) return supportOf('effort', 'provider_api', [...LV_3], 'medium');
    if (params.includes('enable_thinking')) return supportOf('toggle', 'provider_api');
    if (params.includes('reasoning') || params.includes('include_reasoning')) {
      return supportOf('effort', 'provider_api', [...LV_3], 'medium');
    }
  }

  if (rawMeta.capabilities && typeof rawMeta.capabilities === 'object') {
    const caps = rawMeta.capabilities as Record<string, unknown>;
    if (caps.reasoning === false || caps.thinking === false) return supportOf('none', 'provider_api');
    if (Array.isArray(caps.reasoning_effort) && caps.reasoning_effort.length > 0) {
      const levels = normalizeEffortList(caps.reasoning_effort);
      if (levels.length > 0) return supportOf('effort', 'provider_api', levels, pickDefaultEffort(levels));
    }
    if (caps.reasoning === true || caps.thinking === true) {
      return supportOf('effort', 'provider_api', [...LV_3], 'medium');
    }
  }

  if (typeof rawMeta.reasoning === 'boolean') {
    return rawMeta.reasoning
      ? parseReasoningOptionsField(undefined, true, 'provider_api', providerId)
      : supportOf('none', 'provider_api');
  }
  if (rawMeta.reasoning && typeof rawMeta.reasoning === 'object') {
    return parseReasoningOptionsField(rawMeta.reasoning, true, 'provider_api', providerId);
  }

  return null;
}

function lookupInIndex(
  index: SnapshotIndex,
  providerId: string,
  candidates: string[],
): ModelsDevSnapshotModel | null {
  const base = providerId.trim().toLowerCase();
  const aliases = base === 'gemini' ? [base, 'google'] : base === 'xai' ? [base, 'x-ai'] : [base];
  for (const p of aliases) {
    for (const c of candidates) {
      const hit = index.byProviderAndModel.get(`${p}::${c}`);
      if (hit) return hit;
    }
  }
  for (const map of [index.byModelId, index.byCanonicalId]) {
    for (const c of candidates) {
      const hit = map.get(c);
      if (hit) return hit;
    }
  }
  return null;
}

function resolveUserOverride(override: ReasoningOverrideEntry): ReasoningSupport | null {
  if (!override || override.mode === 'auto') return null;
  if (override.mode === 'none' || override.mode === 'fixed' || override.mode === 'toggle') {
    return supportOf(override.mode, 'user_override');
  }
  const levels = override.levels && override.levels.length > 0 ? normalizeEffortList(override.levels) : [...LV_3];
  return supportOf('effort', 'user_override', levels, pickDefaultEffort(levels));
}

export function resolveReasoningSupport(input: ResolveReasoningSupportInput): ReasoningSupport {
  const { providerId, modelId, rawProviderMeta } = input;
  const effectiveOverride = input.userOverride ?? getReasoningOverride(modelId);
  if (effectiveOverride && effectiveOverride.mode !== 'auto') {
    const fromOverride = resolveUserOverride(effectiveOverride);
    if (fromOverride) return fromOverride;
  }

  const fromProviderApi = parseProviderApiReasoning(rawProviderMeta, providerId);
  if (fromProviderApi) return fromProviderApi;

  const candidates = normalizeModelIdCandidates(modelId);
  for (const c of candidates) {
    if (Object.prototype.hasOwnProperty.call(LOCAL_REASONING_OVERLAY, c)) {
      const hit = LOCAL_REASONING_OVERLAY[c];
      return { ...hit, levels: [...hit.levels], source: 'snapshot' };
    }
  }

  const liveIndex = ensureLiveCacheLoaded();
  if (liveIndex) {
    const hit = lookupInIndex(liveIndex, providerId, candidates);
    if (hit) {
      const parsed = parseReasoningOptionsField(hit.reasoning_options, hit.reasoning, 'models_dev', providerId);
      if (parsed) return parsed;
    }
  }

  const snapIndex = ensureSnapshotLoaded();
  if (snapIndex) {
    const hit = lookupInIndex(snapIndex, providerId, candidates);
    if (hit) {
      const parsed = parseReasoningOptionsField(hit.reasoning_options, hit.reasoning, 'snapshot', providerId);
      if (parsed) return parsed;
    }
  }

  return supportOf('none', 'unknown');
}

export interface ModelsDevLimitsResult {
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  source: 'models_dev';
}

export interface ModelsDevPricingResult {
  inputPer1M: number;
  outputPer1M: number;
  cachedInputPer1M: number;
  source: 'models_dev';
}

export function lookupModelsDevEntry(
  providerId: string,
  modelId: string,
): { entry: ModelsDevSnapshotModel; source: 'live_cache' | 'snapshot' } | null {
  const candidates = normalizeModelIdCandidates(modelId);
  if (candidates.length === 0) return null;
  const liveIndex = ensureLiveCacheLoaded();
  if (liveIndex) {
    const hit = lookupInIndex(liveIndex, providerId, candidates);
    if (hit) return { entry: hit, source: 'live_cache' };
  }
  const snapIndex = ensureSnapshotLoaded();
  if (snapIndex) {
    const hit = lookupInIndex(snapIndex, providerId, candidates);
    if (hit) return { entry: hit, source: 'snapshot' };
  }
  return null;
}

function extractModelsDevLimitsFromHit(hit: ModelsDevSnapshotModel | null): ModelsDevLimitsResult | null {
  if (!hit?.limit || typeof hit.limit !== 'object') return null;
  const inputTokenLimit =
    typeof hit.limit.context === 'number' && Number.isFinite(hit.limit.context) && hit.limit.context > 0
      ? Math.floor(hit.limit.context)
      : undefined;
  const outputTokenLimit =
    typeof hit.limit.output === 'number' && Number.isFinite(hit.limit.output) && hit.limit.output > 0
      ? Math.floor(hit.limit.output)
      : undefined;
  if (inputTokenLimit === undefined && outputTokenLimit === undefined) return null;
  return {
    ...(inputTokenLimit !== undefined ? { inputTokenLimit } : {}),
    ...(outputTokenLimit !== undefined ? { outputTokenLimit } : {}),
    source: 'models_dev',
  };
}

export function getModelsDevLimits(
  providerId: string,
  modelId: string,
): ModelsDevLimitsResult | null {
  const candidates = normalizeModelIdCandidates(modelId);
  if (candidates.length === 0) return null;
  const liveIndex = ensureLiveCacheLoaded();
  if (liveIndex) {
    const res = extractModelsDevLimitsFromHit(lookupInIndex(liveIndex, providerId, candidates));
    if (res) return res;
  }
  const snapIndex = ensureSnapshotLoaded();
  if (snapIndex) {
    const res = extractModelsDevLimitsFromHit(lookupInIndex(snapIndex, providerId, candidates));
    if (res) return res;
  }
  return null;
}

function extractModelsDevPricingFromHit(hit: ModelsDevSnapshotModel | null): ModelsDevPricingResult | null {
  if (!hit?.cost || typeof hit.cost !== 'object') return null;
  const rawIn = hit.cost.input;
  const rawOut = hit.cost.output;
  const hasIn = typeof rawIn === 'number' && Number.isFinite(rawIn) && rawIn >= 0;
  const hasOut = typeof rawOut === 'number' && Number.isFinite(rawOut) && rawOut >= 0;
  if (!hasIn && !hasOut) return null;
  const inputPer1M = hasIn ? rawIn : 0;
  const outputPer1M = hasOut ? rawOut : 0;
  const rawCached = hit.cost.cache_read;
  const cachedInputPer1M =
    typeof rawCached === 'number' && Number.isFinite(rawCached) && rawCached >= 0
      ? rawCached
      : inputPer1M * 0.25;
  return {
    inputPer1M,
    outputPer1M,
    cachedInputPer1M,
    source: 'models_dev',
  };
}

export function getModelsDevPricing(
  providerId: string,
  modelId: string,
): ModelsDevPricingResult | null {
  const candidates = normalizeModelIdCandidates(modelId);
  if (candidates.length === 0) return null;
  const liveIndex = ensureLiveCacheLoaded();
  if (liveIndex) {
    const res = extractModelsDevPricingFromHit(lookupInIndex(liveIndex, providerId, candidates));
    if (res) return res;
  }
  const snapIndex = ensureSnapshotLoaded();
  if (snapIndex) {
    const res = extractModelsDevPricingFromHit(lookupInIndex(snapIndex, providerId, candidates));
    if (res) return res;
  }
  return null;
}

interface OverridesFileSchema {
  version: number;
  overrides: Record<string, ReasoningOverrideEntry>;
}

function buildOverridesCacheEntry(
  overrides: Record<string, ReasoningOverrideEntry>,
  mtimeMs: number | null,
  size: number | null,
  checkedAtMs = Date.now(),
): OverridesCacheEntry {
  const lowerMap = new Map<string, ReasoningOverrideEntry>();
  for (const [k, v] of Object.entries(overrides)) {
    lowerMap.set(k.toLowerCase(), v);
  }
  return { checkedAtMs, mtimeMs, size, overrides, lowerMap };
}

function loadOverridesEntry(filePath: string, forceStatCheck = false): OverridesCacheEntry {
  const resolvedPath = path.resolve(filePath);
  const now = Date.now();
  const cached = overridesCache.get(resolvedPath);
  if (!forceStatCheck && cached && now - cached.checkedAtMs < OVERRIDES_STAT_TTL_MS) {
    return cached;
  }

  let mtimeMs: number | null = null;
  let size: number | null = null;
  try {
    const stat = fs.statSync(resolvedPath, { throwIfNoEntry: false });
    if (stat) {
      mtimeMs = stat.mtimeMs;
      size = stat.size;
    }
  } catch {
    mtimeMs = null;
    size = null;
  }

  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
    cached.checkedAtMs = now;
    return cached;
  }

  if (mtimeMs === null) {
    const empty = buildOverridesCacheEntry({}, null, null, now);
    overridesCache.set(resolvedPath, empty);
    return empty;
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(resolvedPath, 'utf8')) as Partial<OverridesFileSchema>;
    if (parsed && typeof parsed === 'object' && parsed.overrides && typeof parsed.overrides === 'object') {
      const entry = buildOverridesCacheEntry({ ...parsed.overrides }, mtimeMs, size, now);
      overridesCache.set(resolvedPath, entry);
      return entry;
    }
  } catch {
  }
  const empty = buildOverridesCacheEntry({}, mtimeMs, size, now);
  overridesCache.set(resolvedPath, empty);
  return empty;
}

export function loadReasoningOverrides(
  filePath = getOverridesPath(),
  options?: { revalidate?: boolean },
): Record<string, ReasoningOverrideEntry> {
  return { ...loadOverridesEntry(filePath, options?.revalidate === true).overrides };
}

export function getReasoningOverride(
  modelId: string,
  filePath = getOverridesPath(),
): ReasoningOverrideEntry | undefined {
  const entry = loadOverridesEntry(filePath);
  return entry.overrides[modelId] ?? entry.lowerMap.get(modelId.toLowerCase());
}

export function saveReasoningOverride(
  modelId: string,
  entry: Omit<ReasoningOverrideEntry, 'updatedAt'> & { updatedAt?: string },
  filePath = getOverridesPath(),
): Record<string, ReasoningOverrideEntry> {
  const key = modelId.trim();
  if (!key) throw new Error('modelId is required for reasoning override');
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
  if (!overridesPathOverride && filePath === DEFAULT_OVERRIDES_PATH) ensureRootDir();
  atomicWriteFile(filePath, JSON.stringify({ version: 1, overrides } satisfies OverridesFileSchema, null, 2));

  const resolvedPath = path.resolve(filePath);
  let mtimeMs: number | null = null;
  let size: number | null = null;
  try {
    const stat = fs.statSync(resolvedPath, { throwIfNoEntry: false });
    if (stat) {
      mtimeMs = stat.mtimeMs;
      size = stat.size;
    }
  } catch {
  }
  overridesCache.set(resolvedPath, buildOverridesCacheEntry({ ...overrides }, mtimeMs, size));
  return overrides;
}
