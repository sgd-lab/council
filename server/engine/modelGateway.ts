import type { LlmProviderId, RetryAttemptSummary, ThinkingLevelOption } from '../../src/council/types';
import { normalizeThinkingLevel } from '../../src/council/protocol';
import {
  clearGeminiModelExhausted,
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
  isContextOverflowError,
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
  normalizeProviderMessages,
  streamUniversalLlmCompletion,
  type LlmChatMessage,
  type LlmTokenUsage,
} from '../llmProviderClient';
import { nextWithIdleTimeout, PartialStreamError, StreamStallError } from './streamingHelper';
import { BudgetExceededError } from '../costLedger';
import { applyPreEgressPiiGuard, PiiBlockedError } from './piiScanner';
import {
  DEFAULT_MODEL,
  FAST_MODEL,
  activeTelemetryStorage,
  checkActiveBudgetBeforeLlmCall,
  recordActiveCacheSaving,
  recordActiveLlmTelemetry,
  reserveActiveBudgetForLlmCall,
  settleActiveBudgetReservation,
  toSdkThinkingLevel,
} from './engineUtils';
import { recordRunStepTraceSafe } from './runObserver';
import {
  calibrateTokenEstimator,
  estimateMessagesTokens,
  estimateTextTokens,
} from './tokenCounter';
import {
  CircuitBreakerOpenError,
  classifyCircuitFailure,
  computeExponentialBackoffWithJitterMs,
  isRateLimit429Error,
  providerCircuitBreaker,
  type ProviderCircuitBreaker,
} from './providerCircuitBreaker';
import {
  classifyProviderErrorCode,
  extractRetryAfterMsFromError,
  formatActionableProviderError,
  getReliabilitySettings,
  ProviderReliabilityError,
  providerTelemetry,
  resolveConfiguredFallbackChain,
  resolveEffectiveStreamStallTimeoutMs,
  resolveEffectiveTimeoutMs,
} from './providerReliability';
import type { z } from 'zod';
import {
  callStructuredJsonWithRepair,
  repairJsonText,
  StructuredOutputError,
} from './structuredOutputRepair';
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
import { getRoutingSettings } from './costQualityRouter';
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
export { DEFAULT_CASCADE_MIN_CONFIDENCE, StructuredOutputError };

/**
 * Production wrapper executing a schema-validated structured JSON LLM call through
 * `callGeminiWithThinkingFallback` + bounded repair retries driven by persisted
 * `reliability.structuredRepairMaxAttempts` (`app_settings`).
 */
export async function callStructuredJsonWithReliability<T>(
  params: ModelGenerationParams & {
    schema: z.ZodType<T>;
    stageLabel?: string;
    maxRepairAttempts?: number;
  },
): Promise<{
  data: T;
  usedModel: string;
  attempts: number;
  repaired: boolean;
  repairsApplied: string[];
}> {
  const { schema, stageLabel, maxRepairAttempts, ...genParams } = params;
  const effectiveMaxRepairs =
    maxRepairAttempts ?? getReliabilitySettings().structuredRepairMaxAttempts;
  const result = await callStructuredJsonWithRepair<T>({
    schema,
    label: stageLabel ?? genParams.stage,
    maxRepairAttempts: effectiveMaxRepairs,
    callInitial: async () => {
      const res = await callGeminiWithThinkingFallback({
        ...genParams,
        responseMimeType: 'application/json',
      });
      return { text: res.text, usedModel: res.usedModel };
    },
    callRepair: async (repairPrompt) => {
      const res = await callGeminiWithThinkingFallback({
        ...genParams,
        messages: undefined,
        contents: `${genParams.contents}\n\n${repairPrompt}`,
        responseMimeType: 'application/json',
        bypassCache: true,
      });
      return { text: res.text, usedModel: res.usedModel };
    },
  });
  return {
    ...result,
    usedModel: result.usedModel ?? genParams.model,
  };
}

const DEFAULT_MODEL_TIMEOUT_MS = 90_000;
const DEFAULT_SUBAGENT_TIMEOUT_MS = 45_000;
const DEFAULT_TRANSIENT_RETRIES = 2;
const DEFAULT_RETRY_BASE_DELAY_MS = 600;
const MAX_RETRY_DELAY_MS = 8_000;

/**
 * Gemini 4 & Helium models reject legacy sampling parameters (`temperature`, `topP`, `topK`)
 * with HTTP 400 INVALID_ARGUMENT. Only attach `temperature` for older Gemini models.
 */
export function supportsGeminiSamplingParams(modelId: string): boolean {
  return !/^(?:gemini-4|gemini-helium)/i.test(modelId.trim());
}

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

  const deepRepaired = repairJsonText(rawText);
  if (deepRepaired.text) {
    const parsedDeep = tryParse(deepRepaired.text);
    if (parsedDeep) return parsedDeep;
  }

  return null;
}

export function isTransientModelError(err: unknown): boolean {
  if (err instanceof BudgetExceededError) return false;
  if (err instanceof PiiBlockedError) return false;
  if (err instanceof CircuitBreakerOpenError) return false;
  if (err instanceof Error && err.name === 'AbortError') return false;
  if (isContextOverflowError(err)) return false;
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
    const work = fn(ctrl.signal);
    work.catch(() => {});
    return await Promise.race([work, timeoutPromise, abortPromise]);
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
      const retryAfterMs = extractRetryAfterMsFromError(err);
      const delayMs = computeExponentialBackoffWithJitterMs({
        attempt,
        baseDelayMs,
        maxDelayMs,
        retryAfterMs,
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
  /** Optional structured multi-turn history across all 10 providers (falls back to `contents`). */
  messages?: LlmChatMessage[];
  systemInstruction: string;
  /** Optional single-shot recovery hook invoked on `context_overflow` errors (B-02). */
  onContextOverflow?: (info: {
    model: string;
    error: unknown;
    attempt: number;
  }) => Promise<{
    contents?: string;
    messages?: LlmChatMessage[];
    systemInstruction?: string;
    cachedPrefix?: Pick<CachedPromptPrefix, 'key' | 'content' | 'ttlSeconds'>;
  } | null>;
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
  /** Optional sampling temperature (<= 0.2 enables deterministic content-hash caching). */
  temperature?: number;
  /** Optional tool definitions (included canonically in LLM response cache hash). */
  tools?: unknown;
  /** Deterministic response cache policy override ('off' | 'deterministic' | 'auto'). */
  cachePolicy?: LlmCachePolicy;
  /** Force bypass of the deterministic LLM response cache for this call. */
  bypassCache?: boolean;
  /** Optional incremental streaming delta callback (A-03, C-08). */
  onDelta?: (delta: string, offset: number, thoughtDelta?: string) => void | Promise<void>;
  /** Optional isolated response cache instance (primarily for testing). */
  responseCache?: TwoTierCache<CachedLlmResponse>;
  /** Optional inter-chunk idle stream-stall timeout override (ms; null/0 disables). */
  streamStallTimeoutMs?: number | null;
  /** Optional explicit ordered fallback model chain override. */
  fallbackChain?: string[];
  /** Optional observer invoked for each attempt/retry/fallback step. */
  onAttempt?: (attempt: RetryAttemptSummary) => void;
  /** Optional council ID for PII audit attribution. */
  councilId?: string | null;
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
  overflowRecovered?: boolean;
  attempts?: RetryAttemptSummary[];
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
  const tailWord = accumulated.match(/[A-Za-z0-9]+$/)?.[0];
  const nextWord = cleanCont.match(/^([A-Za-z0-9]+)/)?.[1];
  const midWordJoin =
    Boolean(tailWord && nextWord) &&
    /[a-z]/.test(tailWord?.at(-1) ?? '') &&
    (
      /^[A-Z]/.test(nextWord ?? '') ||
      /^(?:um|tion|sion|ment|ness|ing|ed|er|ly|al|ity|ical|ian|ium|ate|ise|ize|ous|ful|less|able|ible|ive|ic|ide|ose)\b/i.test(nextWord ?? '')
    );
  const needsSpace =
    !midWordJoin &&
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
  const maxContinuations = Math.max(0, Math.min(5, options?.maxContinuations ?? 2));

  const first = await callModel(params);
  let combinedText = first.text;
  let lastFinishReason = first.finishReason;
  let truncated = first.truncated;
  let totalDurationMs = first.durationMs;
  const usedModel = first.usedModel;
  const thinkingParts = first.thinkingText ? [first.thinkingText] : [];
  let aggregatedUsage = first.usage ? { ...first.usage } : undefined;
  let continuationsUsed = 0;

  // Keep a compact continuation anchor instead of duplicating full params.contents (B-06).
  const rawAnchorSource =
    params.contents.trim().length > 0
      ? params.contents
      : (params.messages?.filter((m) => m.role === 'user').slice(-1)[0]?.content ?? '');
  const compactTaskAnchor =
    rawAnchorSource.length > 6_000
      ? `${rawAnchorSource.slice(0, 800).trimEnd()}\n[...original prompt truncated for continuation budget...]`
      : rawAnchorSource.slice(0, 2_400);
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
    const tailSnippet = combinedText.slice(-4_000);
    const continuationIdempotencyKey = params.idempotencyKey?.trim()
      ? `${params.idempotencyKey.trim()}:cont:${continuationsUsed}`
      : undefined;
    try {
      const contRes = await callModel({
        ...params,
        model: usedModel,
        messages: undefined,
        ...(continuationIdempotencyKey ? { idempotencyKey: continuationIdempotencyKey } : { idempotencyKey: undefined }),
        contents: `${compactTaskAnchor}\n\n---\nPARTIAL DRAFT ALREADY GENERATED (stopped mid-output due to token limit). Continue seamlessly from the EXACT cutoff point below without repeating any earlier headings, tables, or sentences. If the cutoff happened mid-word or mid-sentence, finish that word/sentence directly and complete the remaining sections.\n\nTRAILING END OF ALREADY-GENERATED DRAFT:\n${tailSnippet}`,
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

function buildPromptPreviewText(params: ModelGenerationParams): string {
  const parts: string[] = [];
  if (params.systemInstruction?.trim()) {
    parts.push(`[system]\n${params.systemInstruction.trim()}`);
  }
  if (params.contents?.trim()) {
    parts.push(params.contents.trim());
  } else if (Array.isArray(params.messages) && params.messages.length > 0) {
    parts.push(params.messages.map((m) => `[${m.role}] ${m.content}`).join('\n'));
  }
  return parts.join('\n\n');
}

function recordGatewayTraceFromResult(
  params: ModelGenerationParams,
  res: ModelGenerationResult,
  meta: { startedAtMs: number; startedAtIso: string; cacheHit?: boolean; cacheSource?: string },
): void {
  const ctx = activeTelemetryStorage.getStore();
  if (!ctx?.session || !ctx.runId) return;
  const usedModel = res.usedModel || params.model;
  const provider = isNonGeminiModelId(usedModel) ? getProviderFromModelId(usedModel) : 'gemini';
  const circuitSnap = providerCircuitBreaker.getSnapshot(provider);
  const attemptsCount = Array.isArray(res.attempts) ? res.attempts.length : 0;
  const retries = meta.cacheHit ? 0 : Math.max(0, attemptsCount - 1);
  const promptTokens = res.usage?.promptTokens ?? 0;
  const completionTokens = res.usage?.completionTokens ?? 0;
  const cachedTokens = res.usage?.cachedTokens ?? 0;
  const finishedAt = new Date().toISOString();
  recordRunStepTraceSafe({
    runId: ctx.runId,
    councilId: ctx.session.id,
    stage: params.stage ?? ctx.stage ?? ctx.session.orchestrationStage ?? 'research',
    agentName: params.agentName ?? ctx.agentName ?? 'coordinator',
    provider,
    model: usedModel,
    prompt: buildPromptPreviewText(params),
    response: res.text,
    promptTokens,
    completionTokens,
    cachedTokens,
    costUsd: meta.cacheHit ? 0 : undefined,
    latencyMs: res.durationMs ?? Math.max(0, Date.now() - meta.startedAtMs),
    retries,
    status: meta.cacheHit ? 'cached' : 'ok',
    startedAt: meta.startedAtIso,
    finishedAt,
    fallbackFromModel: usedModel !== params.model ? params.model : null,
    circuitState: circuitSnap?.state ?? null,
    cacheHit: Boolean(meta.cacheHit),
    metadata: {
      requestedModel: params.model,
      truncated: Boolean(res.truncated),
      ...(res.finishReason ? { finishReason: res.finishReason } : {}),
      ...(meta.cacheSource ? { cacheSource: meta.cacheSource } : {}),
      ...(res.fallbackNote ? { fallbackNote: res.fallbackNote } : {}),
    },
  });
}

function recordGatewayTraceFromError(
  params: ModelGenerationParams,
  err: unknown,
  meta: { startedAtMs: number; startedAtIso: string },
): void {
  const ctx = activeTelemetryStorage.getStore();
  if (!ctx?.session || !ctx.runId) return;
  const provider = isNonGeminiModelId(params.model) ? getProviderFromModelId(params.model) : 'gemini';
  const circuitSnap = providerCircuitBreaker.getSnapshot(provider);
  const isAbort =
    Boolean(params.signal?.aborted) || (err instanceof Error && err.name === 'AbortError');
  const errAttempts = (err as { attempts?: RetryAttemptSummary[] })?.attempts;
  const retries = Array.isArray(errAttempts) ? Math.max(0, errAttempts.length - 1) : 0;
  const errCode =
    (err as { code?: string })?.code ?? classifyProviderErrorCode(err);
  const finishedAt = new Date().toISOString();
  recordRunStepTraceSafe({
    runId: ctx.runId,
    councilId: ctx.session.id,
    stage: params.stage ?? ctx.stage ?? ctx.session.orchestrationStage ?? 'research',
    agentName: params.agentName ?? ctx.agentName ?? 'coordinator',
    provider,
    model: params.model,
    prompt: buildPromptPreviewText(params),
    response: '',
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: 0,
    costUsd: 0,
    latencyMs: Math.max(0, Date.now() - meta.startedAtMs),
    retries,
    status: isAbort ? 'aborted' : 'error',
    errorCode: errCode ?? null,
    errorMessage: err instanceof Error ? err.message : String(err),
    startedAt: meta.startedAtIso,
    finishedAt,
    circuitState: circuitSnap?.state ?? null,
    cacheHit: false,
    metadata: {
      requestedModel: params.model,
    },
  });
}

export async function callGeminiWithThinkingFallback(
  params: ModelGenerationParams,
): Promise<ModelGenerationResult> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }

  const callStartedAtMs = Date.now();
  const callStartedAtIso = new Date(callStartedAtMs).toISOString();

  if (params.onDelta) {
    try {
      const streamed = await streamUniversalModelCompletion(params);
      recordGatewayTraceFromResult(params, streamed, {
        startedAtMs: callStartedAtMs,
        startedAtIso: callStartedAtIso,
      });
      return streamed;
    } catch (err) {
      recordGatewayTraceFromError(params, err, {
        startedAtMs: callStartedAtMs,
        startedAtIso: callStartedAtIso,
      });
      throw err;
    }
  }

  const jsonMode = params.responseMimeType === 'application/json';
  const routingSettings = getRoutingSettings();
  const effectivePolicy: LlmCachePolicy | undefined =
    params.cachePolicy ?? (routingSettings.cachePolicy === 'auto' ? 'auto' : routingSettings.cachePolicy === 'off' ? 'off' : undefined);
  const cacheEligible = isLlmCallCacheable({
    jsonMode,
    stage: params.stage,
    cachePolicy: effectivePolicy,
    cacheEnabled: routingSettings.cacheLlmEnabled,
    bypassCache: params.bypassCache,
    temperature: params.temperature,
  });

  if (!cacheEligible) {
    try {
      const res = await executeUpstreamModelCall(params);
      recordGatewayTraceFromResult(params, res, {
        startedAtMs: callStartedAtMs,
        startedAtIso: callStartedAtIso,
      });
      return res;
    } catch (err) {
      recordGatewayTraceFromError(params, err, {
        startedAtMs: callStartedAtMs,
        startedAtIso: callStartedAtIso,
      });
      throw err;
    }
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
    messages: params.messages,
    tools: params.tools,
    temperature: params.temperature,
    maxOutputTokens: params.maxOutputTokens,
  });
  const ttlMs = resolveLlmCacheTtlMs(params.stage);

  const startedAt = callStartedAtMs;
  const messagesChars = Array.isArray(params.messages)
    ? params.messages.reduce((sum, m) => sum + (m.content?.length ?? 0), 0)
    : 0;
  const promptChars =
    (params.cachedPrefix?.content?.trim().length ?? 0) +
    (params.systemInstruction?.length ?? 0) +
    Math.max(params.contents?.length ?? 0, messagesChars);

  let sf;
  try {
    sf = await cache.singleflight(
      cacheKey,
      async (upstreamSignal) => {
        const upstreamStartedAtMs = Date.now();
        const upstreamStartedAtIso = new Date(upstreamStartedAtMs).toISOString();
        const upstream = await executeUpstreamModelCall({
          ...params,
          signal: upstreamSignal,
        });
        recordGatewayTraceFromResult(params, upstream, {
          startedAtMs: upstreamStartedAtMs,
          startedAtIso: upstreamStartedAtIso,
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
        shouldCache: (candidate) => isCacheableLlmResponse(candidate) && candidate.usedModel === params.model,
      },
    );
  } catch (err) {
    recordGatewayTraceFromError(params, err, {
      startedAtMs: callStartedAtMs,
      startedAtIso: callStartedAtIso,
    });
    throw err;
  }

  if (sf.source === 'L1' || sf.source === 'L2' || sf.source === 'stale') {
    recordActiveCacheSaving({
      model: sf.value.usedModel || params.model,
      kind: 'exact_response',
      savedPromptTokens: sf.value.usage?.promptTokens ?? sf.value.promptTokensEstimate,
      savedCompletionTokens: sf.value.usage?.completionTokens ?? sf.value.completionTokensEstimate,
    });
    const cachedRes = cachedEntryToModelResult(sf.value, params.model, {
      durationMs: 0,
      cacheHit: true,
      cacheSource: sf.source,
    });
    recordGatewayTraceFromResult(params, cachedRes, {
      startedAtMs: callStartedAtMs,
      startedAtIso: callStartedAtIso,
      cacheHit: true,
      cacheSource: sf.source,
    });
    return cachedRes;
  }

  if (sf.source === 'coalesced') {
    recordActiveCacheSaving({
      model: sf.value.usedModel || params.model,
      kind: 'singleflight_coalesced',
      savedPromptTokens: sf.value.usage?.promptTokens ?? sf.value.promptTokensEstimate,
      savedCompletionTokens: sf.value.usage?.completionTokens ?? sf.value.completionTokensEstimate,
    });
    const coalescedRes = cachedEntryToModelResult(sf.value, params.model, {
      durationMs: 0,
      cacheHit: true,
      cacheSource: 'coalesced',
    });
    recordGatewayTraceFromResult(params, coalescedRes, {
      startedAtMs: callStartedAtMs,
      startedAtIso: callStartedAtIso,
      cacheHit: true,
      cacheSource: 'coalesced',
    });
    return coalescedRes;
  }

  return cachedEntryToModelResult(sf.value, params.model, {
    durationMs: Date.now() - startedAt,
    cacheHit: false,
  });
}

function getAllProviderConfiguredFlags() {
  return {
    geminiConfigured: isLlmProviderConfigured('gemini'),
    openaiConfigured: isLlmProviderConfigured('openai'),
    anthropicConfigured: isLlmProviderConfigured('anthropic'),
    openrouterConfigured: isLlmProviderConfigured('openrouter'),
    ollamaConfigured: isLlmProviderConfigured('ollama'),
    lmstudioConfigured: isLlmProviderConfigured('lmstudio'),
    customConfigured: isLlmProviderConfigured('custom'),
    subqConfigured: isLlmProviderConfigured('subq'),
    coarenaConfigured: isLlmProviderConfigured('coarena'),
    crowllmConfigured: isLlmProviderConfigured('crowllm'),
  };
}

function toGeminiContents(params: Pick<ModelGenerationParams, 'contents' | 'messages'>) {
  if (!Array.isArray(params.messages) || params.messages.length === 0) {
    return params.contents;
  }
  const normalized = normalizeProviderMessages(params, { coalesceAdjacent: true });
  return normalized.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));
}

function computeEstimatedPromptTokens(
  providerModel: string,
  systemText: string,
  params: Pick<ModelGenerationParams, 'contents' | 'messages'>,
): number {
  const provider = getProviderFromModelId(providerModel);
  const sysTokens = systemText ? estimateTextTokens(systemText, provider, { applyCalibration: false }) : 0;
  const bodyTokens =
    Array.isArray(params.messages) && params.messages.length > 0
      ? estimateMessagesTokens(params.messages, provider, { applyCalibration: false })
      : estimateTextTokens(params.contents || '', provider, { applyCalibration: false });
  return sysTokens + bodyTokens;
}

async function executeUpstreamModelCall(
  params: ModelGenerationParams,
  overflowRetried = false,
): Promise<ModelGenerationResult> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }
  checkActiveBudgetBeforeLlmCall();
  const startedAt = Date.now();
  const cb = params.circuitBreaker ?? providerCircuitBreaker;
  const reliabilitySettings = getReliabilitySettings();
  const configuredFallbacks = resolveConfiguredFallbackChain(
    params.model,
    reliabilitySettings,
    params.fallbackChain,
  );
  const attempts: RetryAttemptSummary[] = [];
  const pushAttempt = (rec: RetryAttemptSummary) => {
    attempts.push(rec);
    params.onAttempt?.(rec);
  };
  const callIdempotencyKey = params.idempotencyKey?.trim() || undefined;
  const effectiveGeminiSystem = params.cachedPrefix?.content?.trim()
    ? `${params.cachedPrefix.content.trim()}\n\n${params.systemInstruction}`.trim()
    : params.systemInstruction;
  const messagesCharLen = Array.isArray(params.messages)
    ? params.messages.reduce((sum, m) => sum + (m.content?.length ?? 0), 0)
    : 0;
  const promptChars = (effectiveGeminiSystem?.length ?? 0) + Math.max(params.contents?.length ?? 0, messagesCharLen);
  const primaryProviderId = isNonGeminiModelId(params.model) ? getProviderFromModelId(params.model) : 'gemini';
  const perCallTimeoutMs = resolveEffectiveTimeoutMs(
    primaryProviderId,
    params.timeoutMs,
    params.isSubAgent,
    reliabilitySettings,
  );
  // Single centralized retry budget: maxAttempts = 3 (maxRetries = 2) per model.
  const perCandidateRetries = Math.max(0, Math.min(2, params.maxRetries ?? DEFAULT_TRANSIENT_RETRIES));
  const retryBaseDelayMs = params.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
  const rawPolicy = getActiveModelPolicy();
  const activePolicy =
    params.isSubAgent && rawPolicy?.subAgentAllowedModelIds?.length
      ? { ...rawPolicy, allowedModelIds: rawPolicy.subAgentAllowedModelIds }
      : rawPolicy;
  const allowAutoFallback = reliabilitySettings.autoFallbackEnabled || Boolean(params.fallbackChain?.length);

  const tryOverflowRecovery = async (failedModel: string, err: unknown): Promise<ModelGenerationResult | null> => {
    if (overflowRetried || !params.onContextOverflow || !isContextOverflowError(err)) return null;
    const recovered = await params.onContextOverflow({ model: failedModel, error: err, attempt: 1 });
    if (!recovered) return null;
    const nextRes = await executeUpstreamModelCall(
      {
        ...params,
        contents: recovered.contents ?? params.contents,
        messages: recovered.messages ?? params.messages,
        systemInstruction: recovered.systemInstruction ?? params.systemInstruction,
        cachedPrefix: 'cachedPrefix' in recovered ? recovered.cachedPrefix : params.cachedPrefix,
        bypassCache: true,
      },
      true,
    );
    return {
      ...nextRes,
      overflowRecovered: true,
      fallbackNote: nextRes.fallbackNote ?? 'Prompt exceeded model window; compacted context and retried.',
    };
  };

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
    const providerFlags = getAllProviderConfiguredFlags();
    const autoCandidates = allowAutoFallback
      ? buildFallbackModelCandidates({
          primaryModel: effectivePrimary,
          catalog,
          policy: activePolicy,
          ...providerFlags,
          maxCandidates: 4,
        }).filter((id) => !isKnownNonChatModelId(id))
      : [];
    // Explicitly gather cross-provider fallback candidates so a provider-wide outage /
    // OPEN circuit breaker (e.g. Coarena HTTP 429) seamlessly fails over to a healthy
    // configured provider (such as Gemini) instead of burning all slots on the same provider.
    const crossProviderAutoCandidates = allowAutoFallback
      ? buildFallbackModelCandidates({
          primaryModel: effectivePrimary,
          catalog,
          policy: {
            ...(activePolicy ?? {}),
            blockedProviders: Array.from(
              new Set([...(activePolicy?.blockedProviders ?? []), primaryProv]),
            ),
            preferredProvider:
              activePolicy?.preferredProvider && activePolicy.preferredProvider !== primaryProv
                ? activePolicy.preferredProvider
                : undefined,
          },
          ...providerFlags,
          maxCandidates: 3,
        }).filter((id) => !isKnownNonChatModelId(id))
      : [];
    const allowedSet =
      activePolicy?.allowedModelIds && activePolicy.allowedModelIds.length > 0
        ? new Set(activePolicy.allowedModelIds)
        : null;
    const blockedProviders = new Set(activePolicy?.blockedProviders ?? []);
    const candidates: string[] = [];
    const pushCand = (id: string) => {
      if (!id || candidates.includes(id) || isKnownNonChatModelId(id)) return;
      const candProv = isNonGeminiModelId(id) ? getProviderFromModelId(id) : 'gemini';
      if (blockedProviders.has(candProv)) return;
      if (allowedSet && !allowedSet.has(id)) return;
      candidates.push(id);
    };
    const primaryCircuitReady = cb.canExecute(primaryProv);
    const primaryAllowed =
      (isLlmProviderConfigured(primaryProv) || !allowAutoFallback) && !blockedProviders.has(primaryProv);
    if (primaryAllowed) {
      pushCand(effectivePrimary);
    }
    for (const fb of configuredFallbacks) {
      const fbProv = isNonGeminiModelId(fb) ? getProviderFromModelId(fb) : 'gemini';
      if (isLlmProviderConfigured(fbProv)) pushCand(fb);
    }
    // Keep at most 1 extra same-provider alternate when the primary provider circuit is healthy;
    // reserve remaining slots for healthy cross-provider failover.
    if (primaryCircuitReady) {
      let extraSameProv = 0;
      for (const c of autoCandidates) {
        const cProv = isNonGeminiModelId(c) ? getProviderFromModelId(c) : 'gemini';
        if (cProv === primaryProv) {
          if (c !== effectivePrimary && extraSameProv < 1) {
            pushCand(c);
            extraSameProv += 1;
          }
        } else {
          pushCand(c);
        }
      }
      if (allowAutoFallback && isLlmProviderConfigured(primaryProv) && !blockedProviders.has(primaryProv)) {
        for (const fb of sameProviderFallbacks) {
          if (extraSameProv >= 1) break;
          if (!candidates.includes(fb)) {
            pushCand(fb);
            extraSameProv += 1;
          }
        }
      }
    }
    for (const c of crossProviderAutoCandidates) {
      pushCand(c);
    }
    if (allowAutoFallback && providerFlags.geminiConfigured && !blockedProviders.has('gemini')) {
      for (const gemFallback of [FAST_MODEL, DEFAULT_MODEL]) {
        if (!isGeminiModelExhausted(gemFallback)) {
          pushCand(gemFallback);
        }
      }
      pushCand(FAST_MODEL);
    }
    const maxNonGemCandidates = Math.max(4, configuredFallbacks.length + 2);
    const boundedCandidates = candidates.slice(0, Math.min(6, maxNonGemCandidates));

    let lastErr: unknown;
    const openCircuitProviders = new Set<LlmProviderId>();
    for (const candidate of boundedCandidates) {
      const candProv = isNonGeminiModelId(candidate) ? getProviderFromModelId(candidate) : 'gemini';
      if (openCircuitProviders.has(candProv)) {
        continue;
      }
      if (!cb.canExecute(candProv)) {
        const snap = cb.getSnapshot(candProv);
        const retryAfterMs = snap.openedUntilMs
          ? Math.max(0, snap.openedUntilMs - Date.now())
          : 15_000;
        const openErr = new CircuitBreakerOpenError(
          candProv,
          retryAfterMs,
          snap.state === 'HALF_OPEN' ? 'HALF_OPEN' : 'OPEN',
          snap.lastFailureKind,
        );
        openCircuitProviders.add(candProv);
        lastErr = openErr;
        pushAttempt({
          model: candidate,
          provider: candProv,
          attempt: attempts.length + 1,
          outcome: 'skipped_circuit',
          failureKind: openErr.lastFailureKind,
          errorCode: 'PROVIDER_CIRCUIT_OPEN',
          durationMs: 0,
          error: openErr.message.slice(0, 220),
        });
        continue;
      }
      const candStartedAt = Date.now();
      if (params.signal?.aborted) {
        throw createAbortError();
      }
      checkActiveBudgetBeforeLlmCall();
      const reservation = reserveActiveBudgetForLlmCall({
        model: candidate,
        promptChars,
        maxOutputTokens: params.maxOutputTokens,
      });
      try {
        if (isNonGeminiModelId(candidate)) {
          const candTimeoutMs = resolveEffectiveTimeoutMs(candProv, params.timeoutMs, params.isSubAgent, reliabilitySettings);
          const res = await callWithTransientRetry(
            (_attempt, attemptSignal) =>
              callUniversalNonGeminiCompletion({
                model: candidate,
                contents: params.contents,
                messages: params.messages,
                systemInstruction: params.systemInstruction,
                thinkingLevel: params.thinkingLevel,
                jsonMode: params.responseMimeType === 'application/json',
                maxOutputTokens: params.maxOutputTokens,
                signal: attemptSignal,
                timeoutMs: candTimeoutMs,
                cachedPrefix: params.cachedPrefix,
                idempotencyKey: callIdempotencyKey,
                councilId: params.councilId ?? activeTelemetryStorage.getStore()?.session?.id ?? null,
                max429Retries: 0,
                disableInterceptorRetry: true,
                retryBaseDelayMs,
                fetchImpl: params.fetchImpl,
                circuitBreaker: cb,
                randomFn: params.randomFn,
                ...(activePolicy?.allowedModelIds?.length ? { allowedModelIds: activePolicy.allowedModelIds } : {}),
              }),
            {
              maxRetries: perCandidateRetries,
              baseDelayMs: retryBaseDelayMs,
              timeoutMs: candTimeoutMs,
              signal: params.signal,
              label: `Model ${candidate}`,
              randomFn: params.randomFn,
              isRetryable: (err) => {
                if (err instanceof CircuitBreakerOpenError || isContextOverflowError(err)) return false;
                return isTransientModelError(err);
              },
            },
          );
          if (res.usage?.promptTokens && !res.usage.estimated) {
            const est = computeEstimatedPromptTokens(res.usedModel, effectiveGeminiSystem, params);
            calibrateTokenEstimator(res.provider, est, res.usage.promptTokens);
          }
          pushAttempt({
            model: res.usedModel,
            provider: res.provider,
            attempt: attempts.length + 1,
            outcome: 'ok',
            durationMs: res.durationMs,
          });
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
            attempts,
            fallbackNote:
              candidate !== params.model
                ? `${params.model} failed; completed this step with fallback ${res.usedModel}.`
                : undefined,
          };
        }

        const ai = getGeminiClient();
        const fbGemPii = applyPreEgressPiiGuard({
          provider: 'gemini',
          model: candidate,
          councilId: params.councilId ?? activeTelemetryStorage.getStore()?.session?.id ?? null,
          systemInstruction: params.systemInstruction,
          cachedPrefixContent: params.cachedPrefix?.content ?? null,
          contents: params.contents,
          messages: params.messages,
        });
        const fbEffectiveSystem =
          fbGemPii.summary.action === 'redact'
            ? (fbGemPii.cachedPrefixContent?.trim()
                ? `${fbGemPii.cachedPrefixContent.trim()}\n\n${fbGemPii.systemInstruction}`.trim()
                : fbGemPii.systemInstruction)
            : effectiveGeminiSystem;
        const fbGemParams: ModelGenerationParams =
          fbGemPii.summary.action === 'redact'
            ? { ...params, contents: fbGemPii.contents, messages: fbGemPii.messages }
            : params;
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
                contents: toGeminiContents(fbGemParams),
                config: {
                  systemInstruction: fbEffectiveSystem,
                  abortSignal: attemptSignal,
                  ...(sdkLvl ? { thinkingConfig: { thinkingLevel: sdkLvl } } : {}),
                  ...(params.maxOutputTokens ? { maxOutputTokens: params.maxOutputTokens } : {}),
                  ...(typeof params.temperature === 'number' && supportsGeminiSamplingParams(candidate)
                    ? { temperature: params.temperature }
                    : {}),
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
                if (isContextOverflowError(err)) return false;
                const msg = err instanceof Error ? err.message : String(err ?? '');
                if (isDailyQuotaErrorMessage(msg)) return false;
                const failureKind = classifyCircuitFailure(err);
                if (failureKind) {
                  probeConsumed = true;
                  lastRecorded429Err = err;
                  const snap = cb.recordFailure('gemini', failureKind, {
                    retryAfterMs: extractRetryAfterMsFromError(err),
                    error: err instanceof Error ? err.message : String(err),
                  });
                  if (snap.state === 'OPEN') {
                    const retryAfterMs = Math.max(
                      0,
                      (snap.openedUntilMs ?? Date.now() + 15_000) - Date.now(),
                    );
                    circuitState.openedErr = new CircuitBreakerOpenError('gemini', retryAfterMs, 'OPEN', failureKind);
                    return false;
                  }
                }
                return isTransientModelError(err);
              },
            },
          );
          probeConsumed = true;
          cb.recordSuccess('gemini');
          clearGeminiModelExhausted(candidate);
          providerTelemetry.record('gemini', { durationMs: Date.now() - candStartedAt, ok: true });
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
          providerTelemetry.record('gemini', {
            durationMs: Date.now() - candStartedAt,
            ok: false,
            failureKind: classifyCircuitFailure(gemErr),
            error: gemErr instanceof Error ? gemErr.message : String(gemErr),
          });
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
        if (usage?.promptTokens && !usage.estimated) {
          const est = computeEstimatedPromptTokens(candidate, effectiveGeminiSystem, params);
          calibrateTokenEstimator('gemini', est, usage.promptTokens);
        }
        pushAttempt({
          model: candidate,
          provider: 'gemini',
          attempt: attempts.length + 1,
          outcome: 'ok',
          durationMs: Date.now() - candStartedAt,
        });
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
          attempts,
          fallbackNote: `${params.model} unavailable; completed this step with ${candidate}.`,
        };
      } catch (err) {
        if (err instanceof BudgetExceededError) throw err;
        if (err instanceof PiiBlockedError) throw err;
        if (params.signal?.aborted) throw createAbortError();
        if (isContextOverflowError(err)) {
          settleActiveBudgetReservation(reservation);
          const recovered = await tryOverflowRecovery(candidate, err);
          if (recovered) return recovered;
          // Never quarantine a model on context_overflow (B-02).
          throw err;
        }
        lastErr = err;
        const errMsg = err instanceof Error ? err.message : String(err ?? '');
        pushAttempt({
          model: candidate,
          provider: candProv,
          attempt: attempts.length + 1,
          outcome: err instanceof CircuitBreakerOpenError ? 'skipped_circuit' : 'fallback',
          failureKind: classifyCircuitFailure(err) ?? undefined,
          errorCode: classifyProviderErrorCode(err),
          durationMs: Date.now() - candStartedAt,
          error: errMsg.slice(0, 220),
        });
        if (err instanceof CircuitBreakerOpenError) {
          openCircuitProviders.add(candProv);
          continue;
        }
        if (isUnsupportedCompletionsErrorMessage(errMsg)) {
          quarantineModel(candidate, 'Model does not support chat completions', Number.POSITIVE_INFINITY, 'unavailable');
          continue;
        }
        const classified = classifyModelError(err);
        if (classified.quarantineMs > 0) {
          quarantineModel(candidate, classified.reason, classified.quarantineMs, classified.kind);
        }
        if (!classified.retryable && !isTransientModelError(err)) throw err;
      } finally {
        settleActiveBudgetReservation(reservation);
      }
    }
    const errProvider = lastErr instanceof CircuitBreakerOpenError ? lastErr.provider : primaryProv;
    const formatted = formatActionableProviderError(lastErr ?? new Error('Model generation failed.'), {
      provider: errProvider,
      model: params.model,
      attempts,
    });
    throw new ProviderReliabilityError({
      code: formatted.code,
      message: formatted.message,
      fixHint: formatted.fixHint,
      provider: errProvider,
      model: params.model,
      attempts: formatted.attempts,
      originalError: lastErr,
    });
  }

  const ai = getGeminiClient();
  const primaryGemPii = applyPreEgressPiiGuard({
    provider: 'gemini',
    model: params.model,
    councilId: params.councilId ?? activeTelemetryStorage.getStore()?.session?.id ?? null,
    systemInstruction: params.systemInstruction,
    cachedPrefixContent: params.cachedPrefix?.content ?? null,
    contents: params.contents,
    messages: params.messages,
  });
  const effectivePrimaryGemSystem =
    primaryGemPii.summary.action === 'redact'
      ? (primaryGemPii.cachedPrefixContent?.trim()
          ? `${primaryGemPii.cachedPrefixContent.trim()}\n\n${primaryGemPii.systemInstruction}`.trim()
          : primaryGemPii.systemInstruction)
      : effectiveGeminiSystem;
  const primaryGemParams: ModelGenerationParams =
    primaryGemPii.summary.action === 'redact'
      ? { ...params, contents: primaryGemPii.contents, messages: primaryGemPii.messages }
      : params;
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
      systemInstruction: effectivePrimaryGemSystem,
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
      ...(typeof params.temperature === 'number' && supportsGeminiSamplingParams(modelId)
        ? { temperature: params.temperature }
        : {}),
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
  const nonExhaustedCascade = rawCascade.filter((m) => !isGeminiModelExhausted(m));
  const candidates: string[] = [...nonExhaustedCascade];
  // Always keep FAST_MODEL & DEFAULT_MODEL as a final Gemini safety net so a single
  // unexhausted paid model (e.g. gemini-4-argon) cannot strand the cascade without trying
  // FAST_MODEL if earlier models had a temporary cooldown.
  for (const safetyModel of [FAST_MODEL, DEFAULT_MODEL]) {
    if (
      !candidates.includes(safetyModel) &&
      (!allowedGeminiSet || allowedGeminiSet.has(safetyModel))
    ) {
      candidates.push(safetyModel);
    }
  }
  if (candidates.length === 0) {
    candidates.push(params.model);
  }

  const geminiContents = toGeminiContents(primaryGemParams);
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
    const reservation = reserveActiveBudgetForLlmCall({
      model: candidate,
      promptChars,
      maxOutputTokens: params.maxOutputTokens,
    });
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
              contents: geminiContents,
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
                contents: geminiContents,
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
            if (isContextOverflowError(err)) return false;
            const msg = err instanceof Error ? err.message : String(err ?? '');
            if (isDailyQuotaErrorMessage(msg)) return false;
            const failureKind = classifyCircuitFailure(err);
            if (failureKind) {
              probeConsumed = true;
              lastRecorded429Err = err;
              const snap = cb.recordFailure('gemini', failureKind, {
                retryAfterMs: extractRetryAfterMsFromError(err),
                error: msg,
              });
              if (snap.state === 'OPEN') {
                const retryAfterMs = Math.max(
                  0,
                  (snap.openedUntilMs ?? Date.now() + 15_000) - Date.now(),
                );
                circuitState.openedErr = new CircuitBreakerOpenError('gemini', retryAfterMs, 'OPEN', failureKind);
                return false;
              }
            }
            return isTransientModelError(err);
          },
        },
      );
      probeConsumed = true;
      cb.recordSuccess('gemini');
      clearGeminiModelExhausted(candidate);
      const thinkingText = extractThoughtsFromResponse(
        resp as unknown as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
        },
      );
      const finishReason = extractGeminiFinishReason(resp);
      const text = (resp.text ?? '').trim();
      const truncated = isTruncatedFinishReason(finishReason);
      const usage = extractGeminiUsage(resp);
      if (usage?.promptTokens && !usage.estimated) {
        const est = computeEstimatedPromptTokens(candidate, effectiveGeminiSystem, params);
        calibrateTokenEstimator('gemini', est, usage.promptTokens);
      }
      const durationMs = Date.now() - startedAt;
      llmRateScheduler.recordOutcome('gemini', durationMs, undefined);
      providerTelemetry.record('gemini', { durationMs, ok: true });
      pushAttempt({
        model: candidate,
        provider: 'gemini',
        attempt: attempts.length + 1,
        outcome: 'ok',
        durationMs,
      });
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
        attempts,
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
      if (err instanceof BudgetExceededError) throw err;
      if (err instanceof PiiBlockedError) throw err;
      if (params.signal?.aborted) throw createAbortError();
      if (isContextOverflowError(err)) {
        settleActiveBudgetReservation(reservation);
        const recovered = await tryOverflowRecovery(candidate, err);
        if (recovered) return recovered;
        throw err;
      }
      if (circuitState.openedErr) {
        lastErr = circuitState.openedErr;
        pushAttempt({
          model: candidate,
          provider: 'gemini',
          attempt: attempts.length + 1,
          outcome: 'skipped_circuit',
          failureKind: circuitState.openedErr.lastFailureKind,
          errorCode: 'PROVIDER_CIRCUIT_OPEN',
          durationMs: Date.now() - startedAt,
          error: circuitState.openedErr.message.slice(0, 220),
        });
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
      const elapsed = Date.now() - startedAt;
      const failureKind = classifyCircuitFailure(err);
      llmRateScheduler.recordOutcome('gemini', elapsed, msg);
      providerTelemetry.record('gemini', {
        durationMs: elapsed,
        ok: false,
        failureKind,
        error: msg,
      });
      pushAttempt({
        model: candidate,
        provider: 'gemini',
        attempt: attempts.length + 1,
        outcome: 'fallback',
        failureKind: failureKind ?? undefined,
        errorCode: classifyProviderErrorCode(err),
        durationMs: elapsed,
        error: msg.slice(0, 220),
      });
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
      settleActiveBudgetReservation(reservation);
      if (slotAcquired) {
        llmRateScheduler.release('gemini');
      }
    }
  }

  const crossBlockedSet = new Set(activePolicy?.blockedProviders ?? []);
  const crossAllowedSet =
    activePolicy?.allowedModelIds && activePolicy.allowedModelIds.length > 0
      ? new Set(activePolicy.allowedModelIds)
      : null;
  const crossCandidates: string[] = [];
  const pushCross = (id: string) => {
    if (!id || isKnownNonChatModelId(id) || crossCandidates.includes(id)) return;
    const prov = isNonGeminiModelId(id) ? getProviderFromModelId(id) : 'gemini';
    if (prov === 'gemini' || crossBlockedSet.has(prov) || !isLlmProviderConfigured(prov)) return;
    if (crossAllowedSet && !crossAllowedSet.has(id)) return;
    crossCandidates.push(id);
  };
  for (const fb of configuredFallbacks) {
    pushCross(fb);
  }
  if (allowAutoFallback) {
    const catalogModels = getCachedModelCatalog().models.filter((m) => !isKnownNonChatModelId(m.id));
    const autoCross = buildFallbackModelCandidates({
      primaryModel: params.model,
      catalog: catalogModels,
      policy: {
        ...(activePolicy ?? {}),
        blockedProviders: Array.from(new Set([...(activePolicy?.blockedProviders ?? []), 'gemini'])),
      },
      ...getAllProviderConfiguredFlags(),
      geminiConfigured: false,
      maxCandidates: 3,
    }).filter((id) => !isKnownNonChatModelId(id));
    for (const id of autoCross) pushCross(id);

    const blockedSet = new Set(activePolicy?.blockedProviders ?? []);
    const allowedCrossSet =
      activePolicy?.allowedModelIds && activePolicy.allowedModelIds.length > 0
        ? new Set(activePolicy.allowedModelIds)
        : null;
    for (const m of catalogModels) {
      if (crossCandidates.length >= 3) break;
      if (allowedCrossSet && !allowedCrossSet.has(m.id)) continue;
      const prov = m.provider ?? getProviderFromModelId(m.id);
      if (prov === 'gemini' || blockedSet.has(prov)) continue;
      if (!m.available || !isLlmProviderConfigured(prov)) continue;
      pushCross(m.id);
    }
  }

  const openCrossProviders = new Set<LlmProviderId>();
  const primaryGeminiErr = lastErr;
  for (const fallbackId of crossCandidates) {
    const fbProv = getProviderFromModelId(fallbackId);
    if (openCrossProviders.has(fbProv)) {
      continue;
    }
    if (!cb.canExecute(fbProv)) {
      const snap = cb.getSnapshot(fbProv);
      const retryAfterMs = snap.openedUntilMs
        ? Math.max(0, snap.openedUntilMs - Date.now())
        : 15_000;
      const openErr = new CircuitBreakerOpenError(
        fbProv,
        retryAfterMs,
        snap.state === 'HALF_OPEN' ? 'HALF_OPEN' : 'OPEN',
        snap.lastFailureKind,
      );
      openCrossProviders.add(fbProv);
      pushAttempt({
        model: fallbackId,
        provider: fbProv,
        attempt: attempts.length + 1,
        outcome: 'skipped_circuit',
        failureKind: openErr.lastFailureKind,
        errorCode: 'PROVIDER_CIRCUIT_OPEN',
        durationMs: 0,
        error: openErr.message.slice(0, 220),
      });
      if (!lastErr) lastErr = openErr;
      continue;
    }
    const fbStartedAt = Date.now();
    const fbTimeoutMs = resolveEffectiveTimeoutMs(fbProv, params.timeoutMs, params.isSubAgent, reliabilitySettings);
    if (params.signal?.aborted) {
      throw createAbortError();
    }
    checkActiveBudgetBeforeLlmCall();
    const reservation = reserveActiveBudgetForLlmCall({
      model: fallbackId,
      promptChars,
      maxOutputTokens: params.maxOutputTokens,
    });
    try {
      const res = await callWithTransientRetry(
        (_attempt, attemptSignal) =>
          callUniversalNonGeminiCompletion({
            model: fallbackId,
            contents: params.contents,
            messages: params.messages,
            systemInstruction: params.systemInstruction,
            thinkingLevel: params.thinkingLevel,
            jsonMode: params.responseMimeType === 'application/json',
            maxOutputTokens: params.maxOutputTokens,
            signal: attemptSignal,
            timeoutMs: fbTimeoutMs,
            cachedPrefix: params.cachedPrefix,
            idempotencyKey: callIdempotencyKey,
            councilId: params.councilId ?? activeTelemetryStorage.getStore()?.session?.id ?? null,
            max429Retries: 0,
            disableInterceptorRetry: true,
            retryBaseDelayMs,
            fetchImpl: params.fetchImpl,
            circuitBreaker: cb,
            randomFn: params.randomFn,
            ...(activePolicy?.allowedModelIds?.length ? { allowedModelIds: activePolicy.allowedModelIds } : {}),
          }),
        {
          maxRetries: perCandidateRetries,
          baseDelayMs: retryBaseDelayMs,
          timeoutMs: fbTimeoutMs,
          signal: params.signal,
          label: `Fallback ${fallbackId}`,
          randomFn: params.randomFn,
          isRetryable: (err) => {
            if (err instanceof CircuitBreakerOpenError || isContextOverflowError(err)) return false;
            return isTransientModelError(err);
          },
        },
      );
      if (res.usage?.promptTokens && !res.usage.estimated) {
        const est = computeEstimatedPromptTokens(res.usedModel, effectiveGeminiSystem, params);
        calibrateTokenEstimator(res.provider, est, res.usage.promptTokens);
      }
      pushAttempt({
        model: res.usedModel,
        provider: res.provider,
        attempt: attempts.length + 1,
        outcome: 'ok',
        durationMs: res.durationMs,
      });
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
        attempts,
        fallbackNote: `Gemini exhausted; seamlessly failed over to ${res.usedModel}.`,
      };
    } catch (err) {
      if (err instanceof BudgetExceededError) throw err;
      if (params.signal?.aborted) throw createAbortError();
      if (isContextOverflowError(err)) {
        settleActiveBudgetReservation(reservation);
        const recovered = await tryOverflowRecovery(fallbackId, err);
        if (recovered) return recovered;
        throw err;
      }
      if (err instanceof CircuitBreakerOpenError) {
        openCrossProviders.add(fbProv);
        if (!primaryGeminiErr) lastErr = err;
      } else {
        lastErr = err;
      }
      pushAttempt({
        model: fallbackId,
        provider: fbProv,
        attempt: attempts.length + 1,
        outcome: err instanceof CircuitBreakerOpenError ? 'skipped_circuit' : 'fallback',
        failureKind: classifyCircuitFailure(err) ?? undefined,
        errorCode: classifyProviderErrorCode(err),
        durationMs: Date.now() - fbStartedAt,
        error: (err instanceof Error ? err.message : String(err)).slice(0, 220),
      });
    } finally {
      settleActiveBudgetReservation(reservation);
    }
  }

  const finalErr = lastErr ?? primaryGeminiErr ?? new Error('Model generation failed.');
  const finalProvider: LlmProviderId =
    finalErr instanceof CircuitBreakerOpenError ? finalErr.provider : 'gemini';
  const formatted = formatActionableProviderError(finalErr, {
    provider: finalProvider,
    model: params.model,
    attempts,
  });
  throw new ProviderReliabilityError({
    code: formatted.code,
    message: formatted.message,
    fixHint: formatted.fixHint,
    provider: finalProvider,
    model: params.model,
    attempts: formatted.attempts,
    originalError: finalErr,
  });
}

registerDefaultCascadingModelCaller(callGeminiWithThinkingFallback);

export async function executeManagedGeminiCall<T>(params: {
  model: string;
  run: (attemptSignal: AbortSignal) => Promise<T>;
  promptChars?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  signal?: AbortSignal;
  agentName?: string;
  stage?: string;
  label?: string;
  circuitBreaker?: ProviderCircuitBreaker;
  extractUsage?: (result: T) => LlmTokenUsage | undefined;
  extractCompletionChars?: (result: T) => number;
  extractTruncated?: (result: T) => boolean;
  skipBudgetCheck?: boolean;
  session?: import('../../src/council/types').CouncilSession;
}): Promise<T> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }
  const cb = params.circuitBreaker ?? providerCircuitBreaker;
  const startedAt = Date.now();
  const promptChars = Math.max(0, Math.floor(params.promptChars ?? 0));
  if (!params.skipBudgetCheck) {
    checkActiveBudgetBeforeLlmCall(params.session);
  }
  if (!cb.canExecute('gemini')) {
    const snap = cb.getSnapshot('gemini');
    const retryAfterMs = snap.openedUntilMs ? Math.max(0, snap.openedUntilMs - Date.now()) : 15_000;
    throw new CircuitBreakerOpenError(
      'gemini',
      retryAfterMs,
      snap.state === 'HALF_OPEN' ? 'HALF_OPEN' : 'OPEN',
    );
  }

  const probeLease = cb.acquire('gemini');
  let probeConsumed = false;
  const circuitState: { openedErr: CircuitBreakerOpenError | null } = { openedErr: null };
  let slotAcquired = false;
  const reservation = params.skipBudgetCheck
    ? null
    : reserveActiveBudgetForLlmCall({
        model: params.model,
        promptChars,
        maxOutputTokens: params.maxOutputTokens,
        explicitSession: params.session,
      });

  try {
    await llmRateScheduler.acquireSlot('gemini', { signal: params.signal, maxWaitMs: 30_000 });
    slotAcquired = true;
    const result = await callWithTransientRetry(
      (_attempt, attemptSignal) => params.run(attemptSignal),
      {
        maxRetries: Math.max(0, Math.min(2, params.maxRetries ?? DEFAULT_TRANSIENT_RETRIES)),
        baseDelayMs: params.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS,
        timeoutMs: params.timeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS,
        signal: params.signal,
        label: params.label ?? `Gemini ${params.model}`,
        isRetryable: (err) => {
          if (isContextOverflowError(err)) return false;
          const msg = err instanceof Error ? err.message : String(err ?? '');
          if (isDailyQuotaErrorMessage(msg)) return false;
          const failureKind = classifyCircuitFailure(err);
          if (failureKind) {
            probeConsumed = true;
            const snap = cb.recordFailure('gemini', failureKind, {
              retryAfterMs: extractRetryAfterMsFromError(err),
              error: msg,
            });
            if (snap.state === 'OPEN') {
              const retryAfterMs = Math.max(0, (snap.openedUntilMs ?? Date.now() + 15_000) - Date.now());
              circuitState.openedErr = new CircuitBreakerOpenError('gemini', retryAfterMs, 'OPEN', failureKind);
              return false;
            }
          }
          return isTransientModelError(err);
        },
      },
    );
    probeConsumed = true;
    cb.recordSuccess('gemini');
    const durationMs = Date.now() - startedAt;
    llmRateScheduler.recordOutcome('gemini', durationMs, undefined);
    providerTelemetry.record('gemini', { durationMs, ok: true });

    const usage = params.extractUsage?.(result);
    if (usage?.promptTokens && !usage.estimated && promptChars > 0) {
      const est = Math.max(1, Math.ceil(promptChars / 3.8));
      calibrateTokenEstimator('gemini', est, usage.promptTokens);
    }
    recordActiveLlmTelemetry({
      session: params.session,
      model: params.model,
      agentName: params.agentName,
      stage: params.stage,
      usage,
      promptChars,
      completionChars: params.extractCompletionChars?.(result) ?? 0,
      truncated: params.extractTruncated?.(result) ?? false,
    });
    return result;
  } catch (err) {
    if (!probeConsumed) {
      cb.releaseAbortedProbe('gemini', probeLease.isHalfOpenProbe);
    }
    if (circuitState.openedErr) {
      throw circuitState.openedErr;
    }
    if (!(err instanceof Error && err.name === 'AbortError')) {
      const msg = err instanceof Error ? err.message : String(err);
      const elapsed = Date.now() - startedAt;
      llmRateScheduler.recordOutcome('gemini', elapsed, msg);
      providerTelemetry.record('gemini', {
        durationMs: elapsed,
        ok: false,
        failureKind: classifyCircuitFailure(err),
        error: msg,
      });
      if (isDailyQuotaErrorMessage(msg)) {
        markGeminiModelExhausted(params.model);
      }
    }
    throw err;
  } finally {
    settleActiveBudgetReservation(reservation);
    if (slotAcquired) {
      llmRateScheduler.release('gemini');
    }
  }
}

export async function streamUniversalModelCompletion(
  params: ModelGenerationParams,
  overflowRetried = false,
): Promise<ModelGenerationResult> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }
  checkActiveBudgetBeforeLlmCall();
  const startedAt = Date.now();
  const cb = params.circuitBreaker ?? providerCircuitBreaker;
  const callIdempotencyKey = params.idempotencyKey?.trim() || undefined;
  const effectiveSystem = params.cachedPrefix?.content?.trim()
    ? `${params.cachedPrefix.content.trim()}\n\n${params.systemInstruction}`.trim()
    : params.systemInstruction;
  const messagesCharLen = Array.isArray(params.messages)
    ? params.messages.reduce((sum, m) => sum + (m.content?.length ?? 0), 0)
    : 0;
  const promptChars = (effectiveSystem?.length ?? 0) + Math.max(params.contents?.length ?? 0, messagesCharLen);
  const perCallTimeoutMs =
    params.timeoutMs ?? (params.isSubAgent ? DEFAULT_SUBAGENT_TIMEOUT_MS : DEFAULT_MODEL_TIMEOUT_MS);

  let emittedAnyText = false;
  let accumulatedText = '';
  const forwardDelta = async (delta: string, offset: number, thoughtDelta?: string) => {
    if (delta) {
      emittedAnyText = true;
      accumulatedText += delta;
    }
    await params.onDelta?.(delta, offset, thoughtDelta);
  };

  const tryOverflowRecovery = async (failedModel: string, err: unknown): Promise<ModelGenerationResult | null> => {
    if (emittedAnyText || overflowRetried || !params.onContextOverflow || !isContextOverflowError(err)) {
      return null;
    }
    const recovered = await params.onContextOverflow({ model: failedModel, error: err, attempt: 1 });
    if (!recovered) return null;
    const nextRes = await streamUniversalModelCompletion(
      {
        ...params,
        contents: recovered.contents ?? params.contents,
        messages: recovered.messages ?? params.messages,
        systemInstruction: recovered.systemInstruction ?? params.systemInstruction,
        cachedPrefix: 'cachedPrefix' in recovered ? recovered.cachedPrefix : params.cachedPrefix,
        bypassCache: true,
      },
      true,
    );
    return {
      ...nextRes,
      overflowRecovered: true,
      fallbackNote: nextRes.fallbackNote ?? 'Prompt exceeded model window; compacted context and retried.',
    };
  };

  const primaryProvider = isNonGeminiModelId(params.model) ? getProviderFromModelId(params.model) : 'gemini';
  const reliabilitySettings = getReliabilitySettings();
  const configuredFallbacks = resolveConfiguredFallbackChain(
    params.model,
    reliabilitySettings,
    params.fallbackChain,
  );
  const effectiveTimeoutMs = resolveEffectiveTimeoutMs(
    primaryProvider,
    params.timeoutMs,
    params.isSubAgent,
    reliabilitySettings,
  );
  const stallTimeoutMs = resolveEffectiveStreamStallTimeoutMs(
    params.streamStallTimeoutMs,
    reliabilitySettings,
  );
  const attempts: RetryAttemptSummary[] = [];
  const pushAttempt = (rec: RetryAttemptSummary) => {
    attempts.push(rec);
    params.onAttempt?.(rec);
  };
  const reservation = reserveActiveBudgetForLlmCall({
    model: params.model,
    promptChars,
    maxOutputTokens: params.maxOutputTokens,
  });

  try {
    if (primaryProvider !== 'gemini') {
      const streamed = await streamUniversalLlmCompletion({
        model: params.model,
        contents: params.contents,
        messages: params.messages,
        systemInstruction: params.systemInstruction,
        thinkingLevel: params.thinkingLevel,
        jsonMode: params.responseMimeType === 'application/json',
        maxOutputTokens: params.maxOutputTokens,
        signal: params.signal,
        timeoutMs: effectiveTimeoutMs,
        streamStallTimeoutMs: params.streamStallTimeoutMs,
        cachedPrefix: params.cachedPrefix,
        idempotencyKey: callIdempotencyKey,
        councilId: params.councilId ?? activeTelemetryStorage.getStore()?.session?.id ?? null,
        disableInterceptorRetry: true,
        fetchImpl: params.fetchImpl,
        circuitBreaker: cb,
        randomFn: params.randomFn,
        onDelta: (ev) => forwardDelta(ev.delta, ev.offset, ev.thoughtDelta),
      });
      if (streamed.usage?.promptTokens && !streamed.usage.estimated) {
        const est = computeEstimatedPromptTokens(streamed.usedModel, effectiveSystem, params);
        calibrateTokenEstimator(streamed.provider, est, streamed.usage.promptTokens);
      }
      pushAttempt({
        model: streamed.usedModel,
        provider: streamed.provider,
        attempt: attempts.length + 1,
        outcome: 'ok',
        durationMs: streamed.durationMs,
      });
      recordActiveLlmTelemetry({
        model: streamed.usedModel,
        agentName: params.agentName,
        stage: params.stage,
        idempotencyKey: callIdempotencyKey,
        usage: streamed.usage,
        promptChars,
        completionChars: streamed.text.length,
        truncated: streamed.truncated,
      });
      return {
        text: streamed.text,
        usedModel: streamed.usedModel,
        durationMs: streamed.durationMs,
        ...(streamed.thoughtText ? { thinkingText: streamed.thoughtText } : {}),
        ...(streamed.finishReason ? { finishReason: streamed.finishReason } : {}),
        truncated: streamed.truncated,
        ...(streamed.usage ? { usage: streamed.usage } : {}),
        attempts,
      };
    }

    // Native Gemini streaming via getGeminiClient() so mocks & API keys stay centralized.
    const ai = getGeminiClient();
    const streamGemPii = applyPreEgressPiiGuard({
      provider: 'gemini',
      model: params.model,
      councilId: params.councilId ?? activeTelemetryStorage.getStore()?.session?.id ?? null,
      systemInstruction: params.systemInstruction,
      cachedPrefixContent: params.cachedPrefix?.content ?? null,
      contents: params.contents,
      messages: params.messages,
    });
    const streamEffectiveSystem =
      streamGemPii.summary.action === 'redact'
        ? (streamGemPii.cachedPrefixContent?.trim()
            ? `${streamGemPii.cachedPrefixContent.trim()}\n\n${streamGemPii.systemInstruction}`.trim()
            : streamGemPii.systemInstruction)
        : effectiveSystem;
    const streamGemParams: ModelGenerationParams =
      streamGemPii.summary.action === 'redact'
        ? { ...params, contents: streamGemPii.contents, messages: streamGemPii.messages }
        : params;
    const isAutoThinking = String(params.thinkingLevel ?? 'AUTO').trim().toUpperCase() === 'AUTO';
    const sdkLevel = isAutoThinking
      ? undefined
      : toSdkThinkingLevel(normalizeThinkingLevel(params.model, params.thinkingLevel));
    const geminiContents = toGeminiContents(streamGemParams);
    const probeLease = cb.acquire('gemini');
    let probeConsumed = false;
    let slotAcquired = false;
    let finishReason: string | undefined;
    let usage: LlmTokenUsage | undefined;
    let thinkingText = '';

    try {
      await llmRateScheduler.acquireSlot('gemini', { signal: params.signal, maxWaitMs: 30_000 });
      slotAcquired = true;
      await runWithTimeoutGuard(
        async (attemptSignal) => {
          const stallCtrl = new AbortController();
          const onOuterAbort = () => stallCtrl.abort(attemptSignal.reason ?? createAbortError());
          attemptSignal.addEventListener('abort', onOuterAbort, { once: true });
          try {
          const modelsApi = ai.models as unknown as {
            generateContentStream?: (args: Record<string, unknown>) => Promise<AsyncIterable<Record<string, unknown>>>;
            generateContent: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
          };
          const config: Record<string, unknown> = {
            systemInstruction: streamEffectiveSystem,
            abortSignal: stallCtrl.signal,
            ...(sdkLevel ? { thinkingConfig: { thinkingLevel: sdkLevel } } : {}),
            ...(params.maxOutputTokens ? { maxOutputTokens: params.maxOutputTokens } : {}),
            ...(params.responseMimeType ? { responseMimeType: params.responseMimeType } : {}),
            ...(params.responseSchema ? { responseSchema: params.responseSchema } : {}),
          };

          if (typeof modelsApi.generateContentStream === 'function') {
            try {
              const stream = await modelsApi.generateContentStream({
                model: params.model,
                contents: geminiContents,
                config,
              });
              const iterator = stream[Symbol.asyncIterator]();
              try {
                while (true) {
                  if (stallCtrl.signal.aborted) throw createAbortError();
                  const step = stallTimeoutMs
                    ? await nextWithIdleTimeout(iterator.next(), {
                        idleTimeoutMs: stallTimeoutMs,
                        provider: 'gemini',
                        model: params.model,
                        partialText: accumulatedText,
                        onStall: (stallErr) => stallCtrl.abort(stallErr),
                      })
                    : await iterator.next();
                  if (step.done) break;
                  const chunk = step.value;
                  if (stallCtrl.signal.aborted) throw createAbortError();
                  const chunkUsage = extractGeminiUsage(chunk);
                  if (chunkUsage) usage = chunkUsage;
                  const cand = (
                    chunk.candidates as
                      | Array<{
                          finishReason?: string | null;
                          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
                        }>
                      | undefined
                  )?.[0];
                  if (typeof cand?.finishReason === 'string' && cand.finishReason.trim()) {
                    finishReason = cand.finishReason.trim();
                  }
                  const parts = cand?.content?.parts;
                  if (Array.isArray(parts)) {
                    for (const part of parts) {
                      if (typeof part?.text !== 'string' || !part.text) continue;
                      if (part.thought) {
                        thinkingText += part.text;
                        await forwardDelta('', accumulatedText.length, part.text);
                      } else {
                        await forwardDelta(part.text, accumulatedText.length);
                      }
                    }
                  } else if (typeof chunk.text === 'string' && chunk.text) {
                    await forwardDelta(chunk.text, accumulatedText.length);
                  }
                }
              } finally {
                try {
                  await iterator.return?.();
                } catch {
                  // ignore close error
                }
              }
            } catch (streamErr) {
              if (
                emittedAnyText ||
                stallCtrl.signal.aborted ||
                streamErr instanceof StreamStallError ||
                isContextOverflowError(streamErr)
              ) {
                throw streamErr;
              }
              const resp = await modelsApi.generateContent({
                model: params.model,
                contents: geminiContents,
                config,
              });
              const fallbackText = (typeof resp.text === 'string' ? resp.text : '').trim();
              if (fallbackText) {
                await forwardDelta(fallbackText, 0);
              }
              usage = extractGeminiUsage(resp) ?? usage;
              finishReason = extractGeminiFinishReason(resp) ?? finishReason;
            }
          } else {
            const resp = await modelsApi.generateContent({
              model: params.model,
              contents: geminiContents,
              config,
            });
            const fallbackText = (typeof resp.text === 'string' ? resp.text : '').trim();
            if (fallbackText) {
              await forwardDelta(fallbackText, 0);
            }
            usage = extractGeminiUsage(resp) ?? usage;
            finishReason = extractGeminiFinishReason(resp) ?? finishReason;
          }
          } finally {
            attemptSignal.removeEventListener('abort', onOuterAbort);
          }
        },
        {
          timeoutMs: effectiveTimeoutMs,
          parentSignal: params.signal,
          label: `Stream Gemini ${params.model}`,
        },
      );

      probeConsumed = true;
      cb.recordSuccess('gemini');
      clearGeminiModelExhausted(params.model);
      const finalText = accumulatedText.trim();
      const truncated = isTruncatedFinishReason(finishReason);
      const durationMs = Date.now() - startedAt;
      llmRateScheduler.recordOutcome('gemini', durationMs, undefined);
      providerTelemetry.record('gemini', { durationMs, ok: true });
      if (usage?.promptTokens && !usage.estimated) {
        const est = computeEstimatedPromptTokens(params.model, effectiveSystem, params);
        calibrateTokenEstimator('gemini', est, usage.promptTokens);
      }
      pushAttempt({
        model: params.model,
        provider: 'gemini',
        attempt: attempts.length + 1,
        outcome: 'ok',
        durationMs,
      });
      recordActiveLlmTelemetry({
        model: params.model,
        agentName: params.agentName,
        stage: params.stage,
        idempotencyKey: callIdempotencyKey,
        usage,
        promptChars,
        completionChars: finalText.length,
        truncated,
      });
      return {
        text: finalText,
        usedModel: params.model,
        ...(thinkingText.trim() ? { thinkingText: thinkingText.trim() } : {}),
        durationMs,
        ...(finishReason ? { finishReason } : {}),
        truncated,
        ...(usage ? { usage } : {}),
        attempts,
      };
    } catch (gemErr) {
      if (!probeConsumed) {
        const failureKind = classifyCircuitFailure(gemErr);
        if (failureKind) {
          probeConsumed = true;
          cb.recordFailure('gemini', failureKind, {
            error: gemErr instanceof Error ? gemErr.message : String(gemErr),
          });
        } else {
          cb.releaseAbortedProbe('gemini', probeLease.isHalfOpenProbe);
        }
      }
      const elapsed = Date.now() - startedAt;
      if (!(gemErr instanceof Error && gemErr.name === 'AbortError')) {
        llmRateScheduler.recordOutcome('gemini', elapsed, gemErr instanceof Error ? gemErr.message : String(gemErr));
        providerTelemetry.record('gemini', {
          durationMs: elapsed,
          ok: false,
          failureKind: classifyCircuitFailure(gemErr),
          error: gemErr instanceof Error ? gemErr.message : String(gemErr),
        });
      }
      throw gemErr;
    } finally {
      if (slotAcquired) {
        llmRateScheduler.release('gemini');
      }
    }
  } catch (err) {
    if (err instanceof BudgetExceededError) throw err;
    if (err instanceof PiiBlockedError) throw err;
    if (err instanceof PartialStreamError) throw err;
    if (emittedAnyText) {
      throw new PartialStreamError({
        message: err instanceof Error ? err.message : String(err),
        partialText: accumulatedText,
        usedModel: params.model,
        originalError: err,
        code: err instanceof StreamStallError ? err.code : undefined,
      });
    }
    if (params.signal?.aborted) throw createAbortError();
    if (isContextOverflowError(err)) {
      settleActiveBudgetReservation(reservation);
      const recovered = await tryOverflowRecovery(params.model, err);
      if (recovered) return recovered;
      throw err;
    }
    pushAttempt({
      model: params.model,
      provider: primaryProvider,
      attempt: attempts.length + 1,
      outcome: err instanceof CircuitBreakerOpenError ? 'skipped_circuit' : 'fallback',
      failureKind: classifyCircuitFailure(err) ?? undefined,
      errorCode: classifyProviderErrorCode(err),
      durationMs: Date.now() - startedAt,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 220),
    });

    // Strict pre-token failover parity: ONLY runs when zero text deltas were emitted.
    if (
      isTransientModelError(err) ||
      err instanceof CircuitBreakerOpenError ||
      err instanceof StreamStallError
    ) {
      settleActiveBudgetReservation(reservation);
      for (const fallbackId of configuredFallbacks) {
        if (params.signal?.aborted) throw createAbortError();
        const fbProv = isNonGeminiModelId(fallbackId) ? getProviderFromModelId(fallbackId) : 'gemini';
        if (!isLlmProviderConfigured(fbProv)) continue;
        const fbStart = Date.now();
        try {
          if (fbProv !== 'gemini') {
            const fbStream = await streamUniversalLlmCompletion({
              model: fallbackId,
              contents: params.contents,
              messages: params.messages,
              systemInstruction: params.systemInstruction,
              thinkingLevel: params.thinkingLevel,
              jsonMode: params.responseMimeType === 'application/json',
              maxOutputTokens: params.maxOutputTokens,
              signal: params.signal,
              timeoutMs: resolveEffectiveTimeoutMs(fbProv, params.timeoutMs, params.isSubAgent, reliabilitySettings),
              streamStallTimeoutMs: params.streamStallTimeoutMs,
              cachedPrefix: params.cachedPrefix,
              idempotencyKey: callIdempotencyKey,
              councilId: params.councilId ?? activeTelemetryStorage.getStore()?.session?.id ?? null,
              disableInterceptorRetry: true,
              fetchImpl: params.fetchImpl,
              circuitBreaker: cb,
              randomFn: params.randomFn,
              onDelta: (ev) => forwardDelta(ev.delta, ev.offset, ev.thoughtDelta),
            });
            pushAttempt({
              model: fbStream.usedModel,
              provider: fbStream.provider,
              attempt: attempts.length + 1,
              outcome: 'ok',
              durationMs: fbStream.durationMs,
            });
            recordActiveLlmTelemetry({
              model: fbStream.usedModel,
              agentName: params.agentName,
              stage: params.stage,
              idempotencyKey: callIdempotencyKey,
              usage: fbStream.usage,
              promptChars,
              completionChars: fbStream.text.length,
              truncated: fbStream.truncated,
            });
            return {
              text: fbStream.text,
              usedModel: fbStream.usedModel,
              durationMs: fbStream.durationMs,
              ...(fbStream.thoughtText ? { thinkingText: fbStream.thoughtText } : {}),
              ...(fbStream.finishReason ? { finishReason: fbStream.finishReason } : {}),
              truncated: fbStream.truncated,
              ...(fbStream.usage ? { usage: fbStream.usage } : {}),
              attempts,
              fallbackNote: `${params.model} failed before emitting tokens; streamed with fallback ${fbStream.usedModel}.`,
            };
          } else {
            // Gemini fallback model in reliability.providerFallbackChain (pre-token only).
            const fbPii = applyPreEgressPiiGuard({
              provider: 'gemini',
              model: fallbackId,
              systemInstruction: params.systemInstruction,
              contents: params.contents,
              messages: params.messages,
              councilId: params.councilId,
            });
            const fbSystemInstruction =
              fbPii.summary.action === 'redact' ? fbPii.systemInstruction : params.systemInstruction;
            const fbRawContents = fbPii.summary.action === 'redact' ? fbPii.contents : params.contents;
            const fbRawMessages = fbPii.summary.action === 'redact' ? fbPii.messages : params.messages;
            const ai = getGeminiClient();
            const fbContents =
              fbRawMessages && fbRawMessages.length > 0
                ? normalizeProviderMessages({ contents: fbRawContents, messages: fbRawMessages }).map((m) => ({
                    role: m.role === 'assistant' ? 'model' : 'user',
                    parts: [{ text: m.content }],
                  }))
                : fbRawContents;
            const fbConfig: Record<string, unknown> = {
              ...(fbSystemInstruction ? { systemInstruction: fbSystemInstruction } : {}),
              ...(params.maxOutputTokens ? { maxOutputTokens: params.maxOutputTokens } : {}),
              ...(params.responseMimeType ? { responseMimeType: params.responseMimeType } : {}),
            };
            const fbModelsApi = ai.models as unknown as {
              generateContentStream?: (req: unknown) => Promise<AsyncIterable<Record<string, unknown>>>;
              generateContent: (req: unknown) => Promise<Record<string, unknown>>;
            };
            let fbUsage: LlmTokenUsage | undefined;
            let fbFinishReason: string | undefined;
            if (typeof fbModelsApi.generateContentStream === 'function') {
              const stream = await fbModelsApi.generateContentStream({
                model: fallbackId,
                contents: fbContents,
                config: fbConfig,
              });
              const iter = stream[Symbol.asyncIterator]();
              try {
                while (true) {
                  const next = stallTimeoutMs
                    ? await nextWithIdleTimeout(iter.next(), {
                        idleTimeoutMs: stallTimeoutMs,
                        provider: 'gemini',
                        model: fallbackId,
                        partialText: accumulatedText,
                      })
                    : await iter.next();
                  if (next.done) break;
                  const chunk = next.value;
                  const cu = extractGeminiUsage(chunk);
                  if (cu) fbUsage = cu;
                  if (typeof chunk.text === 'string' && chunk.text) {
                    await forwardDelta(chunk.text, accumulatedText.length);
                  }
                }
              } finally {
                try {
                  await iter.return?.();
                } catch {
                  // ignore close error
                }
              }
            } else {
              const resp = await fbModelsApi.generateContent({
                model: fallbackId,
                contents: fbContents,
                config: fbConfig,
              });
              const txt = (typeof resp.text === 'string' ? resp.text : '').trim();
              if (txt) await forwardDelta(txt, 0);
              fbUsage = extractGeminiUsage(resp) ?? fbUsage;
              fbFinishReason = extractGeminiFinishReason(resp) ?? fbFinishReason;
            }
            const fbDurationMs = Date.now() - fbStart;
            const fbTruncated = isTruncatedFinishReason(fbFinishReason);
            pushAttempt({
              model: fallbackId,
              provider: 'gemini',
              attempt: attempts.length + 1,
              outcome: 'ok',
              durationMs: fbDurationMs,
            });
            recordActiveLlmTelemetry({
              model: fallbackId,
              agentName: params.agentName,
              stage: params.stage,
              idempotencyKey: callIdempotencyKey,
              usage: fbUsage,
              promptChars,
              completionChars: accumulatedText.length,
              truncated: fbTruncated,
            });
            return {
              text: accumulatedText,
              usedModel: fallbackId,
              durationMs: fbDurationMs,
              ...(fbFinishReason ? { finishReason: fbFinishReason } : {}),
              truncated: fbTruncated,
              ...(fbUsage ? { usage: fbUsage } : {}),
              attempts,
              fallbackNote: `${params.model} failed before emitting tokens; streamed with Gemini fallback ${fallbackId}.`,
            };
          }
        } catch (fbErr) {
          if (fbErr instanceof BudgetExceededError) throw fbErr;
          if (fbErr instanceof PiiBlockedError) throw fbErr;
          if (fbErr instanceof PartialStreamError || emittedAnyText) {
            throw fbErr instanceof PartialStreamError
              ? fbErr
              : new PartialStreamError({
                  message: fbErr instanceof Error ? fbErr.message : String(fbErr),
                  partialText: accumulatedText,
                  usedModel: fallbackId,
                  originalError: fbErr,
                  code: fbErr instanceof StreamStallError ? fbErr.code : undefined,
                });
          }
          pushAttempt({
            model: fallbackId,
            provider: fbProv,
            attempt: attempts.length + 1,
            outcome: fbErr instanceof CircuitBreakerOpenError ? 'skipped_circuit' : 'fallback',
            failureKind: classifyCircuitFailure(fbErr) ?? undefined,
            errorCode: classifyProviderErrorCode(fbErr),
            durationMs: Date.now() - fbStart,
            error: (fbErr instanceof Error ? fbErr.message : String(fbErr)).slice(0, 220),
          });
        }
      }

      if (reliabilitySettings.autoFallbackEnabled || Boolean(params.fallbackChain?.length)) {
        const fallback = await executeUpstreamModelCall(
          { ...params, onDelta: undefined },
          overflowRetried,
        );
        if (fallback.text) {
          await forwardDelta(fallback.text, 0, fallback.thinkingText);
        }
        return {
          ...fallback,
          attempts: [...attempts, ...(fallback.attempts ?? [])],
        };
      }
    }
    throw err;
  } finally {
    settleActiveBudgetReservation(reservation);
  }
}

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
