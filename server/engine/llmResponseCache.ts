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
  maxOutputTokens?: number;
}

export interface LlmCacheEligibilityInput {
  jsonMode: boolean;
  stage?: string;
  cachePolicy?: LlmCachePolicy;
  bypassCache?: boolean;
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
 * - Never caches when `bypassCache === true` or `cachePolicy === 'off'`.
 * - Caches when `cachePolicy === 'deterministic'`, `jsonMode === true`, or `stage` is one of
 *   `['nli_verification', 'matrix_extraction', 'claim_decomposition', 'rerank', 'storm']`.
 */
export function isLlmCallCacheable(input: LlmCacheEligibilityInput): boolean {
  if (input.bypassCache) return false;
  if (input.cachePolicy === 'off') return false;
  if (input.cachePolicy === 'deterministic') return true;
  if (input.jsonMode) return true;
  return matchesDeterministicStage(input.stage);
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

  const canonical = stableJsonStringify({
    provider: String(input.provider).trim().toLowerCase(),
    model: String(input.model).trim(),
    thinkingLevel: String(input.thinkingLevel ?? 'AUTO').trim().toUpperCase(),
    jsonMode: Boolean(input.jsonMode),
    responseSchemaHash,
    cachedPrefixHash,
    systemInstruction: input.systemInstruction ?? '',
    contents: input.contents ?? '',
    maxOutputTokens: typeof input.maxOutputTokens === 'number' ? input.maxOutputTokens : null,
  });

  return sha256Hex(canonical);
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
    flushDebounceMs: options?.flushDebounceMs ?? 0,
    registerGlobally: options?.registerGlobally ?? true,
    nowFn: options?.nowFn,
  });
}

export const llmResponseCache = createLlmResponseCache({
  namespace: 'llm-responses',
  registerGlobally: true,
});
