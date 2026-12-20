import type { LlmProviderId, ModelCatalogEntry, SessionModelPolicy } from './types';

export type ModelErrorKind =
  | 'tier_quota'
  | 'rate_limit'
  | 'unavailable'
  | 'auth'
  | 'context_overflow'
  | 'abort'
  | 'unknown';

export interface ClassifiedModelError {
  kind: ModelErrorKind;
  retryable: boolean;
  quarantineMs: number;
  suggestedFreeModels: string[];
  reason: string;
}

interface QuarantineRecord {
  untilMs: number;
  reason: string;
  kind: ModelErrorKind;
}

export const MAX_MODEL_QUARANTINE_ENTRIES = 256;
const modelQuarantineMap = new Map<string, QuarantineRecord>();

function sweepQuarantineMap(nowMs: number): void {
  for (const [id, rec] of modelQuarantineMap.entries()) {
    if (nowMs >= rec.untilMs) {
      modelQuarantineMap.delete(id);
    }
  }
  while (modelQuarantineMap.size >= MAX_MODEL_QUARANTINE_ENTRIES) {
    const oldestKey = modelQuarantineMap.keys().next().value;
    if (!oldestKey) break;
    modelQuarantineMap.delete(oldestKey);
  }
}

export function getModelQuarantineSize(): number {
  return modelQuarantineMap.size;
}

export function quarantineModel(
  modelId: string,
  reason: string,
  durationMs: number,
  kind: ModelErrorKind = 'unavailable',
  nowMs = Date.now(),
): void {
  if (modelQuarantineMap.size >= MAX_MODEL_QUARANTINE_ENTRIES - 1) {
    sweepQuarantineMap(nowMs);
  } else if (modelQuarantineMap.has(modelId)) {
    modelQuarantineMap.delete(modelId);
  }
  const untilMs = durationMs === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : nowMs + Math.max(1_000, durationMs);
  modelQuarantineMap.set(modelId, { untilMs, reason, kind });
}

export function isModelQuarantined(modelId: string, nowMs = Date.now()): boolean {
  const rec = modelQuarantineMap.get(modelId);
  if (!rec) return false;
  if (nowMs >= rec.untilMs) {
    modelQuarantineMap.delete(modelId);
    return false;
  }
  return true;
}

export function getQuarantinedModelIds(nowMs = Date.now()): string[] {
  const out: string[] = [];
  for (const [id, rec] of modelQuarantineMap.entries()) {
    if (nowMs >= rec.untilMs) {
      modelQuarantineMap.delete(id);
    } else {
      out.push(id);
    }
  }
  return out;
}

export function clearModelQuarantine(modelId?: string): void {
  if (modelId) {
    modelQuarantineMap.delete(modelId);
  } else {
    modelQuarantineMap.clear();
  }
}

export function extractSuggestedModelsFromError(errMsg: string): string[] {
  const match = errMsg.match(
    /free accounts can use\s+([^"}\n]+?)(?:\.(?:\s|$|"|})|["}\n]|$)/i,
  );
  if (!match) return [];
  return match[1]
    .split(/,|\band\b/i)
    .map((s) => s.replace(/^[\s"'[\]()]+|[\s"'[\]()]+$/g, '').trim())
    .filter((s) => s.length >= 2);
}

export function classifyModelError(err: unknown): ClassifiedModelError {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const lower = msg.toLowerCase();

  if (
    (err instanceof Error && err.name === 'AbortError') ||
    lower.includes('aborted') ||
    lower.includes('cancelled')
  ) {
    return {
      kind: 'abort',
      retryable: false,
      quarantineMs: 0,
      suggestedFreeModels: [],
      reason: 'Request aborted',
    };
  }

  const suggestedFreeModels = extractSuggestedModelsFromError(msg);

  if (
    /\b402\b/.test(msg) ||
    /not part of the free tier|insufficient_quota|payment required|upgrade your plan|billing details|paid tier/i.test(
      msg,
    )
  ) {
    return {
      kind: 'tier_quota',
      retryable: true,
      quarantineMs: Number.POSITIVE_INFINITY,
      suggestedFreeModels,
      reason: 'Model requires a paid tier or quota is exhausted (HTTP 402)',
    };
  }

  if (
    /\b429\b/.test(msg) ||
    /rate.?limit|resource_exhausted|too many requests|quota exceeded/i.test(msg)
  ) {
    return {
      kind: 'rate_limit',
      retryable: true,
      quarantineMs: 60_000,
      suggestedFreeModels,
      reason: 'Model hit rate limit (HTTP 429)',
    };
  }

  if (/\b401\b|\b403\b|invalid api key|unauthorized/i.test(msg)) {
    return {
      kind: 'auth',
      retryable: true,
      quarantineMs: 5 * 60_000,
      suggestedFreeModels,
      reason: 'Provider authentication rejected for model',
    };
  }

  if (
    /\b413\b/.test(msg) ||
    /context_length_exceeded|maximum context length|prompt is too long|input token count exceeds|request too large|token limit|exceeds the model'?s? (?:maximum )?context|too many tokens|reduce the length of the messages|context window(?: size)? exceeded|content_too_long|prompt_too_long|payload too large|maximum number of tokens/i.test(
      msg,
    )
  ) {
    return {
      kind: 'context_overflow',
      retryable: false,
      quarantineMs: 0,
      suggestedFreeModels: [],
      reason: 'Prompt exceeded model context window',
    };
  }

  if (
    /\b404\b|\b500\b|\b502\b|\b503\b|\b504\b|not found|not supported|empty response|overloaded|timeout|fetch failed|econnreset/i.test(
      msg,
    )
  ) {
    return {
      kind: 'unavailable',
      retryable: true,
      quarantineMs: 120_000,
      suggestedFreeModels,
      reason: 'Model temporarily unavailable or returned empty response',
    };
  }

  return {
    kind: 'unknown',
    retryable: true,
    quarantineMs: 30_000,
    suggestedFreeModels,
    reason: msg.slice(0, 140) || 'Model call failed',
  };
}

export function isContextOverflowError(err: unknown): boolean {
  return classifyModelError(err).kind === 'context_overflow';
}

function normalizeModelToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^(gemini|openai|anthropic|openrouter|ollama|lmstudio|custom|subq|coarena|crowllm):/, '')
    .replace(/[^a-z0-9]+/g, '');
}

export function matchCatalogModelsByNames(
  names: string[],
  catalog: ModelCatalogEntry[],
  providerFilter?: LlmProviderId,
): ModelCatalogEntry[] {
  if (names.length === 0) return [];
  const matched: ModelCatalogEntry[] = [];
  const seen = new Set<string>();

  const candidates = providerFilter
    ? catalog.filter((c) => getModelProvider(c.id, c) === providerFilter)
    : catalog;

  for (const name of names) {
    const target = normalizeModelToken(name);
    if (!target || target.length < 3) continue;

    let best: ModelCatalogEntry | undefined;
    let bestScore = 0;

    for (const entry of candidates) {
      const idNorm = normalizeModelToken(entry.id);
      const labelNorm = normalizeModelToken(entry.label);
      const shortNorm = normalizeModelToken(entry.shortLabel);

      let score = 0;
      if (idNorm === target || labelNorm === target || shortNorm === target) {
        score = 100;
      } else if (
        idNorm.includes(target) ||
        labelNorm.includes(target) ||
        shortNorm.includes(target)
      ) {
        score = 80;
      } else if (
        target.includes(shortNorm) &&
        shortNorm.length >= 4
      ) {
        score = 65;
      }

      if (score > bestScore) {
        bestScore = score;
        best = entry;
      }
    }

    if (best && !seen.has(best.id)) {
      seen.add(best.id);
      matched.push(best);
    }
  }

  return matched;
}

export function getModelProvider(modelId: string, entry?: ModelCatalogEntry): LlmProviderId {
  if (entry?.provider) return entry.provider;
  const lower = modelId.toLowerCase();
  if (lower.startsWith('openai:')) return 'openai';
  if (lower.startsWith('anthropic:')) return 'anthropic';
  if (lower.startsWith('openrouter:')) return 'openrouter';
  if (lower.startsWith('ollama:')) return 'ollama';
  if (lower.startsWith('lmstudio:')) return 'lmstudio';
  if (lower.startsWith('custom:')) return 'custom';
  if (lower.startsWith('subq:')) return 'subq';
  if (lower.startsWith('coarena:')) return 'coarena';
  if (lower.startsWith('crowllm:')) return 'crowllm';
  if (lower.startsWith('claude-')) return 'anthropic';
  if (/^(gpt-|o[134](?:-|$)|chatgpt-)/.test(lower)) return 'openai';
  return 'gemini';
}

export function buildFallbackModelCandidates(params: {
  primaryModel: string;
  catalog: ModelCatalogEntry[];
  policy?: SessionModelPolicy;
  geminiConfigured: boolean;
  coarenaConfigured: boolean;
  subqConfigured?: boolean;
  crowllmConfigured?: boolean;
  openaiConfigured?: boolean;
  anthropicConfigured?: boolean;
  openrouterConfigured?: boolean;
  ollamaConfigured?: boolean;
  lmstudioConfigured?: boolean;
  customConfigured?: boolean;
  suggestedFreeModels?: string[];
  extraFallbacks?: string[];
  maxCandidates?: number;
  nowMs?: number;
}): string[] {
  const nowMs = params.nowMs ?? Date.now();
  const maxCandidates = params.maxCandidates ?? 6;
  const blockedProviders = new Set(params.policy?.blockedProviders ?? []);
  const allowedSet =
    params.policy?.allowedModelIds && params.policy.allowedModelIds.length > 0
      ? new Set(params.policy.allowedModelIds)
      : null;

  const entryById = new Map<string, ModelCatalogEntry>();
  for (const m of params.catalog) {
    entryById.set(m.id, m);
  }

  const isProviderReady = (provider: LlmProviderId, entry?: ModelCatalogEntry): boolean => {
    if (blockedProviders.has(provider)) return false;
    switch (provider) {
      case 'coarena':
        return params.coarenaConfigured;
      case 'subq':
        return Boolean(params.subqConfigured);
      case 'crowllm':
        return Boolean(params.crowllmConfigured);
      case 'gemini':
        return params.geminiConfigured;
      case 'openai':
        return params.openaiConfigured !== undefined ? params.openaiConfigured : Boolean(entry?.available);
      case 'anthropic':
        return params.anthropicConfigured !== undefined ? params.anthropicConfigured : Boolean(entry?.available);
      case 'openrouter':
        return params.openrouterConfigured !== undefined ? params.openrouterConfigured : Boolean(entry?.available);
      case 'ollama':
        return params.ollamaConfigured !== undefined ? params.ollamaConfigured : Boolean(entry?.available);
      case 'lmstudio':
        return params.lmstudioConfigured !== undefined ? params.lmstudioConfigured : Boolean(entry?.available);
      case 'custom':
        return params.customConfigured !== undefined ? params.customConfigured : Boolean(entry?.available);
    }
  };

  const isAllowed = (id: string): boolean => {
    const entry = entryById.get(id);
    const provider = getModelProvider(id, entry);
    if (!isProviderReady(provider, entry)) return false;
    if (allowedSet && !allowedSet.has(id)) return false;
    return true;
  };

  const ordered: string[] = [];
  const seen = new Set<string>();
  const pushIfHealthy = (id: string) => {
    if (!id || seen.has(id)) return;
    if (!isAllowed(id)) return;
    if (isModelQuarantined(id, nowMs)) return;
    seen.add(id);
    ordered.push(id);
  };

  pushIfHealthy(params.primaryModel);

  if (params.suggestedFreeModels && params.suggestedFreeModels.length > 0) {
    const matched = matchCatalogModelsByNames(params.suggestedFreeModels, params.catalog);
    for (const m of matched) {
      pushIfHealthy(m.id);
    }
  }

  if (params.policy?.allowedModelIds) {
    for (const id of params.policy.allowedModelIds) {
      pushIfHealthy(id);
    }
  }

  const primaryProvider = getModelProvider(params.primaryModel, entryById.get(params.primaryModel));
  const preferredProvider = params.policy?.preferredProvider ?? primaryProvider;

  const sortedCatalog = [...params.catalog]
    .filter((m) => m.available)
    .sort((a, b) => {
      const aProv = getModelProvider(a.id, a);
      const bProv = getModelProvider(b.id, b);
      const aPref = aProv === preferredProvider ? 1 : 0;
      const bPref = bProv === preferredProvider ? 1 : 0;
      if (aPref !== bPref) return bPref - aPref;
      const aFree = a.requiresPaidKey ? 0 : 1;
      const bFree = b.requiresPaidKey ? 0 : 1;
      if (aFree !== bFree) return bFree - aFree;
      return 0;
    });

  for (const m of sortedCatalog) {
    pushIfHealthy(m.id);
  }

  for (const id of params.extraFallbacks ?? []) {
    pushIfHealthy(id);
  }

  return ordered.slice(0, maxCandidates);
}
