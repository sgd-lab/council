import { z } from 'zod';
import type {
  CouncilSession,
  LlmProviderId,
  MemberRole,
  ModelCatalogEntry,
  RoutingPresetId,
  RoutingSettings,
  RoutingTaskKind,
} from '../../src/council/types';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import type { ModelCatalogSnapshot } from '../../src/council/modelCapabilities';
import {
  filterConfiguredCallableModels,
  type ProviderConfiguredFlags,
} from '../../src/council/subAgentAllocator';
import { getAppSetting, setAppSetting } from '../chatsDb';
import { isAirGapEnabled, isLoopbackHost } from '../airGapGuard';
import {
  getResolvedProviderBaseUrl,
  isProviderConfiguredInStore,
  LLM_PROVIDER_IDS,
} from '../providerKeyStore';
import {
  lookupModelPricing,
  setSoftCapThresholdProvider,
} from '../costLedger';
import { providerCircuitBreaker } from './providerCircuitBreaker';

export const ROUTING_SETTING_KEYS = {
  enabled: 'routing.enabled',
  preset: 'routing.preset',
  taskOverrides: 'routing.taskOverrides',
  downgradeThresholdPct: 'routing.downgradeThresholdPct',
  cacheLlmEnabled: 'cache.llmEnabled',
  cachePolicy: 'cache.policy',
} as const;

export const ROUTING_PRESET_IDS: readonly RoutingPresetId[] = ['fast', 'balanced', 'max_rigor'] as const;

export const ROUTING_TASK_KINDS: readonly RoutingTaskKind[] = [
  'scouting',
  'extraction',
  'compaction',
  'authoring',
  'audit',
  'synthesis',
  'chat',
  'other',
] as const;

export const DEFAULT_ROUTING_SETTINGS: RoutingSettings = {
  enabled: true,
  preset: 'balanced',
  taskOverrides: {},
  downgradeThresholdPct: 0.8,
  cacheLlmEnabled: true,
  cachePolicy: 'deterministic',
};

const RoutingPresetSchema = z.enum(['fast', 'balanced', 'max_rigor']);
const CachePolicySchema = z.enum(['off', 'deterministic', 'auto']);
const TaskOverrideValueSchema = z.string().trim().min(1).max(200);

export const RoutingSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  preset: RoutingPresetSchema.default('balanced'),
  taskOverrides: z
    .partialRecord(z.enum(['scouting', 'extraction', 'compaction', 'authoring', 'audit', 'synthesis', 'chat', 'other']), TaskOverrideValueSchema)
    .default({}),
  downgradeThresholdPct: z.number().min(0.5).max(0.99).default(0.8),
  cacheLlmEnabled: z.boolean().default(true),
  cachePolicy: CachePolicySchema.default('deterministic'),
});

export const RoutingSettingsPatchSchema = z.object({
  enabled: z.boolean().optional(),
  preset: RoutingPresetSchema.optional(),
  taskOverrides: z
    .record(z.string(), z.string().trim().max(200).nullable())
    .optional(),
  downgradeThresholdPct: z.number().min(0.5).max(0.99).optional(),
  cacheLlmEnabled: z.boolean().optional(),
  cachePolicy: CachePolicySchema.optional(),
});

export interface RoutingPresetDescriptor {
  id: RoutingPresetId;
  label: string;
  tagline: string;
  description: string;
}

export const ROUTING_PRESET_DESCRIPTORS: readonly RoutingPresetDescriptor[] = [
  {
    id: 'fast',
    label: 'Fast',
    tagline: 'Lowest cost & latency',
    description: 'Uses budget, mini, or free/local models across every pipeline stage.',
  },
  {
    id: 'balanced',
    label: 'Balanced',
    tagline: 'Cheap scouts, strong synthesis',
    description:
      'Routes scouting, extraction, and compaction to low-cost models; authoring, audit, and synthesis to strong models; keeps your chosen model for chat.',
  },
  {
    id: 'max_rigor',
    label: 'Max rigor',
    tagline: 'Flagship verification',
    description: 'Assigns strongest available reasoning models across authoring, critique, audit, and synthesis.',
  },
] as const;

let routingReadWarned = false;

function normalizeTaskOverrides(
  raw: unknown,
): Partial<Record<RoutingTaskKind, string>> {
  const out: Partial<Record<RoutingTaskKind, string>> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const allowed = new Set<string>(ROUTING_TASK_KINDS);
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!allowed.has(key)) continue;
    if (typeof value !== 'string') continue;
    const clean = value.trim();
    if (!clean) continue;
    out[key as RoutingTaskKind] = clean.slice(0, 200);
  }
  return out;
}

export function normalizeRoutingPreset(raw: unknown): RoutingPresetId {
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase();
    if (clean === 'fast' || clean === 'rapid' || clean === 'rapid_brief' || clean === 'quick') {
      return 'fast';
    }
    if (clean === 'max_rigor' || clean === 'max-rigor' || clean === 'rigor' || clean === 'deep_investigation' || clean === 'exhaustive') {
      return 'max_rigor';
    }
    if (clean === 'balanced' || clean === 'deep' || clean === 'default') {
      return 'balanced';
    }
  }
  return 'balanced';
}

export function getRoutingSettings(): RoutingSettings {
  try {
    const enabled = getAppSetting<boolean>(ROUTING_SETTING_KEYS.enabled);
    const preset = getAppSetting<string>(ROUTING_SETTING_KEYS.preset);
    const taskOverrides = getAppSetting<Record<string, string>>(ROUTING_SETTING_KEYS.taskOverrides);
    const downgradeThresholdPct = getAppSetting<number>(ROUTING_SETTING_KEYS.downgradeThresholdPct);
    const cacheLlmEnabled = getAppSetting<boolean>(ROUTING_SETTING_KEYS.cacheLlmEnabled);
    const cachePolicy = getAppSetting<string>(ROUTING_SETTING_KEYS.cachePolicy);

    const normalizedThreshold =
      typeof downgradeThresholdPct === 'number' && Number.isFinite(downgradeThresholdPct)
        ? Math.round(Math.min(0.99, Math.max(0.5, downgradeThresholdPct)) * 1000) / 1000
        : DEFAULT_ROUTING_SETTINGS.downgradeThresholdPct;

    const parsed = RoutingSettingsSchema.safeParse({
      enabled: typeof enabled === 'boolean' ? enabled : DEFAULT_ROUTING_SETTINGS.enabled,
      preset:
        typeof preset === 'string' && (ROUTING_PRESET_IDS as readonly string[]).includes(preset)
          ? preset
          : DEFAULT_ROUTING_SETTINGS.preset,
      taskOverrides: normalizeTaskOverrides(taskOverrides),
      downgradeThresholdPct: normalizedThreshold,
      cacheLlmEnabled:
        typeof cacheLlmEnabled === 'boolean'
          ? cacheLlmEnabled
          : DEFAULT_ROUTING_SETTINGS.cacheLlmEnabled,
      cachePolicy:
        cachePolicy === 'off' || cachePolicy === 'deterministic' || cachePolicy === 'auto'
          ? cachePolicy
          : DEFAULT_ROUTING_SETTINGS.cachePolicy,
    });
    if (parsed.success) {
      return parsed.data;
    }
    return { ...DEFAULT_ROUTING_SETTINGS, taskOverrides: {} };
  } catch (err) {
    if (!routingReadWarned) {
      routingReadWarned = true;
      console.warn(
        '[routing] Using default routing settings (app_settings unavailable):',
        err instanceof Error ? err.message : String(err),
      );
    }
    return { ...DEFAULT_ROUTING_SETTINGS, taskOverrides: {} };
  }
}

export function updateRoutingSettings(
  patch: Partial<Omit<RoutingSettings, 'taskOverrides'>> & {
    taskOverrides?: Record<string, string | null | undefined>;
  },
): RoutingSettings {
  const validatedPatch = RoutingSettingsPatchSchema.parse(patch);
  const current = getRoutingSettings();

  const nextOverrides: Partial<Record<RoutingTaskKind, string>> = { ...current.taskOverrides };
  if (validatedPatch.taskOverrides !== undefined) {
    const allowed = new Set<string>(ROUTING_TASK_KINDS);
    for (const [k, v] of Object.entries(validatedPatch.taskOverrides)) {
      if (!allowed.has(k)) continue;
      if (v === null || v === undefined || v.trim() === '') {
        delete nextOverrides[k as RoutingTaskKind];
      } else {
        nextOverrides[k as RoutingTaskKind] = v.trim();
      }
    }
  }

  const nextThreshold =
    validatedPatch.downgradeThresholdPct !== undefined
      ? Math.round(Math.min(0.99, Math.max(0.5, validatedPatch.downgradeThresholdPct)) * 1000) / 1000
      : current.downgradeThresholdPct;

  const next: RoutingSettings = RoutingSettingsSchema.parse({
    enabled: validatedPatch.enabled ?? current.enabled,
    preset: validatedPatch.preset ?? current.preset,
    taskOverrides: nextOverrides,
    downgradeThresholdPct: nextThreshold,
    cacheLlmEnabled: validatedPatch.cacheLlmEnabled ?? current.cacheLlmEnabled,
    cachePolicy: validatedPatch.cachePolicy ?? current.cachePolicy,
  });

  setAppSetting(ROUTING_SETTING_KEYS.enabled, next.enabled);
  setAppSetting(ROUTING_SETTING_KEYS.preset, next.preset);
  setAppSetting(ROUTING_SETTING_KEYS.taskOverrides, next.taskOverrides);
  setAppSetting(ROUTING_SETTING_KEYS.downgradeThresholdPct, next.downgradeThresholdPct);
  setAppSetting(ROUTING_SETTING_KEYS.cacheLlmEnabled, next.cacheLlmEnabled);
  setAppSetting(ROUTING_SETTING_KEYS.cachePolicy, next.cachePolicy);
  routingReadWarned = false;
  return next;
}

// Register soft-cap threshold provider into costLedger (avoids circular import).
setSoftCapThresholdProvider(() => getRoutingSettings().downgradeThresholdPct);

export function isLocalProviderForAirGap(provider: LlmProviderId): boolean {
  if (provider === 'ollama' || provider === 'lmstudio') return true;
  if (provider === 'custom') {
    const baseUrl = getResolvedProviderBaseUrl('custom');
    if (!baseUrl) return false;
    try {
      return isLoopbackHost(new URL(baseUrl).hostname);
    } catch {
      return false;
    }
  }
  return false;
}

export function getAllProviderConfiguredMap(
  catalogSnapshot?: Pick<
    ModelCatalogSnapshot,
    'geminiConfigured' | 'coarenaConfigured' | 'subqConfigured' | 'crowllmConfigured' | 'providerCounts'
  >,
): Record<LlmProviderId, boolean> {
  const map = {} as Record<LlmProviderId, boolean>;
  for (const id of LLM_PROVIDER_IDS) {
    const fromCounts = catalogSnapshot?.providerCounts?.[id]?.configured;
    if (typeof fromCounts === 'boolean') {
      map[id] = fromCounts;
    } else if (id === 'gemini' && catalogSnapshot) {
      map[id] = Boolean(catalogSnapshot.geminiConfigured || isProviderConfiguredInStore('gemini'));
    } else if (id === 'coarena' && catalogSnapshot) {
      map[id] = Boolean(catalogSnapshot.coarenaConfigured || isProviderConfiguredInStore('coarena'));
    } else if (id === 'subq' && catalogSnapshot) {
      map[id] = Boolean(catalogSnapshot.subqConfigured || isProviderConfiguredInStore('subq'));
    } else if (id === 'crowllm' && catalogSnapshot) {
      map[id] = Boolean(catalogSnapshot.crowllmConfigured || isProviderConfiguredInStore('crowllm'));
    } else {
      map[id] = isProviderConfiguredInStore(id);
    }
  }
  return map;
}

export function getUnhealthyProviderIds(nowMs = Date.now()): LlmProviderId[] {
  const snapshots = providerCircuitBreaker.getAllSnapshots(nowMs);
  const unhealthy: LlmProviderId[] = [];
  for (const snap of snapshots) {
    if (snap.state === 'OPEN') {
      unhealthy.push(snap.provider);
    }
  }
  return unhealthy;
}

export function mapRoleToTaskKind(role: MemberRole): RoutingTaskKind {
  switch (role) {
    case 'scout':
    case 'strategist':
      return 'scouting';
    case 'extractor':
      return 'extraction';
    case 'author':
      return 'authoring';
    case 'auditor':
      return 'audit';
    case 'coordinator':
      return 'synthesis';
    case 'monitor':
    case 'narrator':
      return 'compaction';
    default:
      return 'other';
  }
}

export function mapStageToTaskKind(stage?: string): RoutingTaskKind {
  const s = String(stage ?? '').trim().toLowerCase();
  if (!s) return 'other';
  if (/(scout|search|discovery|gap_fill|plan)/.test(s)) return 'scouting';
  if (/(extract|matrix|rerank|claim_decomp)/.test(s)) return 'extraction';
  if (/(compact|summar|narrat|monitor)/.test(s)) return 'compaction';
  if (/(audit|verif|nli|critique|storm|remediat)/.test(s)) return 'audit';
  if (/(synth|monograph|final)/.test(s)) return 'synthesis';
  if (/(author|chapter|edit|draft|report_edit|targeted)/.test(s)) return 'authoring';
  if (/(chat|qa)/.test(s)) return 'chat';
  return 'other';
}

export function resolveEffectiveRoutingPreset(
  session?: Pick<CouncilSession, 'routingPreset' | 'modelPolicy' | 'researchMode'> | null,
  settings?: RoutingSettings,
): RoutingPresetId {
  const fromSession = session?.routingPreset ?? session?.modelPolicy?.routingPreset;
  if (fromSession && (ROUTING_PRESET_IDS as readonly string[]).includes(fromSession)) {
    return fromSession;
  }
  const effectiveSettings = settings ?? getRoutingSettings();
  return effectiveSettings.preset;
}

function blendedPricePer1M(entry: ModelCatalogEntry): number {
  const provider = entry.provider ?? getProviderFromModelId(entry.id);
  const pricing = lookupModelPricing(provider, entry.id);
  if (pricing.pricingSource === 'local_free') return 0;
  // Blend 3:1 input:output (typical research workload weighting)
  return (pricing.inputPer1M * 3 + pricing.outputPer1M) / 4;
}

function isFlagshipHint(id: string): boolean {
  return /(carbon|neon|argon|opus|sonnet-4|gpt-5(?!-mini|-nano)|gpt-4\.1(?!-mini|-nano)|gpt-4o(?!-mini)|o3(?!-mini)|o4|r1|savant|pro|reasoning)/i.test(
    id,
  );
}

function isBudgetHint(id: string): boolean {
  return /(flash-lite|nano|mini|haiku|snap|fast|hydrogen|flash|:free$)/i.test(id);
}

function scoreModelForTaskAndPreset(
  entry: ModelCatalogEntry,
  task: RoutingTaskKind,
  preset: RoutingPresetId,
  requestedModel: string,
  preferDistinctFromModel?: string,
): number {
  const blended = blendedPricePer1M(entry);
  const id = entry.id.toLowerCase();
  let score = 50;

  if (preset === 'fast') {
    if (entry.tier === 'fast') score += 45;
    else if (entry.tier === 'default') score += 22;
    else score += 4;
    if (isBudgetHint(id)) score += 16;
    if (blended === 0) score += 20;
    else score += Math.max(0, 18 - blended * 3);
  } else if (preset === 'balanced') {
    if (task === 'scouting' || task === 'extraction' || task === 'compaction') {
      if (entry.tier === 'fast') score += 42;
      else if (entry.tier === 'default') score += 26;
      else score += 6;
      if (isBudgetHint(id)) score += 14;
      if (blended === 0) score += 14;
      else score += Math.max(0, 15 - blended * 2.5);
    } else if (task === 'authoring' || task === 'audit' || task === 'synthesis') {
      if (entry.tier === 'deep') score += 42;
      else if (entry.tier === 'default') score += 26;
      else score += 8;
      if (isFlagshipHint(id)) score += 14;
      if (entry.id === requestedModel) score += 6;
    } else {
      // chat / other keep user's chosen model
      if (entry.id === requestedModel) score += 200;
      if (entry.tier === 'default') score += 20;
      else if (entry.tier === 'deep') score += 14;
      else score += 10;
    }
  } else {
    // max_rigor
    if (task === 'authoring' || task === 'audit' || task === 'synthesis') {
      if (entry.tier === 'deep') score += 50;
      else if (entry.tier === 'default') score += 24;
      else score += 2;
      if (isFlagshipHint(id)) score += 20;
    } else {
      if (entry.tier === 'deep') score += 34;
      else if (entry.tier === 'default') score += 30;
      else score += 6;
      if (isFlagshipHint(id)) score += 12;
    }
  }

  if (entry.discoveredLive) score += 6;
  if (preferDistinctFromModel && entry.id !== preferDistinctFromModel && task === 'audit') {
    const reqProv = getProviderFromModelId(preferDistinctFromModel);
    const candProv = entry.provider ?? getProviderFromModelId(entry.id);
    if (candProv !== reqProv) score += 10;
    else score += 5;
  }

  return score;
}

export interface ResolveTaskModelParams {
  task: RoutingTaskKind;
  requestedModel: string;
  preset?: RoutingPresetId;
  settings?: RoutingSettings;
  session?: Pick<CouncilSession, 'routingPreset' | 'modelPolicy' | 'defaultModel' | 'researchMode'> | null;
  catalog: ModelCatalogEntry[];
  providerConfigured?: Partial<Record<LlmProviderId, boolean>>;
  unhealthyProviders?: Iterable<LlmProviderId>;
  airGapEnabled?: boolean;
  isExplicitOverride?: boolean;
  preferDistinctFromModel?: string;
}

export interface ResolvedTaskModelResult {
  model: string;
  provider: LlmProviderId;
  preset: RoutingPresetId;
  source: 'override' | 'task_override' | 'preset' | 'requested' | 'fallback';
  reason: string;
}

export function resolveTaskModel(params: ResolveTaskModelParams): ResolvedTaskModelResult {
  const settings = params.settings ?? getRoutingSettings();
  const preset = params.preset ?? resolveEffectiveRoutingPreset(params.session, settings);
  const requested = params.requestedModel?.trim() || params.session?.defaultModel || 'gemini-4-hydrogen';
  const requestedProvider = getProviderFromModelId(requested);

  // Explicit user pin or routing disabled: keep caller's requested model untouched.
  if (params.isExplicitOverride || !settings.enabled) {
    return {
      model: requested,
      provider: requestedProvider,
      preset,
      source: params.isExplicitOverride ? 'override' : 'requested',
      reason: params.isExplicitOverride
        ? 'Explicit model override honored.'
        : 'Cost & quality routing is disabled; keeping requested model.',
    };
  }

  const providerConfigured = params.providerConfigured ?? getAllProviderConfiguredMap();
  const unhealthyProviders = params.unhealthyProviders ?? getUnhealthyProviderIds();
  const airGapEnabled = params.airGapEnabled ?? isAirGapEnabled();

  const pool = filterConfiguredCallableModels({
    catalog: params.catalog,
    geminiConfigured: Boolean(providerConfigured.gemini),
    coarenaConfigured: Boolean(providerConfigured.coarena),
    subqConfigured: Boolean(providerConfigured.subq),
    crowllmConfigured: Boolean(providerConfigured.crowllm),
    openaiConfigured: Boolean(providerConfigured.openai),
    anthropicConfigured: Boolean(providerConfigured.anthropic),
    openrouterConfigured: Boolean(providerConfigured.openrouter),
    ollamaConfigured: Boolean(providerConfigured.ollama),
    lmstudioConfigured: Boolean(providerConfigured.lmstudio),
    customConfigured: Boolean(providerConfigured.custom),
    providerConfigured,
    unhealthyProviders,
    airGapEnabled,
    isProviderLocal: isLocalProviderForAirGap,
    modelPolicy: params.session?.modelPolicy,
  });

  if (pool.length === 0) {
    return {
      model: requested,
      provider: requestedProvider,
      preset,
      source: 'fallback',
      reason: airGapEnabled
        ? 'No healthy local models available in Air-Gap mode; retaining requested model.'
        : 'No healthy configured models found in catalog; retaining requested model.',
    };
  }

  const overrideId = settings.taskOverrides?.[params.task]?.trim();
  if (overrideId) {
    const matched = pool.find((m) => m.id === overrideId);
    if (matched) {
      const provider = matched.provider ?? getProviderFromModelId(matched.id);
      return {
        model: matched.id,
        provider,
        preset,
        source: 'task_override',
        reason: `Per-task override for ${params.task} (${matched.shortLabel || matched.id}).`,
      };
    }
  }

  // For Balanced preset on chat/other, honor user's chosen model if available in pool.
  if (preset === 'balanced' && (params.task === 'chat' || params.task === 'other')) {
    const requestedInPool = pool.find((m) => m.id === requested);
    if (requestedInPool) {
      const provider = requestedInPool.provider ?? getProviderFromModelId(requestedInPool.id);
      return {
        model: requestedInPool.id,
        provider,
        preset,
        source: 'requested',
        reason: `Balanced preset preserves chosen model for ${params.task}.`,
      };
    }
  }

  const ranked = [...pool].sort((a, b) => {
    const diff =
      scoreModelForTaskAndPreset(b, params.task, preset, requested, params.preferDistinctFromModel) -
      scoreModelForTaskAndPreset(a, params.task, preset, requested, params.preferDistinctFromModel);
    if (diff !== 0) return diff;
    return a.id.localeCompare(b.id);
  });

  const best = ranked[0];
  const provider = best.provider ?? getProviderFromModelId(best.id);
  return {
    model: best.id,
    provider,
    preset,
    source: 'preset',
    reason: `Routed ${params.task} via ${preset} preset to ${best.shortLabel || best.id}.`,
  };
}

export function buildSessionRoutingAllocationParams(
  catalogSnapshot: ModelCatalogSnapshot,
  session?: Pick<CouncilSession, 'routingPreset' | 'modelPolicy' | 'researchMode'> | null,
): ProviderConfiguredFlags & {
  unhealthyProviders: LlmProviderId[];
  airGapEnabled: boolean;
  isProviderLocal: (provider: LlmProviderId) => boolean;
  routingPreset?: RoutingPresetId;
  taskOverrides?: Partial<Record<RoutingTaskKind, string>>;
} {
  const settings = getRoutingSettings();
  const providerConfigured = getAllProviderConfiguredMap(catalogSnapshot);
  const preset = settings.enabled ? resolveEffectiveRoutingPreset(session, settings) : undefined;
  return {
    geminiConfigured: providerConfigured.gemini,
    coarenaConfigured: providerConfigured.coarena,
    subqConfigured: providerConfigured.subq,
    crowllmConfigured: providerConfigured.crowllm,
    openaiConfigured: providerConfigured.openai,
    anthropicConfigured: providerConfigured.anthropic,
    openrouterConfigured: providerConfigured.openrouter,
    ollamaConfigured: providerConfigured.ollama,
    lmstudioConfigured: providerConfigured.lmstudio,
    customConfigured: providerConfigured.custom,
    providerConfigured,
    unhealthyProviders: getUnhealthyProviderIds(),
    airGapEnabled: isAirGapEnabled(),
    isProviderLocal: isLocalProviderForAirGap,
    routingPreset: preset,
    taskOverrides: settings.enabled ? settings.taskOverrides : undefined,
  };
}
