import crypto from 'node:crypto';
import type { LlmProviderId, ThinkingLevelOption } from '../../src/council/types';
import type { LlmTokenUsage } from '../llmProviderClient';
import { TwoTierCache, type TwoTierCacheOptions } from './unifiedCache';

export type LlmCachePolicy = 'off' | 'deterministic' | 'auto';

export const DETERMINISTIC_CACHE_STAGES = new Set([
  'nli_verification',
  'matrix_extraction',
  'claim_decomposition',
  'rerank',
  'storm',
]);

export const LLM_CACHE_TTL_MS = {
  nli_verification: 24 * 60 * 60_000,
  matrix_extraction: 24 * 60 * 60_000,
  claim_decomposition: 6 * 60 * 60_000,
  rerank: 6 * 60 * 60_000,
  storm: 6 * 60 * 60_000,
  default: 6 * 60 * 60_000,
} as const;

export interface LlmResponseCacheKeyInput {
  provider: LlmProviderId | string;
  model: string;
  thinkingLevel: ThinkingLevelOption | string;
  jsonMode: boolean;
  responseSchema?: Record<string, unknown>;
  cachedPrefixContent?: string;
  cachedPrefixHash?: string;
  systemInstruction: string;
  contents: string;
  /** Optional structured multi-turn history hashed canonically into the key. */
  messages?: Array<{ role: string; content: string }>;
  /** Optional tool definitions hashed canonically into the key. */
  tools?: unknown;
  /** Optional sampling temperature (included in hash when provided). */
  temperature?: number | null;
  maxOutputTokens?: number;
}

export interface LlmCacheEligibilityInput {
  jsonMode: boolean;
  stage?: string;
  cachePolicy?: LlmCachePolicy;
  bypassCache?: boolean;
  temperature?: number | null;
  cacheEnabled?: boolean;
}

export interface CachedLlmResponse {
  text: string;
  usedModel: string;
  thinkingText?: string;
  finishReason?: string;
  fallbackNote?: string;
  truncated?: boolean;
  usage?: LlmTokenUsage;
  promptTokensEstimate: number;
  completionTokensEstimate: number;
  cachedAt: string;
}

function stableJsonStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJsonStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableJsonStringify(obj[k])}`)
    .join(',')}}`;
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function normalizeLlmCacheStage(stage?: string): string {
  return String(stage ?? '')
    .trim()
    .toLowerCase();
}

function matchesDeterministicStage(stage?: string): boolean {
  const norm = normalizeLlmCacheStage(stage);
  if (!norm) return false;
  if (DETERMINISTIC_CACHE_STAGES.has(norm)) return true;
  for (const allowed of DETERMINISTIC_CACHE_STAGES) {
    if (norm.startsWith(`${allowed}:`) || norm.startsWith(`${allowed}_`) || norm.startsWith(`${allowed}-`)) {
      return true;
    }
  }
  return false;
}

/**
 * Strict cacheability gate:
 * - Never caches when `bypassCache === true`, `cacheEnabled === false`, or `cachePolicy === 'off'`.
 * - Never caches high-temperature calls (`temperature > 0.2`).
 * - Caches when `temperature <= 0.2`, `cachePolicy === 'auto'`, `jsonMode === true`, or `stage` is one of
 *   `['nli_verification', 'matrix_extraction', 'claim_decomposition', 'rerank', 'storm']`.
 * - When `cachePolicy === 'deterministic'`, deterministic/low-temp/json/stage calls are cached
 *   (and untagged calls without explicit temperature remain uncached unless `jsonMode` or deterministic stage).
 */
export function isLlmCallCacheable(input: LlmCacheEligibilityInput): boolean {
  if (input.bypassCache) return false;
  if (input.cacheEnabled === false) return false;
  if (input.cachePolicy === 'off') return false;
  if (typeof input.temperature === 'number' && Number.isFinite(input.temperature) && input.temperature > 0.2) {
    return false;
  }
  if (typeof input.temperature === 'number' && Number.isFinite(input.temperature) && input.temperature <= 0.2) {
    return true;
  }
  if (input.jsonMode) return true;
  if (matchesDeterministicStage(input.stage)) return true;
  // In 'auto' mode without an explicit <= 0.2 temperature, do not cache untagged default-temp (0.35+) creative calls
  return false;
}

export function resolveLlmCacheTtlMs(stage?: string): number {
  const norm = normalizeLlmCacheStage(stage);
  if (
    norm === 'nli_verification' ||
    norm.startsWith('nli_verification:') ||
    norm.startsWith('nli_verification_') ||
    norm.startsWith('nli_verification-')
  ) {
    return LLM_CACHE_TTL_MS.nli_verification;
  }
  if (
    norm === 'matrix_extraction' ||
    norm.startsWith('matrix_extraction:') ||
    norm.startsWith('matrix_extraction_') ||
    norm.startsWith('matrix_extraction-')
  ) {
    return LLM_CACHE_TTL_MS.matrix_extraction;
  }
  if (norm === 'claim_decomposition' || norm.startsWith('claim_decomposition')) {
    return LLM_CACHE_TTL_MS.claim_decomposition;
  }
  if (norm === 'rerank' || norm.startsWith('rerank')) {
    return LLM_CACHE_TTL_MS.rerank;
  }
  if (norm === 'storm' || norm.startsWith('storm')) {
    return LLM_CACHE_TTL_MS.storm;
  }
  return LLM_CACHE_TTL_MS.default;
}

export function computeLlmResponseCacheKey(input: LlmResponseCacheKeyInput): string {
  const responseSchemaHash = input.responseSchema
    ? sha256Hex(stableJsonStringify(input.responseSchema))
    : '';
  const cachedPrefixHash = input.cachedPrefixHash
    ? input.cachedPrefixHash.trim()
    : input.cachedPrefixContent?.trim()
      ? sha256Hex(input.cachedPrefixContent.trim())
      : '';

  const normalizedMessages =
    Array.isArray(input.messages) && input.messages.length > 0
      ? input.messages.map((m) => ({
          role: String(m.role ?? '').trim().toLowerCase(),
          content: String(m.content ?? ''),
        }))
      : null;

  const payload: Record<string, unknown> = {
    provider: String(input.provider).trim().toLowerCase(),
    model: String(input.model).trim(),
    thinkingLevel: String(input.thinkingLevel ?? 'AUTO').trim().toUpperCase(),
    jsonMode: Boolean(input.jsonMode),
    responseSchemaHash,
    cachedPrefixHash,
    systemInstruction: input.systemInstruction ?? '',
    contents: input.contents ?? '',
    maxOutputTokens: typeof input.maxOutputTokens === 'number' ? input.maxOutputTokens : null,
  };
  if (normalizedMessages) {
    payload.messages = normalizedMessages;
  }
  if (input.tools !== undefined && input.tools !== null) {
    payload.toolsHash = sha256Hex(stableJsonStringify(input.tools));
  }
  if (typeof input.temperature === 'number' && Number.isFinite(input.temperature)) {
    payload.temperature = Math.round(input.temperature * 10_000) / 10_000;
  }

  return sha256Hex(stableJsonStringify(payload));
}

/**
 * Safety invariant: NEVER cache truncated or empty responses.
 */
export function isCacheableLlmResponse(candidate: {
  text?: string | null;
  truncated?: boolean;
}): boolean {
  if (candidate.truncated === true) return false;
  if (typeof candidate.text !== 'string' || candidate.text.trim().length === 0) {
    return false;
  }
  return true;
}

export function createLlmResponseCache(
  options?: Partial<Omit<TwoTierCacheOptions, 'namespace'>> & { namespace?: string },
): TwoTierCache<CachedLlmResponse> {
  return new TwoTierCache<CachedLlmResponse>({
    namespace: options?.namespace ?? 'llm-responses',
    maxEntries: options?.maxEntries ?? 600,
    maxBytes: options?.maxBytes ?? 32 * 1024 * 1024,
    defaultTtlMs: options?.defaultTtlMs ?? LLM_CACHE_TTL_MS.default,
    defaultSwrMs: options?.defaultSwrMs,
    negativeTtlMs: options?.negativeTtlMs,
    persistToDisk: options?.persistToDisk ?? true,
    diskDir: options?.diskDir,
    maxDiskEntries: options?.maxDiskEntries ?? 2400,
    flushDebounceMs: options?.flushDebounceMs ?? 2_500,
    registerGlobally: options?.registerGlobally ?? true,
    nowFn: options?.nowFn,
  });
}

export const llmResponseCache = createLlmResponseCache({
  namespace: 'llm-responses',
  registerGlobally: true,
});
