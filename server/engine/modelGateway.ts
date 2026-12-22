import type { ThinkingLevelOption } from '../../src/council/types';
import { normalizeThinkingLevel } from '../../src/council/protocol';
import {
  getGeminiClient,
  isDailyQuotaErrorMessage,
  isGeminiModelExhausted,
  markGeminiModelExhausted,
} from '../researchMesh';
import {
  getProviderFromModelId,
  isNonGeminiModelId,
  stripProviderPrefix,
} from '../../src/council/modelCapabilities';
import {
  buildFallbackModelCandidates,
  classifyModelError,
  quarantineModel,
} from '../../src/council/modelResilience';
import { getCachedModelCatalog } from '../modelCatalog';
import { getActiveModelPolicy } from '../coarenaFetchInterceptor';
import {
  callUniversalNonGeminiCompletion,
  extractGeminiUsage,
  getSameProviderChatFallbackModels,
  isKnownNonChatModelId,
  isLlmProviderConfigured,
  isTruncatedFinishReason,
  isUnsupportedCompletionsErrorMessage,
  llmRateScheduler,
  type LlmTokenUsage,
} from '../llmProviderClient';
import { BudgetExceededError } from '../costLedger';
import {
  DEFAULT_MODEL,
  FAST_MODEL,
  checkActiveBudgetBeforeLlmCall,
  recordActiveCacheSaving,
  recordActiveLlmTelemetry,
  toSdkThinkingLevel,
} from './engineUtils';
import {
  CircuitBreakerOpenError,
  computeExponentialBackoffWithJitterMs,
  isRateLimit429Error,
  providerCircuitBreaker,
  type ProviderCircuitBreaker,
} from './providerCircuitBreaker';
import type { CachedPromptPrefix } from './promptPrefixCache';
import {
  computeLlmResponseCacheKey,
  isCacheableLlmResponse,
  isLlmCallCacheable,
  llmResponseCache,
  resolveLlmCacheTtlMs,
  type CachedLlmResponse,
  type LlmCachePolicy,
} from './llmResponseCache';
import type { TwoTierCache } from './unifiedCache';
import {
  DEFAULT_CASCADE_MIN_CONFIDENCE,
  executeCascadingModelRoute,
  registerDefaultCascadingModelCaller,
  type CascadeTier,
  type CascadeValidationResult,
  type CascadeValidator,
  type CascadingRouteParams,
  type CascadingRouteResult,
} from './cascadingRouter';

export type {
  CascadeTier,
  CascadeValidationResult,
  CascadeValidator,
  CascadingRouteParams,
  CascadingRouteResult,
};
export { DEFAULT_CASCADE_MIN_CONFIDENCE };

const DEFAULT_MODEL_TIMEOUT_MS = 90_000;
const DEFAULT_SUBAGENT_TIMEOUT_MS = 45_000;
const DEFAULT_TRANSIENT_RETRIES = 2;
const DEFAULT_RETRY_BASE_DELAY_MS = 600;
const MAX_RETRY_DELAY_MS = 8_000;

export function parseJsonObjectSafely<
  T extends object = Record<string, unknown>,
>(rawText: string): T | null {
  if (!rawText || typeof rawText !== 'string') return null;
  const cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```(?:json)?\s*([\s\S]*?)```/gi, '$1')
    .trim();
  if (!cleaned) return null;

  const tryParse = (candidate: string): T | null => {
    try {
      const val = JSON.parse(candidate) as unknown;
      return val && typeof val === 'object' && !Array.isArray(val) ? (val as T) : null;
    } catch {
      return null;
    }
  };

  const direct = tryParse(cleaned);
  if (direct) return direct;

  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const sliced = cleaned.slice(firstBrace, lastBrace + 1);
    const extracted = tryParse(sliced);
    if (extracted) return extracted;
    const repaired = sliced.replace(/,\s*([}\]])/g, '$1');
    const parsedRepaired = tryParse(repaired);
    if (parsedRepaired) return parsedRepaired;
  }

  return null;
}

export function isTransientModelError(err: unknown): boolean {
  if (err instanceof BudgetExceededError) return false;
  if (err instanceof CircuitBreakerOpenError) return false;
  if (err instanceof Error && err.name === 'AbortError') return false;
  if (err instanceof Error && err.name === 'TimeoutError') return true;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (
    /(429|500|502|503|504|RESOURCE_EXHAUSTED|INTERNAL|UNAVAILABLE|DEADLINE_EXCEEDED|OVERLOADED|rate[ _-]?limit|too many requests|temporarily unavailable|timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|network error)/i.test(
      msg,
    )
  ) {
    return true;
  }
  const classified = classifyModelError(err);
  return classified.retryable;
}

function createAbortError(message = 'Model generation aborted.'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function createTimeoutError(timeoutMs: number, label?: string): Error {
  const err = new Error(
    `${label ? `${label} ` : 'Model call '}timed out after ${timeoutMs}ms.`,
  );
  err.name = 'TimeoutError';
  return err;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(createAbortError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function runWithTimeoutGuard<T>(
  fn: (attemptSignal: AbortSignal) => Promise<T>,
  options: {
    timeoutMs: number;
    parentSignal?: AbortSignal;
    label?: string;
  },
): Promise<T> {
  const { timeoutMs, parentSignal, label } = options;
  if (parentSignal?.aborted) {
    throw createAbortError();
  }
  const boundedTimeoutMs = Math.max(50, timeoutMs);
  const ctrl = new AbortController();
  let timedOut = false;
  let rejectOnAbort: ((err: Error) => void) | null = null;

  const abortPromise = new Promise<never>((_, reject) => {
    rejectOnAbort = reject;
  });

  const onParentAbort = () => {
    ctrl.abort(parentSignal?.reason ?? createAbortError());
    rejectOnAbort?.(createAbortError());
  };
  parentSignal?.addEventListener('abort', onParentAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort(createTimeoutError(boundedTimeoutMs, label));
      reject(createTimeoutError(boundedTimeoutMs, label));
    }, boundedTimeoutMs);
  });

  try {
    return await Promise.race([fn(ctrl.signal), timeoutPromise, abortPromise]);
  } catch (err) {
    if (timedOut) {
      throw createTimeoutError(boundedTimeoutMs, label);
    }
    if (parentSignal?.aborted) {
      throw createAbortError();
    }
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    parentSignal?.removeEventListener('abort', onParentAbort);
  }
}

export async function callWithTransientRetry<T>(
  fn: (attempt: number, attemptSignal: AbortSignal) => Promise<T>,
  options?: {
    maxRetries?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    label?: string;
    isRetryable?: (err: unknown) => boolean;
    randomFn?: () => number;
  },
): Promise<T> {
  const maxRetries = Math.max(0, Math.min(5, options?.maxRetries ?? DEFAULT_TRANSIENT_RETRIES));
  const baseDelayMs = Math.max(10, options?.baseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS);
  const maxDelayMs = Math.max(baseDelayMs, options?.maxDelayMs ?? MAX_RETRY_DELAY_MS);
  const timeoutMs = options?.timeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS;
  const signal = options?.signal;
  const isRetryable = options?.isRetryable ?? isTransientModelError;

  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    checkActiveBudgetBeforeLlmCall();
    try {
      return await runWithTimeoutGuard((attemptSignal) => fn(attempt, attemptSignal), {
        timeoutMs,
        parentSignal: signal,
        label: options?.label,
      });
    } catch (err) {
      if (err instanceof BudgetExceededError) throw err;
      if (err instanceof CircuitBreakerOpenError) throw err;
      if (signal?.aborted) throw createAbortError();
      lastErr = err;
      if (attempt >= maxRetries || !isRetryable(err)) {
        throw err;
      }
      const delayMs = computeExponentialBackoffWithJitterMs({
        attempt,
        baseDelayMs,
        maxDelayMs,
        jitterMode: 'equal',
        random: options?.randomFn,
      });
      await sleepWithAbort(delayMs, signal);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Model generation failed.');
}

function extractThoughtsFromResponse(response: {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
}): string | undefined {
  const parts = response.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return undefined;
  const thoughts = parts
    .filter((p) => Boolean(p?.thought) && typeof p?.text === 'string' && p.text.trim().length > 0)
    .map((p) => p.text!.trim())
    .join('\n\n')
    .trim();
  return thoughts || undefined;
}

function extractGeminiFinishReason(response: unknown): string | undefined {
  const candidates = (
    response as { candidates?: Array<{ finishReason?: string | null }> } | undefined
  )?.candidates;
  const raw = candidates?.[0]?.finishReason;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

export interface ModelGenerationParams {
  model: string;
  thinkingLevel: ThinkingLevelOption;
  contents: string;
  systemInstruction: string;
  responseMimeType?: string;
  responseSchema?: Record<string, unknown>;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  isSubAgent?: boolean;
  agentName?: string;
  stage?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  /** Shared PDF/evidence prefix for provider-side prompt prefix caching. */
  cachedPrefix?: Pick<CachedPromptPrefix, 'key' | 'content' | 'ttlSeconds'>;
  /** Deterministic idempotency key so retried/replayed calls never double-count in the cost ledger. */
  idempotencyKey?: string;
  /** Optional fetch implementation override (for BYOK testing). */
  fetchImpl?: typeof fetch;
  /** Optional circuit breaker override (for testing). */
  circuitBreaker?: ProviderCircuitBreaker;
  /** Optional RNG override for deterministic jitter backoff tests. */
  randomFn?: () => number;
  /** Deterministic response cache policy override ('off' | 'deterministic' | 'auto'). */
  cachePolicy?: LlmCachePolicy;
  /** Force bypass of the deterministic LLM response cache for this call. */
  bypassCache?: boolean;
  /** Optional isolated response cache instance (primarily for testing). */
  responseCache?: TwoTierCache<CachedLlmResponse>;
}

export interface ModelGenerationResult {
  text: string;
  usedModel: string;
  thinkingText?: string;
  durationMs: number;
  fallbackNote?: string;
  finishReason?: string;
  truncated: boolean;
  usage?: LlmTokenUsage;
  cacheHit?: boolean;
  cacheSource?: 'L1' | 'L2' | 'coalesced' | 'stale';
}

export function stitchContinuationText(accumulated: string, continuation: string): string {
  const cleanCont = continuation
    .replace(/^```(?:markdown|md)?\s*\n/i, '')
    .replace(/\n```\s*$/i, '');
  if (!cleanCont.trim()) return accumulated;
  if (!accumulated) return cleanCont;

  const tailWindow = accumulated.slice(-160);
  const maxOverlap = Math.min(tailWindow.length, cleanCont.length);
  for (let len = maxOverlap; len >= 12; len -= 1) {
    if (tailWindow.endsWith(cleanCont.slice(0, len))) {
      return accumulated + cleanCont.slice(len);
    }
  }
  const needsSpace =
    !/[\s\n]$/.test(accumulated) &&
    !/^[\s\n.,;:!?)\]]/.test(cleanCont) &&
    !accumulated.endsWith('-') &&
    !cleanCont.startsWith('-');
  return needsSpace
    ? `${accumulated}${cleanCont.startsWith('#') ? '\n\n' : ' '}${cleanCont}`
    : `${accumulated}${cleanCont}`;
}

export async function callWithBoundedContinuation(
  params: ModelGenerationParams,
  options?: {
    maxContinuations?: number;
    callModel?: (p: ModelGenerationParams) => Promise<ModelGenerationResult>;
  },
): Promise<ModelGenerationResult & { continuationsUsed: number }> {
  const callModel = options?.callModel ?? callGeminiWithThinkingFallback;
  const maxContinuations = Math.max(0, Math.min(4, options?.maxContinuations ?? 2));

  const first = await callModel(params);
  let combinedText = first.text;
  let lastFinishReason = first.finishReason;
  let truncated = first.truncated;
  let totalDurationMs = first.durationMs;
  const usedModel = first.usedModel;
  const thinkingParts = first.thinkingText ? [first.thinkingText] : [];
  let aggregatedUsage = first.usage ? { ...first.usage } : undefined;
  let continuationsUsed = 0;

  const mergeUsage = (
    base: ModelGenerationResult['usage'],
    next: ModelGenerationResult['usage'],
  ): ModelGenerationResult['usage'] => {
    if (!next) return base;
    if (!base) return { ...next };
    return {
      promptTokens: (base.promptTokens ?? 0) + (next.promptTokens ?? 0),
      completionTokens: (base.completionTokens ?? 0) + (next.completionTokens ?? 0),
      cachedTokens: (base.cachedTokens ?? 0) + (next.cachedTokens ?? 0),
      reasoningTokens: (base.reasoningTokens ?? 0) + (next.reasoningTokens ?? 0),
      totalTokens: (base.totalTokens ?? 0) + (next.totalTokens ?? 0),
    };
  };

  while (truncated && continuationsUsed < maxContinuations && !params.signal?.aborted) {
    checkActiveBudgetBeforeLlmCall();
    continuationsUsed += 1;
    const tailSnippet = combinedText.slice(-2400);
    const continuationIdempotencyKey = params.idempotencyKey?.trim()
      ? `${params.idempotencyKey.trim()}:cont:${continuationsUsed}`
      : undefined;
    try {
      const contRes = await callModel({
        ...params,
        model: usedModel,
        ...(continuationIdempotencyKey ? { idempotencyKey: continuationIdempotencyKey } : { idempotencyKey: undefined }),
        contents: `${params.contents}\n\n---\nPARTIAL DRAFT ALREADY GENERATED (stopped mid-output due to token limit). Continue seamlessly from the EXACT cutoff point below without repeating any earlier headings, tables, or sentences. If the cutoff happened mid-word or mid-sentence, finish that word/sentence directly and complete the remaining sections.\n\nTRAILING END OF ALREADY-GENERATED DRAFT:\n${tailSnippet}`,
      });
      totalDurationMs += contRes.durationMs;
      aggregatedUsage = mergeUsage(aggregatedUsage, contRes.usage);
      if (contRes.thinkingText) thinkingParts.push(contRes.thinkingText);
      const beforeLen = combinedText.length;
      combinedText = stitchContinuationText(combinedText, contRes.text);
      lastFinishReason = contRes.finishReason;
      truncated = contRes.truncated;
      if (combinedText.length <= beforeLen) {
        break;
      }
    } catch (err) {
      if (err instanceof BudgetExceededError) throw err;
      if (params.signal?.aborted) throw err;
      if (combinedText.trim().length > 0) {
        truncated = true;
        break;
      }
      throw err;
    }
  }

  return {
    text: combinedText,
    usedModel,
    ...(thinkingParts.length > 0 ? { thinkingText: thinkingParts.join('\n\n') } : {}),
    durationMs: totalDurationMs,
    ...(first.fallbackNote ? { fallbackNote: first.fallbackNote } : {}),
    ...(lastFinishReason ? { finishReason: lastFinishReason } : {}),
    truncated,
    ...(aggregatedUsage ? { usage: aggregatedUsage } : {}),
    ...(continuationsUsed === 0 && first.cacheHit ? { cacheHit: first.cacheHit } : {}),
    ...(continuationsUsed === 0 && first.cacheSource ? { cacheSource: first.cacheSource } : {}),
    continuationsUsed,
  };
}

function cachedEntryToModelResult(
  entry: CachedLlmResponse,
  fallbackModel: string,
  options: {
    durationMs: number;
    cacheHit: boolean;
    cacheSource?: 'L1' | 'L2' | 'coalesced' | 'stale';
  },
): ModelGenerationResult {
  return {
    text: entry.text,
    usedModel: entry.usedModel || fallbackModel,
    ...(entry.thinkingText ? { thinkingText: entry.thinkingText } : {}),
    durationMs: options.durationMs,
    ...(entry.fallbackNote ? { fallbackNote: entry.fallbackNote } : {}),
    ...(entry.finishReason ? { finishReason: entry.finishReason } : {}),
    truncated: Boolean(entry.truncated),
    ...(entry.usage ? { usage: entry.usage } : {}),
    cacheHit: options.cacheHit,
    ...(options.cacheSource ? { cacheSource: options.cacheSource } : {}),
  };
}

export async function callGeminiWithThinkingFallback(
  params: ModelGenerationParams,
): Promise<ModelGenerationResult> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }

  const jsonMode = params.responseMimeType === 'application/json';
  const cacheEligible = isLlmCallCacheable({
    jsonMode,
    stage: params.stage,
    cachePolicy: params.cachePolicy,
    bypassCache: params.bypassCache,
  });

  if (!cacheEligible) {
    return executeUpstreamModelCall(params);
  }

  const cache = params.responseCache ?? llmResponseCache;
  const provider = isNonGeminiModelId(params.model) ? getProviderFromModelId(params.model) : 'gemini';
  const cacheKey = computeLlmResponseCacheKey({
    provider,
    model: params.model,
    thinkingLevel: params.thinkingLevel,
    jsonMode,
    responseSchema: params.responseSchema,
    cachedPrefixContent: params.cachedPrefix?.content,
    systemInstruction: params.systemInstruction,
    contents: params.contents,
    maxOutputTokens: params.maxOutputTokens,
  });
  const ttlMs = resolveLlmCacheTtlMs(params.stage);

  const startedAt = Date.now();
  const promptChars =
    (params.cachedPrefix?.content?.trim().length ?? 0) +
    (params.systemInstruction?.length ?? 0) +
    (params.contents?.length ?? 0);

  const sf = await cache.singleflight(
    cacheKey,
    async (upstreamSignal) => {
      const upstream = await executeUpstreamModelCall({
        ...params,
        signal: upstreamSignal,
      });
      return {
        text: upstream.text,
        usedModel: upstream.usedModel,
        ...(upstream.thinkingText ? { thinkingText: upstream.thinkingText } : {}),
        ...(upstream.finishReason ? { finishReason: upstream.finishReason } : {}),
        ...(upstream.fallbackNote ? { fallbackNote: upstream.fallbackNote } : {}),
        ...(upstream.truncated ? { truncated: true } : {}),
        ...(upstream.usage ? { usage: upstream.usage } : {}),
        promptTokensEstimate:
          upstream.usage?.promptTokens ?? Math.max(1, Math.ceil(promptChars / 4)),
        completionTokensEstimate:
          upstream.usage?.completionTokens ?? Math.max(1, Math.ceil(upstream.text.length / 4)),
        cachedAt: new Date().toISOString(),
      };
    },
    {
      signal: params.signal,
      ttlMs,
      shouldCache: (candidate) =>
        isCacheableLlmResponse(candidate) && candidate.usedModel === params.model,
    },
  );

  if (sf.source === 'L1' || sf.source === 'L2' || sf.source === 'stale') {
    recordActiveCacheSaving({
      model: sf.value.usedModel || params.model,
      kind: 'exact_response',
      savedPromptTokens: sf.value.usage?.promptTokens ?? sf.value.promptTokensEstimate,
      savedCompletionTokens: sf.value.usage?.completionTokens ?? sf.value.completionTokensEstimate,
    });
    return cachedEntryToModelResult(sf.value, params.model, {
      durationMs: 0,
      cacheHit: true,
      cacheSource: sf.source,
    });
  }

  if (sf.source === 'coalesced') {
    recordActiveCacheSaving({
      model: sf.value.usedModel || params.model,
      kind: 'singleflight_coalesced',
      savedPromptTokens: sf.value.usage?.promptTokens ?? sf.value.promptTokensEstimate,
      savedCompletionTokens: sf.value.usage?.completionTokens ?? sf.value.completionTokensEstimate,
    });
    return cachedEntryToModelResult(sf.value, params.model, {
      durationMs: 0,
      cacheHit: true,
      cacheSource: 'coalesced',
    });
  }

  return cachedEntryToModelResult(sf.value, params.model, {
    durationMs: Date.now() - startedAt,
    cacheHit: false,
  });
}

async function executeUpstreamModelCall(
  params: ModelGenerationParams,
): Promise<ModelGenerationResult> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }
  checkActiveBudgetBeforeLlmCall();
  const startedAt = Date.now();
  const cb = params.circuitBreaker ?? providerCircuitBreaker;
  const callIdempotencyKey = params.idempotencyKey?.trim() || undefined;
  const effectiveGeminiSystem = params.cachedPrefix?.content?.trim()
    ? `${params.cachedPrefix.content.trim()}\n\n${params.systemInstruction}`.trim()
    : params.systemInstruction;
  const promptChars = (effectiveGeminiSystem?.length ?? 0) + (params.contents?.length ?? 0);
  const perCallTimeoutMs =
    params.timeoutMs ?? (params.isSubAgent ? DEFAULT_SUBAGENT_TIMEOUT_MS : DEFAULT_MODEL_TIMEOUT_MS);
  const perCandidateRetries = params.maxRetries ?? DEFAULT_TRANSIENT_RETRIES;
  const retryBaseDelayMs = params.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
  const rawPolicy = getActiveModelPolicy();
  const activePolicy =
    params.isSubAgent && rawPolicy?.subAgentAllowedModelIds?.length
      ? { ...rawPolicy, allowedModelIds: rawPolicy.subAgentAllowedModelIds }
      : rawPolicy;

  if (isNonGeminiModelId(params.model)) {
    const primaryProv = getProviderFromModelId(params.model);
    const sameProviderFallbacks = getSameProviderChatFallbackModels(
      primaryProv,
      stripProviderPrefix(params.model),
    ).map((raw) => `${primaryProv}:${raw}`);
    const effectivePrimary =
      isKnownNonChatModelId(params.model) && sameProviderFallbacks.length > 0
        ? sameProviderFallbacks[0]
        : params.model;
    const catalog = getCachedModelCatalog().models.filter((m) => !isKnownNonChatModelId(m.id));
    const candidates = buildFallbackModelCandidates({
      primaryModel: effectivePrimary,
      catalog,
      policy: activePolicy,
      geminiConfigured: isLlmProviderConfigured('gemini'),
      subqConfigured: isLlmProviderConfigured('subq'),
      coarenaConfigured: isLlmProviderConfigured('coarena'),
      crowllmConfigured: isLlmProviderConfigured('crowllm'),
      maxCandidates: 5,
    }).filter((id) => !isKnownNonChatModelId(id));
    const allowedSet =
      activePolicy?.allowedModelIds && activePolicy.allowedModelIds.length > 0
        ? new Set(activePolicy.allowedModelIds)
        : null;
    const blockedProviders = new Set(activePolicy?.blockedProviders ?? []);
    const primaryAllowed =
      isLlmProviderConfigured(primaryProv) && !blockedProviders.has(primaryProv);
    if (
      primaryAllowed &&
      (!allowedSet || allowedSet.has(effectivePrimary)) &&
      !candidates.includes(effectivePrimary)
    ) {
      candidates.unshift(effectivePrimary);
    }
    if (primaryAllowed) {
      for (const fb of sameProviderFallbacks) {
        if (allowedSet && !allowedSet.has(fb)) continue;
        if (!candidates.includes(fb)) candidates.push(fb);
      }
    }

    let lastErr: unknown;
    for (const candidate of candidates) {
      if (params.signal?.aborted) {
        throw createAbortError();
      }
      checkActiveBudgetBeforeLlmCall();
      try {
        if (isNonGeminiModelId(candidate)) {
          const res = await callWithTransientRetry(
            (_attempt, attemptSignal) =>
              callUniversalNonGeminiCompletion({
                model: candidate,
                contents: params.contents,
                systemInstruction: params.systemInstruction,
                thinkingLevel: params.thinkingLevel,
                jsonMode: params.responseMimeType === 'application/json',
                maxOutputTokens: params.maxOutputTokens,
                signal: attemptSignal,
                cachedPrefix: params.cachedPrefix,
                idempotencyKey: callIdempotencyKey,
                max429Retries: perCandidateRetries,
                retryBaseDelayMs,
                fetchImpl: params.fetchImpl,
                circuitBreaker: cb,
                randomFn: params.randomFn,
                ...(activePolicy?.allowedModelIds?.length ? { allowedModelIds: activePolicy.allowedModelIds } : {}),
              }),
            {
              maxRetries: perCandidateRetries,
              baseDelayMs: retryBaseDelayMs,
              timeoutMs: perCallTimeoutMs,
              signal: params.signal,
              label: `Model ${candidate}`,
              randomFn: params.randomFn,
              isRetryable: (err) => {
                // 429 retries and circuit opening are already managed inside executeScheduledLlmCall.
                if (err instanceof CircuitBreakerOpenError || isRateLimit429Error(err)) return false;
                return isTransientModelError(err);
              },
            },
          );
          recordActiveLlmTelemetry({
            model: res.usedModel,
            agentName: params.agentName,
            stage: params.stage,
            idempotencyKey: callIdempotencyKey,
            usage: res.usage,
            promptChars,
            completionChars: res.text.length,
            truncated: res.truncated,
          });
          return {
            text: res.text,
            usedModel: res.usedModel,
            durationMs: res.durationMs,
            ...(res.thoughtText ? { thinkingText: res.thoughtText } : {}),
            ...(res.finishReason ? { finishReason: res.finishReason } : {}),
            truncated: res.truncated,
            ...(res.usage ? { usage: res.usage } : {}),
            fallbackNote:
              candidate !== params.model
                ? `${params.model} hit rate or tier limits; completed this step with ${res.usedModel}.`
                : undefined,
          };
        }

        const ai = getGeminiClient();
        const sdkLvl =
          String(params.thinkingLevel).toUpperCase() === 'AUTO'
            ? undefined
            : toSdkThinkingLevel(normalizeThinkingLevel(candidate, params.thinkingLevel));
        const probeLease = cb.acquire('gemini');
        let probeConsumed = false;
        let lastRecorded429Err: unknown = null;
        const circuitState: { openedErr: CircuitBreakerOpenError | null } = { openedErr: null };
        let slotAcquired = false;
        let resp: Awaited<ReturnType<typeof ai.models.generateContent>>;
        try {
          await llmRateScheduler.acquireSlot('gemini', { signal: params.signal, maxWaitMs: 30_000 });
          slotAcquired = true;
          resp = await callWithTransientRetry(
            (_attempt, attemptSignal) =>
              ai.models.generateContent({
                model: candidate,
                contents: params.contents,
                config: {
                  systemInstruction: effectiveGeminiSystem,
                  abortSignal: attemptSignal,
                  ...(sdkLvl ? { thinkingConfig: { thinkingLevel: sdkLvl } } : {}),
                  ...(params.maxOutputTokens ? { maxOutputTokens: params.maxOutputTokens } : {}),
                  ...(params.responseMimeType ? { responseMimeType: params.responseMimeType } : {}),
                  ...(params.responseSchema ? { responseSchema: params.responseSchema } : {}),
                },
              }),
            {
              maxRetries: perCandidateRetries,
              baseDelayMs: retryBaseDelayMs,
              timeoutMs: perCallTimeoutMs,
              signal: params.signal,
              label: `Gemini ${candidate}`,
              randomFn: params.randomFn,
              isRetryable: (err) => {
                const msg = err instanceof Error ? err.message : String(err ?? '');
                if (isDailyQuotaErrorMessage(msg)) return false;
                if (isRateLimit429Error(err)) {
                  probeConsumed = true;
                  lastRecorded429Err = err;
                  const snap = cb.record429('gemini', { error: msg });
                  if (snap.state === 'OPEN') {
                    const retryAfterMs = Math.max(
                      0,
                      (snap.openedUntilMs ?? Date.now() + 15_000) - Date.now(),
                    );
                    circuitState.openedErr = new CircuitBreakerOpenError('gemini', retryAfterMs, 'OPEN');
                    return false;
                  }
                }
                return isTransientModelError(err);
              },
            },
          );
          probeConsumed = true;
          cb.recordSuccess('gemini');
        } catch (gemErr) {
          const gemMsg = gemErr instanceof Error ? gemErr.message : String(gemErr ?? '');
          if (slotAcquired) {
            llmRateScheduler.recordOutcome('gemini', Date.now() - startedAt, gemMsg);
          }
          if (isDailyQuotaErrorMessage(gemMsg)) {
            markGeminiModelExhausted(candidate);
          } else if (gemErr !== lastRecorded429Err && isRateLimit429Error(gemErr)) {
            probeConsumed = true;
            lastRecorded429Err = gemErr;
            const snap = cb.record429('gemini', { error: gemMsg });
            if (snap.state === 'OPEN') {
              const retryAfterMs = Math.max(
                0,
                (snap.openedUntilMs ?? Date.now() + 15_000) - Date.now(),
              );
              circuitState.openedErr = new CircuitBreakerOpenError('gemini', retryAfterMs, 'OPEN');
            }
          }
          if (!probeConsumed) {
            cb.releaseAbortedProbe('gemini', probeLease.isHalfOpenProbe);
          }
          if (circuitState.openedErr) {
            if (cb === providerCircuitBreaker) {
              llmRateScheduler.markRateLimited('gemini', Math.max(1_000, circuitState.openedErr.retryAfterMs));
            }
            throw circuitState.openedErr;
          }
          throw gemErr;
        } finally {
          if (slotAcquired) {
            llmRateScheduler.release('gemini');
          }
        }
        const thinkingText = extractThoughtsFromResponse(
          resp as unknown as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
          },
        );
        const finishReason = extractGeminiFinishReason(resp);
        const text = (resp.text ?? '').trim();
        const truncated = isTruncatedFinishReason(finishReason);
        const usage = extractGeminiUsage(resp);
        const durationMs = Date.now() - startedAt;
        llmRateScheduler.recordOutcome('gemini', durationMs, undefined);
        recordActiveLlmTelemetry({
          model: candidate,
          agentName: params.agentName,
          stage: params.stage,
          idempotencyKey: callIdempotencyKey,
          usage,
          promptChars,
          completionChars: text.length,
          truncated,
        });
        return {
          text,
          usedModel: candidate,
          ...(thinkingText ? { thinkingText } : {}),
          durationMs,
          ...(finishReason ? { finishReason } : {}),
          truncated,
          ...(usage ? { usage } : {}),
          fallbackNote: `${params.model} unavailable; completed this step with ${candidate}.`,
        };
      } catch (err) {
        if (err instanceof BudgetExceededError) throw err;
        if (params.signal?.aborted) throw createAbortError();
        lastErr = err;
        if (err instanceof CircuitBreakerOpenError) {
          // Immediately skip remaining models on this circuit-open provider and move to cross-provider fallback.
          continue;
        }
        const errMsg = err instanceof Error ? err.message : String(err ?? '');
        if (isUnsupportedCompletionsErrorMessage(errMsg)) {
          quarantineModel(candidate, 'Model does not support chat completions', Number.POSITIVE_INFINITY, 'unavailable');
          continue;
        }
        const classified = classifyModelError(err);
        if (classified.quarantineMs > 0) {
          quarantineModel(candidate, classified.reason, classified.quarantineMs, classified.kind);
        }
        if (!classified.retryable && !isTransientModelError(err)) throw err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Model generation failed.');
  }

  const ai = getGeminiClient();
  const isAutoThinking = String(params.thinkingLevel ?? 'AUTO').trim().toUpperCase() === 'AUTO';
  const buildConfig = (
    modelId: string,
    lvl: ThinkingLevelOption,
    includeThoughts: boolean,
    abortSignal?: AbortSignal,
  ) => {
    const sdkLevel = isAutoThinking
      ? undefined
      : toSdkThinkingLevel(normalizeThinkingLevel(modelId, lvl));
    return {
      systemInstruction: effectiveGeminiSystem,
      ...(abortSignal ? { abortSignal } : {}),
      ...(sdkLevel
        ? {
            thinkingConfig: {
              thinkingLevel: sdkLevel,
              ...(includeThoughts ? { includeThoughts: true } : {}),
            },
          }
        : {}),
      ...(params.maxOutputTokens ? { maxOutputTokens: params.maxOutputTokens } : {}),
      ...(params.responseMimeType ? { responseMimeType: params.responseMimeType } : {}),
      ...(params.responseSchema ? { responseSchema: params.responseSchema } : {}),
    };
  };

  const allowedGeminiSet =
    activePolicy?.allowedModelIds && activePolicy.allowedModelIds.length > 0
      ? new Set(activePolicy.allowedModelIds)
      : null;
  const rawCascade = Array.from(
    new Set([params.model, DEFAULT_MODEL, FAST_MODEL, 'gemini-2.5-flash']),
  ).filter((m, idx) => idx === 0 || !allowedGeminiSet || allowedGeminiSet.has(m));
  const cascade = rawCascade.filter((m) => !isGeminiModelExhausted(m));
  const candidates =
    cascade.length > 0
      ? cascade
      : allowedGeminiSet && !allowedGeminiSet.has(FAST_MODEL)
        ? [params.model]
        : [params.model, FAST_MODEL];

  let lastErr: unknown;
  for (let i = 0; i < candidates.length; i += 1) {
    if (params.signal?.aborted) {
      throw createAbortError();
    }
    checkActiveBudgetBeforeLlmCall();
    if (!cb.canExecute('gemini')) {
      const snap = cb.getSnapshot('gemini');
      const retryAfterMs = snap.openedUntilMs
        ? Math.max(0, snap.openedUntilMs - Date.now())
        : 15_000;
      lastErr = new CircuitBreakerOpenError(
        'gemini',
        retryAfterMs,
        snap.state === 'HALF_OPEN' ? 'HALF_OPEN' : 'OPEN',
      );
      break;
    }
    const candidate = candidates[i];
    const supportsThoughtStream = !isAutoThinking && /^gemini-(3|4)/i.test(candidate);
    const probeLease = cb.acquire('gemini');
    let probeConsumed = false;
    let lastRecorded429Err: unknown = null;
    const circuitState: { openedErr: CircuitBreakerOpenError | null } = { openedErr: null };
    let slotAcquired = false;
    try {
      await llmRateScheduler.acquireSlot('gemini', { signal: params.signal, maxWaitMs: 30_000 });
      slotAcquired = true;
      const resp = await callWithTransientRetry(
        async (_attempt, attemptSignal) => {
          try {
            return await ai.models.generateContent({
              model: candidate,
              contents: params.contents,
              config: buildConfig(candidate, params.thinkingLevel, supportsThoughtStream, attemptSignal),
            });
          } catch (thoughtErr) {
            const msg = thoughtErr instanceof Error ? thoughtErr.message : String(thoughtErr);
            if (
              supportsThoughtStream &&
              /includeThoughts|thinkingConfig|400|INVALID_ARGUMENT/i.test(msg)
            ) {
              return await ai.models.generateContent({
                model: candidate,
                contents: params.contents,
                config: buildConfig(candidate, params.thinkingLevel, false, attemptSignal),
              });
            }
            throw thoughtErr;
          }
        },
        {
          maxRetries: perCandidateRetries,
          baseDelayMs: retryBaseDelayMs,
          timeoutMs: perCallTimeoutMs,
          signal: params.signal,
          label: `Gemini ${candidate}`,
          randomFn: params.randomFn,
          isRetryable: (err) => {
            const msg = err instanceof Error ? err.message : String(err ?? '');
            if (isDailyQuotaErrorMessage(msg)) return false;
            if (isRateLimit429Error(err)) {
              probeConsumed = true;
              lastRecorded429Err = err;
              const snap = cb.record429('gemini', { error: msg });
              if (snap.state === 'OPEN') {
                const retryAfterMs = Math.max(
                  0,
                  (snap.openedUntilMs ?? Date.now() + 15_000) - Date.now(),
                );
                circuitState.openedErr = new CircuitBreakerOpenError('gemini', retryAfterMs, 'OPEN');
                return false;
              }
            }
            return isTransientModelError(err);
          },
        },
      );
      probeConsumed = true;
      cb.recordSuccess('gemini');
      const thinkingText = extractThoughtsFromResponse(
        resp as unknown as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
        },
      );
      const finishReason = extractGeminiFinishReason(resp);
      const text = (resp.text ?? '').trim();
      const truncated = isTruncatedFinishReason(finishReason);
      const usage = extractGeminiUsage(resp);
      const durationMs = Date.now() - startedAt;
      llmRateScheduler.recordOutcome('gemini', durationMs, undefined);
      recordActiveLlmTelemetry({
        model: candidate,
        agentName: params.agentName,
        stage: params.stage,
        idempotencyKey: callIdempotencyKey,
        usage,
        promptChars,
        completionChars: text.length,
        truncated,
      });
      return {
        text,
        usedModel: candidate,
        thinkingText,
        durationMs,
        ...(finishReason ? { finishReason } : {}),
        truncated,
        ...(usage ? { usage } : {}),
        fallbackNote:
          candidate !== params.model
            ? `${params.model} hit quota or billing limits; completed this step with ${candidate}.`
            : undefined,
      };
    } catch (err) {
      if (err instanceof BudgetExceededError) {
        if (!probeConsumed) {
          cb.releaseAbortedProbe('gemini', probeLease.isHalfOpenProbe);
        }
        throw err;
      }
      if (params.signal?.aborted) {
        if (!probeConsumed) {
          cb.releaseAbortedProbe('gemini', probeLease.isHalfOpenProbe);
        }
        throw createAbortError();
      }
      const errMsg = err instanceof Error ? err.message : String(err ?? '');
      if (err !== lastRecorded429Err && !isDailyQuotaErrorMessage(errMsg) && isRateLimit429Error(err)) {
        probeConsumed = true;
        lastRecorded429Err = err;
        const snap = cb.record429('gemini', { error: errMsg });
        if (snap.state === 'OPEN') {
          const retryAfterMs = Math.max(
            0,
            (snap.openedUntilMs ?? Date.now() + 15_000) - Date.now(),
          );
          circuitState.openedErr = new CircuitBreakerOpenError('gemini', retryAfterMs, 'OPEN');
        }
      }
      if (!probeConsumed) {
        cb.releaseAbortedProbe('gemini', probeLease.isHalfOpenProbe);
      }
      if (circuitState.openedErr) {
        lastErr = circuitState.openedErr;
        if (cb === providerCircuitBreaker) {
          llmRateScheduler.markRateLimited(
            'gemini',
            Math.max(1_000, circuitState.openedErr.retryAfterMs),
          );
        }
        break;
      }
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      llmRateScheduler.recordOutcome('gemini', Date.now() - startedAt, msg);
      if (isDailyQuotaErrorMessage(msg)) {
        markGeminiModelExhausted(candidate);
      } else if (/429|RESOURCE_EXHAUSTED/i.test(msg)) {
        if (cb === providerCircuitBreaker) {
          llmRateScheduler.markRateLimited('gemini', 20_000);
        }
      }
      if (
        /(403|429|404|500|502|503|504|PERMISSION_DENIED|RESOURCE_EXHAUSTED|NOT_FOUND|INTERNAL|UNAVAILABLE|DEADLINE_EXCEEDED|quota|billing|timeout|timed out|ECONNRESET|ETIMEDOUT|fetch failed)/i.test(
          msg,
        ) ||
        isTransientModelError(err)
      ) {
        continue;
      }
      throw err;
    } finally {
      if (slotAcquired) {
        llmRateScheduler.release('gemini');
      }
    }
  }

  const catalogModels = getCachedModelCatalog().models.filter((m) => !isKnownNonChatModelId(m.id));
  const crossCandidates = buildFallbackModelCandidates({
    primaryModel: params.model,
    catalog: catalogModels,
    policy: {
      ...(activePolicy ?? {}),
      blockedProviders: Array.from(new Set([...(activePolicy?.blockedProviders ?? []), 'gemini'])),
    },
    geminiConfigured: false,
    subqConfigured: isLlmProviderConfigured('subq'),
    coarenaConfigured: isLlmProviderConfigured('coarena'),
    crowllmConfigured: isLlmProviderConfigured('crowllm'),
    maxCandidates: 2,
  }).filter((id) => !isKnownNonChatModelId(id));

  const blockedSet = new Set(activePolicy?.blockedProviders ?? []);
  const allowedCrossSet =
    activePolicy?.allowedModelIds && activePolicy.allowedModelIds.length > 0
      ? new Set(activePolicy.allowedModelIds)
      : null;
  for (const m of catalogModels) {
    if (crossCandidates.length >= 4) break;
    if (allowedCrossSet && !allowedCrossSet.has(m.id)) continue;
    const prov = m.provider ?? getProviderFromModelId(m.id);
    if (prov === 'gemini' || blockedSet.has(prov)) continue;
    if (!m.available || !isLlmProviderConfigured(prov)) continue;
    if (!crossCandidates.includes(m.id)) {
      crossCandidates.push(m.id);
    }
  }

  for (const fallbackId of crossCandidates) {
    if (params.signal?.aborted) {
      throw createAbortError();
    }
    checkActiveBudgetBeforeLlmCall();
    try {
      const res = await callWithTransientRetry(
        (_attempt, attemptSignal) =>
          callUniversalNonGeminiCompletion({
            model: fallbackId,
            contents: params.contents,
            systemInstruction: params.systemInstruction,
            thinkingLevel: params.thinkingLevel,
            jsonMode: params.responseMimeType === 'application/json',
            maxOutputTokens: params.maxOutputTokens,
            signal: attemptSignal,
            cachedPrefix: params.cachedPrefix,
            idempotencyKey: callIdempotencyKey,
            max429Retries: perCandidateRetries,
            retryBaseDelayMs,
            fetchImpl: params.fetchImpl,
            circuitBreaker: cb,
            randomFn: params.randomFn,
            ...(activePolicy?.allowedModelIds?.length ? { allowedModelIds: activePolicy.allowedModelIds } : {}),
          }),
        {
          maxRetries: perCandidateRetries,
          baseDelayMs: retryBaseDelayMs,
          timeoutMs: perCallTimeoutMs,
          signal: params.signal,
          label: `Fallback ${fallbackId}`,
          randomFn: params.randomFn,
          isRetryable: (err) => {
            if (err instanceof CircuitBreakerOpenError || isRateLimit429Error(err)) return false;
            return isTransientModelError(err);
          },
        },
      );
      recordActiveLlmTelemetry({
        model: res.usedModel,
        agentName: params.agentName,
        stage: params.stage,
        idempotencyKey: callIdempotencyKey,
        usage: res.usage,
        promptChars,
        completionChars: res.text.length,
        truncated: res.truncated,
      });
      return {
        text: res.text,
        usedModel: res.usedModel,
        durationMs: res.durationMs,
        ...(res.thoughtText ? { thinkingText: res.thoughtText } : {}),
        ...(res.finishReason ? { finishReason: res.finishReason } : {}),
        truncated: res.truncated,
        ...(res.usage ? { usage: res.usage } : {}),
        fallbackNote: `Gemini exhausted; seamlessly failed over to ${res.usedModel}.`,
      };
    } catch (err) {
      if (err instanceof BudgetExceededError) throw err;
      if (params.signal?.aborted) throw createAbortError();
      lastErr = err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Model generation failed.');
}

registerDefaultCascadingModelCaller(callGeminiWithThinkingFallback);

/**
 * Opt-in confidence-gated cascading helper layered directly on top of
 * `callGeminiWithThinkingFallback` (respects unifiedCache, providerCircuitBreaker,
 * AbortSignal, and costLedger / BudgetExceededError invariants).
 */
export async function callWithCascadingModelRouting(
  params: Omit<CascadingRouteParams, 'fastModel' | 'frontierModel'> & {
    fastModel?: string;
    frontierModel?: string;
  },
): Promise<CascadingRouteResult> {
  return executeCascadingModelRoute({
    ...params,
    fastModel: params.fastModel ?? FAST_MODEL,
    frontierModel: params.frontierModel ?? DEFAULT_MODEL,
    callModel: params.callModel ?? callGeminiWithThinkingFallback,
  });
}
