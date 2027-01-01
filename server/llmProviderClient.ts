import { GoogleGenAI } from '@google/genai';
import type {
  ApiKeyProviderId,
  KeyTestResult,
  LlmProviderId,
  LlmProviderStatus,
  ModelCatalogEntry,
  ReasoningSupport,
  ThinkingLevelOption,
} from '../src/council/types';
import {
  buildOpenAiReasoningPayload,
  normalizeEffortToken,
  stripUnsupportedReasoningParams,
} from '../src/council/reasoningSupport';
import {
  getProviderFromModelId,
  stripProviderPrefix,
} from '../src/council/modelCapabilities';
import { isContextOverflowError } from '../src/council/modelResilience';
import {
  LlmRateScheduler,
  parseDurationOrResetMs,
  parseRateLimitResetMs,
} from '../src/council/rateLimiter';
import {
  getApiKeySource,
  getProviderKeyDefinition,
  getProviderLimits,
  getResolvedApiKey,
  getResolvedProviderBaseUrl,
  isProviderConfiguredInStore,
  LLM_PROVIDER_IDS,
  maskApiKey,
  sanitizeBaseUrl,
} from './providerKeyStore';
import { resolveReasoningSupport } from './reasoningRegistry';
import { applyPreEgressPiiGuard } from './engine/piiScanner';
import {
  CircuitBreakerOpenError,
  classifyCircuitFailure,
  computeExponentialBackoffWithJitterMs,
  createAbortError,
  providerCircuitBreaker,
  sleepWithImmediateAbort,
  type ProviderCircuitBreaker,
} from './engine/providerCircuitBreaker';
import type { CachedPromptPrefix } from './engine/promptPrefixCache';
import { resolveModelWindowAndPricing } from './modelCatalog';
import { runWithoutCoarenaInterceptorRetry } from './coarenaFetchInterceptor';
import { nextWithIdleTimeout, PartialStreamError, StreamStallError } from './engine/streamingHelper';
import {
  getReliabilitySettings,
  parseRetryAfterHeaderMs,
  ProviderHttpError,
  providerTelemetry,
  resolveEffectiveStreamStallTimeoutMs,
} from './engine/providerReliability';

export const llmRateScheduler = new LlmRateScheduler();

export const ANTHROPIC_API_VERSION = '2023-06-01';

export interface LlmTokenUsage {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  reasoningTokens?: number;
  totalTokens: number;
  estimated?: boolean;
}

export interface LlmCompletionResult {
  text: string;
  usedModel: string;
  provider: LlmProviderId;
  durationMs: number;
  thoughtText?: string;
  finishReason?: string;
  truncated: boolean;
  usage?: LlmTokenUsage;
}

export interface LlmChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface OpenAiCompatCallParams {
  model: string;
  contents: string;
  /** Optional structured multi-turn conversation history across all providers. */
  messages?: LlmChatMessage[];
  systemInstruction: string;
  thinkingLevel?: ThinkingLevelOption;
  reasoningSupport?: ReasoningSupport;
  jsonMode?: boolean;
  maxOutputTokens?: number;
  /** Optional model output ceiling override for clamping Anthropic/OpenAI max_tokens. */
  modelOutputLimit?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /** Shared byte-identical PDF/evidence context prefix for provider-side prompt prefix caching. */
  cachedPrefix?: Pick<CachedPromptPrefix, 'key' | 'content' | 'ttlSeconds'>;
  /** Deterministic idempotency key for retry-safe cost accounting and request tracing. */
  idempotencyKey?: string;
  /** Maximum HTTP 429 retries with exponential backoff + jitter (default 2). */
  max429Retries?: number;
  /** When true, bypasses nested Coarena fetch-interceptor retries (used by modelGateway). */
  disableInterceptorRetry?: boolean;
  /** Base backoff delay in ms for HTTP 429 retries (default 500). */
  retryBaseDelayMs?: number;
  /** Max backoff delay in ms for HTTP 429 retries (default 15_000). */
  retryMaxDelayMs?: number;
  /** Optional circuit breaker override (defaults to shared providerCircuitBreaker). */
  circuitBreaker?: ProviderCircuitBreaker;
  /** Optional deterministic random generator for jitter backoff tests. */
  randomFn?: () => number;
  /** Optional request timeout override (ms). */
  timeoutMs?: number;
  /** Optional inter-chunk idle stream-stall timeout override (ms; null/0 disables). */
  streamStallTimeoutMs?: number | null;
  /** Optional council ID for PII audit attribution. */
  councilId?: string | null;
  /** Optional allowlist of permitted model IDs for internal same-provider fallbacks. */
  allowedModelIds?: string[];
}

export interface OllamaDiscoveredModel {
  id: string;
  name: string;
  sizeBytes?: number;
  family?: string;
  parameterSize?: string;
  modifiedAt?: string;
}

export interface OllamaDiscoveryResult {
  reachable: boolean;
  baseUrl: string;
  models: OllamaDiscoveredModel[];
  error?: string;
}

export interface CustomEndpointTestResult {
  ok: boolean;
  baseUrl: string;
  latencyMs: number;
  models: string[];
  message: string;
}

export interface EmbedTextsOptions {
  provider?: LlmProviderId;
  model?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export interface EmbedTextsResult {
  vectors: number[][];
  provider: LlmProviderId;
  model: string;
  dimensions: number;
  usage?: LlmTokenUsage;
}

const DEFAULT_PROVIDER_BASE_URLS: Partial<Record<LlmProviderId, string>> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  openrouter: 'https://openrouter.ai/api/v1',
  ollama: 'http://127.0.0.1:11434',
  lmstudio: 'http://127.0.0.1:1234/v1',
  subq: 'https://api.subq.ai/v1',
  coarena: 'https://coarena.ai/api/v1',
  crowllm: 'https://crowllm.com/v1',
};

const ANTHROPIC_THINKING_BUDGETS: Record<string, number> = {
  ultra_fast: 1024,
  fast: 1024,
  minimal: 1024,
  low: 2048,
  medium: 6000,
  on: 8000,
  high: 12000,
  xhigh: 20000,
  max: 32000,
};

const OPENAI_COMPAT_TEST_PROVIDERS = new Set<ApiKeyProviderId>([
  'openai',
  'openrouter',
  'subq',
  'coarena',
  'crowllm',
]);

const stripTrailingV1 = (url: string): string => url.replace(/\/+$/, '').replace(/\/v1$/i, '');

function ensureOpenAiV1BaseUrl(url: string): string {
  const clean = url.replace(/\/+$/, '');
  return /\/v1$/i.test(clean) ? clean : `${clean}/v1`;
}

export function getProviderBaseUrl(provider: LlmProviderId): string {
  return (getResolvedProviderBaseUrl(provider) ?? DEFAULT_PROVIDER_BASE_URLS[provider] ?? '').replace(/\/+$/, '');
}

export function getOpenAiProviderBaseUrl(provider: LlmProviderId): string {
  const base = getProviderBaseUrl(provider);
  if (!base) {
    throw new Error(
      provider === 'custom'
        ? 'Custom LLM endpoint baseUrl is not configured. Add a base URL in Settings > Providers.'
        : `Base URL is not configured for provider ${provider}.`,
    );
  }
  return provider === 'ollama' ? ensureOpenAiV1BaseUrl(base) : base;
}

export function getAnthropicBaseUrl(): string {
  return stripTrailingV1(getProviderBaseUrl('anthropic') || 'https://api.anthropic.com');
}

export function getOllamaNativeBaseUrl(override?: string): string {
  return stripTrailingV1(sanitizeBaseUrl(override) ?? (getProviderBaseUrl('ollama') || 'http://127.0.0.1:11434'));
}

export function isLlmProviderConfigured(provider: LlmProviderId): boolean {
  return isProviderConfiguredInStore(provider);
}

export function syncLlmRatePoliciesFromStore(): void {
  for (const id of LLM_PROVIDER_IDS) {
    const def = getProviderKeyDefinition(id);
    const limits = getProviderLimits(id);
    const isCustom =
      limits.rpmLimit !== def.defaultRpm || limits.concurrencyLimit !== def.defaultConcurrency;
    llmRateScheduler.setPolicy(
      id,
      { rpm: limits.rpmLimit, maxConcurrent: limits.concurrencyLimit },
      isCustom ? 'custom' : 'default',
    );
  }
}

export function buildOpenAiCompatHeaders(
  provider: LlmProviderId,
  key?: string | null,
  extra?: Record<string, string>,
): Record<string, string> {
  return {
    ...extra,
    ...(key ? { Authorization: `Bearer ${key}` } : {}),
    ...(provider === 'openrouter'
      ? {
          'HTTP-Referer': process.env.OPENROUTER_REFERER?.trim() || 'https://council.local',
          'X-Title': process.env.OPENROUTER_APP_TITLE?.trim() || 'Council Research Studio',
        }
      : {}),
  };
}

export function extractOpenAiModelRows(payload: unknown): Array<Record<string, unknown>> {
  if (!payload || typeof payload !== 'object') return [];
  const p = payload as { data?: unknown; models?: unknown };
  if (Array.isArray(p.data)) return p.data as Array<Record<string, unknown>>;
  if (Array.isArray(p.models)) return p.models as Array<Record<string, unknown>>;
  return [];
}

async function withTimeoutSignal<T>(
  timeoutMs: number,
  parentSignal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (parentSignal?.aborted) {
    throw createAbortError('Request aborted before dispatch.');
  }
  const controller = new AbortController();
  let rejectOnAbort: ((err: Error) => void) | null = null;
  const abortPromise = new Promise<never>((_, reject) => {
    rejectOnAbort = reject;
  });
  const timer = setTimeout(() => {
    const timeoutErr = new Error(`Request timed out after ${timeoutMs}ms`);
    timeoutErr.name = 'TimeoutError';
    controller.abort(timeoutErr);
  }, timeoutMs);
  const onAbort = () => {
    controller.abort(parentSignal?.reason ?? createAbortError('Request aborted.'));
    rejectOnAbort?.(createAbortError('Request aborted.'));
  };
  parentSignal?.addEventListener('abort', onAbort, { once: true });
  try {
    const work = run(controller.signal);
    work.catch(() => {});
    return await Promise.race([work, abortPromise]);
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener('abort', onAbort);
  }
}

function toSafeInt(val: unknown): number {
  const num = Number(val);
  return Number.isFinite(num) && num >= 0 ? Math.round(num) : 0;
}

export function extractGeminiUsage(response: unknown): LlmTokenUsage | undefined {
  if (!response || typeof response !== 'object') return undefined;
  const meta = (response as { usageMetadata?: Record<string, unknown> }).usageMetadata;
  if (!meta || typeof meta !== 'object') return undefined;
  const promptTokens = toSafeInt(meta.promptTokenCount ?? meta.inputTokenCount);
  const completionTokens = toSafeInt(meta.candidatesTokenCount ?? meta.outputTokenCount);
  const cachedTokens = toSafeInt(meta.cachedContentTokenCount);
  const reasoningTokens = toSafeInt(meta.thoughtsTokenCount);
  const totalTokens = toSafeInt(meta.totalTokenCount) || promptTokens + completionTokens + reasoningTokens;
  if (promptTokens === 0 && completionTokens === 0 && totalTokens === 0) return undefined;
  return {
    promptTokens,
    completionTokens: completionTokens + reasoningTokens,
    cachedTokens,
    ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
    totalTokens,
  };
}

export function extractOpenAiUsage(usage: unknown): LlmTokenUsage | undefined {
  if (!usage || typeof usage !== 'object') return undefined;
  const u = usage as Record<string, unknown>;
  const promptTokens = toSafeInt(u.prompt_tokens ?? u.input_tokens);
  const completionTokens = toSafeInt(u.completion_tokens ?? u.output_tokens);
  const promptDetails = (u.prompt_tokens_details ?? u.input_tokens_details) as Record<string, unknown> | undefined;
  const completionDetails = (u.completion_tokens_details ?? u.output_tokens_details) as Record<string, unknown> | undefined;
  const cachedTokens = toSafeInt(promptDetails?.cached_tokens ?? u.cache_read_input_tokens ?? u.cached_tokens);
  const reasoningTokens = toSafeInt(completionDetails?.reasoning_tokens ?? u.reasoning_tokens);
  const totalTokens = toSafeInt(u.total_tokens) || promptTokens + completionTokens;
  if (promptTokens === 0 && completionTokens === 0 && totalTokens === 0) return undefined;
  return {
    promptTokens,
    completionTokens,
    cachedTokens,
    ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
    totalTokens,
  };
}

export function extractAnthropicUsage(usage: unknown): LlmTokenUsage | undefined {
  if (!usage || typeof usage !== 'object') return undefined;
  const u = usage as Record<string, unknown>;
  const cacheRead = toSafeInt(u.cache_read_input_tokens);
  const promptTokens = toSafeInt(u.input_tokens) + cacheRead + toSafeInt(u.cache_creation_input_tokens);
  const completionTokens = toSafeInt(u.output_tokens);
  if (promptTokens === 0 && completionTokens === 0) return undefined;
  return { promptTokens, completionTokens, cachedTokens: cacheRead, totalTokens: promptTokens + completionTokens };
}

function isOpaqueReasoningBlob(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (/^(rt\d+\.\d+\.|gAAAA|eyJ[A-Za-z0-9_-]{30,})/.test(trimmed)) return true;
  if (trimmed.length >= 96 && !/\s/.test(trimmed) && /^[A-Za-z0-9+/=_.-]+$/.test(trimmed)) return true;
  if (trimmed.length >= 160 && (trimmed.match(/\s/g) ?? []).length / trimmed.length < 0.02) return true;
  return false;
}

export function extractOpenAiThoughtAndText(message?: {
  content?: string | null;
  reasoning_content?: string | null;
  reasoning?: string | null;
}): { text: string; thoughtText?: string } {
  const thoughtParts: string[] = [];
  const rawReasoning =
    typeof message?.reasoning_content === 'string' && message.reasoning_content.trim()
      ? message.reasoning_content
      : typeof message?.reasoning === 'string' && message.reasoning.trim()
        ? message.reasoning
        : null;
  if (rawReasoning && !isOpaqueReasoningBlob(rawReasoning)) thoughtParts.push(rawReasoning.trim());

  let rawContent = typeof message?.content === 'string' ? message.content : '';
  const thinkRe = /<think>([\s\S]*?)<\/think>/gi;
  let match: RegExpExecArray | null;
  while ((match = thinkRe.exec(rawContent)) !== null) {
    const inner = match[1].trim();
    if (inner && !isOpaqueReasoningBlob(inner)) thoughtParts.push(inner);
  }
  rawContent = rawContent.replace(thinkRe, '').trim();

  return { text: rawContent, thoughtText: thoughtParts.length > 0 ? thoughtParts.join('\n\n').trim() : undefined };
}

export function isTruncatedFinishReason(finishReason?: string | null): boolean {
  if (!finishReason) return false;
  const normalized = finishReason.trim().toUpperCase();
  return normalized === 'LENGTH' || normalized === 'MAX_TOKENS';
}

function mapThinkingLevelToAnthropicBudget(
  thinkingLevel: ThinkingLevelOption | undefined,
  support: ReasoningSupport | undefined,
): number | null {
  if (!thinkingLevel || (support && !support.supported)) return null;
  const norm = normalizeEffortToken(String(thinkingLevel));
  if (!norm || norm === 'auto' || norm === 'off') return null;
  return ANTHROPIC_THINKING_BUDGETS[norm] ?? null;
}

const SAME_PROVIDER_CHAT_FALLBACKS: Partial<Record<LlmProviderId, readonly string[]>> = {
  subq: ['subq-savant-latest', 'subq-savant-1.4'],
  openai: ['gpt-4o', 'gpt-4o-mini'],
  anthropic: ['claude-sonnet-4-5', 'claude-haiku-4-5'],
  openrouter: ['openai/gpt-4o-mini'],
};

export function isKnownNonChatModelId(modelId: string): boolean {
  const trimmed = String(modelId ?? '').trim();
  if (!trimmed) return false;
  return /^(?:subq:)?subq-snap(?:[-_.].*)?$/i.test(trimmed);
}

export function isUnsupportedCompletionsErrorMessage(message: string): boolean {
  if (!message) return false;
  const hasCompletionsRejection =
    /does not support(?: chat)? completions|does not support chat|not a chat model|is not a chat model|unsupported model for chat/i.test(
      message,
    );
  if (hasCompletionsRejection) return true;
  const hasInvalidModelRequest =
    /invalid_request_error/i.test(message) &&
    /(?:model\s+['"`]?[^'"`\s]+['"`]?\s+(?:does not|is not|cannot)|does not support|not supported)/i.test(
      message,
    );
  return hasInvalidModelRequest;
}

export function isUnsupportedCompletionsModelError(status: number, bodyText: string): boolean {
  if (status !== 400 && status !== 404 && status !== 422) return false;
  return isUnsupportedCompletionsErrorMessage(bodyText);
}

export function getSameProviderChatFallbackModels(
  provider: LlmProviderId,
  failedRawModel: string,
): string[] {
  const list = SAME_PROVIDER_CHAT_FALLBACKS[provider] ?? [];
  const failedLower = failedRawModel.trim().toLowerCase();
  return list.filter((m) => m.toLowerCase() !== failedLower);
}

interface ScheduledTransportConfig {
  provider: LlmProviderId;
  endpoint: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  timeoutMs: number;
  resetHeader: string;
  fallbackResetHeader: string;
  errSnippetLimit: number;
  retryBody?: (body: Record<string, unknown>) => Record<string, unknown> | null;
  retryModelFallbacks?: (errText: string) => Array<{ body: Record<string, unknown>; modelId: string }>;
  parsePayload: (
    data: unknown,
    effectiveModelId: string,
  ) => {
    text: string;
    thoughtText?: string;
    finishReason?: string;
    usage?: LlmTokenUsage;
    usedModel: string;
  };
}

async function executeScheduledLlmCall(
  params: OpenAiCompatCallParams,
  cfg: ScheduledTransportConfig,
): Promise<LlmCompletionResult> {
  if (params.signal?.aborted) {
    throw createAbortError('Request aborted before scheduling.');
  }

  const startedAt = Date.now();
  const def = getProviderKeyDefinition(cfg.provider);
  let effectiveModelId = params.model;
  const fetchFn = params.fetchImpl ?? fetch;
  const cb = params.circuitBreaker ?? providerCircuitBreaker;
  const max429Retries = Math.max(0, Math.min(5, params.max429Retries ?? 2));
  const retryBaseDelayMs = Math.max(10, params.retryBaseDelayMs ?? 500);
  const retryMaxDelayMs = Math.max(retryBaseDelayMs, params.retryMaxDelayMs ?? 15_000);

  // Fail fast if provider circuit breaker is OPEN (throws CircuitBreakerOpenError).
  let probeLease = cb.acquire(cfg.provider);
  let probeConsumed = false;

  syncLlmRatePoliciesFromStore();
  let slotAcquired = false;
  try {
    await llmRateScheduler.acquireSlot(cfg.provider, { signal: params.signal, maxWaitMs: 35_000 });
    slotAcquired = true;

    for (let attempt429 = 0; attempt429 <= max429Retries; attempt429 += 1) {
      if (params.signal?.aborted) {
        throw createAbortError('Request aborted.');
      }

      if (attempt429 > 0) {
        // Re-check circuit breaker before each 429 retry attempt and track any HALF_OPEN probe lease.
        probeLease = cb.acquire(cfg.provider);
        probeConsumed = false;
      }

      const outcome = await withTimeoutSignal(cfg.timeoutMs, params.signal, async (signal) => {
        const send = (payload: Record<string, unknown>) => {
          const doFetch = () =>
            fetchFn(cfg.endpoint, {
              method: 'POST',
              headers: cfg.headers,
              body: JSON.stringify(payload),
              signal,
            });
          return params.disableInterceptorRetry ? runWithoutCoarenaInterceptorRetry(doFetch) : doFetch();
        };

        let res = await send(cfg.body);
        llmRateScheduler.recordHeaders(cfg.provider, res.headers);
        let bufferedErrText: string | null = null;

        if (res.status === 400 || res.status === 422) {
          bufferedErrText = await res.text().catch(() => '');
          if (isContextOverflowError(new Error(`HTTP ${res.status}: ${bufferedErrText}`))) {
            throw new Error(`${def.name} HTTP ${res.status}${bufferedErrText ? `: ${bufferedErrText.slice(0, cfg.errSnippetLimit)}` : ''}`);
          }
          const isParamErr =
            /unsupported parameter|reasoning_effort|unknown parameter|extra_forbidden|prompt_cache_key|cache_control/i.test(
              bufferedErrText,
            );
          const isModelUnsupported =
            !isParamErr && isUnsupportedCompletionsModelError(res.status, bufferedErrText);

          if (isModelUnsupported && cfg.retryModelFallbacks) {
            const fallbacks = cfg.retryModelFallbacks(bufferedErrText);
            for (const fb of fallbacks) {
              if (signal.aborted) throw createAbortError('Request aborted.');
              res = await send(fb.body);
              llmRateScheduler.recordHeaders(cfg.provider, res.headers);
              effectiveModelId = fb.modelId;
              bufferedErrText = null;
              if (res.ok) break;
              if (res.status === 400 || res.status === 422) {
                bufferedErrText = await res.text().catch(() => '');
                if (!isUnsupportedCompletionsModelError(res.status, bufferedErrText)) break;
              } else {
                break;
              }
            }
          } else if (cfg.retryBody) {
            const retried = cfg.retryBody(cfg.body);
            if (retried) {
              if (signal.aborted) throw createAbortError('Request aborted.');
              res = await send(retried);
              llmRateScheduler.recordHeaders(cfg.provider, res.headers);
              bufferedErrText = null;
              if ((res.status === 400 || res.status === 422) && cfg.retryModelFallbacks) {
                bufferedErrText = await res.text().catch(() => '');
                if (isUnsupportedCompletionsModelError(res.status, bufferedErrText)) {
                  const fallbacks = cfg.retryModelFallbacks(bufferedErrText);
                  for (const fb of fallbacks) {
                    if (signal.aborted) throw createAbortError('Request aborted.');
                    res = await send(fb.body);
                    llmRateScheduler.recordHeaders(cfg.provider, res.headers);
                    effectiveModelId = fb.modelId;
                    bufferedErrText = null;
                    if (res.ok) break;
                  }
                }
              }
            }
          }
        }

        const elapsed = Date.now() - startedAt;

        if (res.status === 429) {
          const retryMs =
            parseRetryAfterHeaderMs(res.headers) ??
            parseDurationOrResetMs(res.headers.get(cfg.resetHeader)) ??
            (res.headers.get(cfg.fallbackResetHeader)
              ? parseRateLimitResetMs(res.headers.get('retry-after'), res.headers.get(cfg.fallbackResetHeader))
              : null);
          const rawErr = bufferedErrText ?? (await res.text().catch(() => ''));
          const errText = rawErr.slice(0, cfg.errSnippetLimit);
          return {
            kind: 'rate_limited' as const,
            retryMs,
            errMsg: `${def.name} HTTP 429${errText ? `: ${errText}` : ''}`,
          };
        }

        if (!res.ok) {
          const rawErr = bufferedErrText ?? (await res.text().catch(() => ''));
          const errText = rawErr.slice(0, cfg.errSnippetLimit);
          const retryAfterMs = parseRetryAfterHeaderMs(res.headers);
          throw new ProviderHttpError({
            message: `${def.name} HTTP ${res.status}${errText ? `: ${errText}` : ''}`,
            status: res.status,
            provider: cfg.provider,
            retryAfterMs,
          });
        }

        const parsed = cfg.parsePayload(await res.json(), effectiveModelId);
        const text = params.jsonMode
          ? parsed.text.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim()
          : parsed.text;
        if (!text) throw new Error(`${def.name} returned an empty response for ${stripProviderPrefix(effectiveModelId)}.`);

        return {
          kind: 'ok' as const,
          result: {
            text,
            usedModel: parsed.usedModel,
            provider: cfg.provider,
            durationMs: elapsed,
            ...(parsed.thoughtText ? { thoughtText: parsed.thoughtText } : {}),
            ...(parsed.finishReason ? { finishReason: parsed.finishReason } : {}),
            truncated: isTruncatedFinishReason(parsed.finishReason),
            ...(parsed.usage ? { usage: parsed.usage } : {}),
          },
          elapsed,
        };
      });

      if (outcome.kind === 'ok') {
        probeConsumed = true;
        cb.recordSuccess(cfg.provider);
        llmRateScheduler.recordOutcome(cfg.provider, outcome.elapsed, undefined);
        providerTelemetry.record(cfg.provider, { durationMs: outcome.elapsed, ok: true });
        return outcome.result;
      }

      // HTTP 429 path: update circuit breaker and perform exponential backoff with jitter
      probeConsumed = true;
      providerTelemetry.record(cfg.provider, {
        durationMs: Date.now() - startedAt,
        ok: false,
        failureKind: 'rate_limit',
        error: outcome.errMsg,
      });
      const snap = cb.record429(cfg.provider, {
        retryAfterMs: outcome.retryMs,
        error: outcome.errMsg,
      });

      if (snap.state === 'OPEN') {
        const openRetryMs = snap.openedUntilMs ? Math.max(1_000, snap.openedUntilMs - Date.now()) : 15_000;
        if (cb === providerCircuitBreaker) {
          llmRateScheduler.markRateLimited(cfg.provider, openRetryMs);
        }
        throw new CircuitBreakerOpenError(cfg.provider, openRetryMs, 'OPEN', 'rate_limit');
      }

      if (attempt429 < max429Retries) {
        const backoffMs = computeExponentialBackoffWithJitterMs({
          attempt: attempt429,
          baseDelayMs: retryBaseDelayMs,
          maxDelayMs: retryMaxDelayMs,
          retryAfterMs: outcome.retryMs,
          random: params.randomFn,
        });
        await sleepWithImmediateAbort(backoffMs, params.signal);
        continue;
      }

      if (cb === providerCircuitBreaker) {
        llmRateScheduler.markRateLimited(cfg.provider, outcome.retryMs ?? 20_000);
      }
      throw new ProviderHttpError({
        message: outcome.errMsg,
        status: 429,
        provider: cfg.provider,
        retryAfterMs: outcome.retryMs,
      });
    }

    throw new ProviderHttpError({
      message: `${def.name} HTTP 429: Rate limit retries exhausted.`,
      status: 429,
      provider: cfg.provider,
    });
  } catch (err) {
    if (!probeConsumed) {
      const failureKind = classifyCircuitFailure(err);
      if (failureKind) {
        probeConsumed = true;
        cb.recordFailure(cfg.provider, failureKind, {
          error: err instanceof Error ? err.message : String(err),
        });
      } else {
        cb.releaseAbortedProbe(cfg.provider, probeLease.isHalfOpenProbe);
      }
    }
    if (!(err instanceof Error && err.name === 'AbortError')) {
      const elapsed = Date.now() - startedAt;
      const errMsg = err instanceof Error ? err.message : String(err);
      llmRateScheduler.recordOutcome(cfg.provider, elapsed, errMsg);
      providerTelemetry.record(cfg.provider, {
        durationMs: elapsed,
        ok: false,
        failureKind: classifyCircuitFailure(err),
        error: errMsg,
      });
    }
    throw err;
  } finally {
    if (slotAcquired) {
      llmRateScheduler.release(cfg.provider);
    }
  }
}

export function normalizeProviderMessages(
  params: Pick<OpenAiCompatCallParams, 'contents' | 'messages'>,
  options?: { coalesceAdjacent?: boolean },
): LlmChatMessage[] {
  const rawList = params.messages;
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return [{ role: 'user', content: params.contents }];
  }
  const cleaned: LlmChatMessage[] = [];
  for (const item of rawList) {
    const text = typeof item?.content === 'string' ? item.content.trim() : '';
    if (!text) continue;
    const role: 'user' | 'assistant' = item.role === 'assistant' ? 'assistant' : 'user';
    if (options?.coalesceAdjacent && cleaned.length > 0 && cleaned[cleaned.length - 1].role === role) {
      cleaned[cleaned.length - 1] = {
        role,
        content: `${cleaned[cleaned.length - 1].content}\n\n${text}`,
      };
    } else {
      cleaned.push({ role, content: text });
    }
  }
  if (cleaned.length === 0) {
    return [{ role: 'user', content: params.contents }];
  }
  if (options?.coalesceAdjacent && cleaned[0].role !== 'user') {
    cleaned.unshift({ role: 'user', content: '(Conversation context continued below.)' });
  }
  return cleaned;
}

export async function callAnthropicCompletion(
  params: OpenAiCompatCallParams,
): Promise<LlmCompletionResult> {
  const provider: LlmProviderId = 'anthropic';
  const key = getResolvedApiKey(provider);
  const def = getProviderKeyDefinition(provider);
  if (!key) throw new Error(`${def.envVar} is not configured. Add it in Settings > Providers.`);

  const rawModel = stripProviderPrefix(params.model);
  const support = params.reasoningSupport ?? resolveReasoningSupport({ providerId: provider, modelId: params.model });
  const rawThinkingBudget = mapThinkingLevelToAnthropicBudget(params.thinkingLevel, support);
  const modelCeiling = Math.max(
    1024,
    Math.floor(params.modelOutputLimit ?? resolveModelWindowAndPricing(params.model).outputTokenLimit),
  );
  const requestedMaxTokens = Math.min(modelCeiling, Math.max(1, params.maxOutputTokens ?? 8192));
  const rawEffectiveMax = rawThinkingBudget
    ? Math.max(requestedMaxTokens, rawThinkingBudget + 4096)
    : requestedMaxTokens;
  const effectiveMaxTokens = Math.min(modelCeiling, rawEffectiveMax);
  // Ensure thinking.budget_tokens stays strictly below max_tokens so Anthropic never rejects with HTTP 400.
  const thinkingBudget =
    rawThinkingBudget && effectiveMaxTokens > 2048
      ? Math.min(rawThinkingBudget, effectiveMaxTokens - 1024)
      : null;
  const piiOutcome = applyPreEgressPiiGuard({
    provider,
    model: params.model,
    councilId: params.councilId,
    endpointBaseUrl: getAnthropicBaseUrl(),
    systemInstruction: params.systemInstruction,
    contents: params.contents,
    messages: params.messages,
    cachedPrefixContent: params.cachedPrefix?.content ?? null,
  });
  const effectiveParams: OpenAiCompatCallParams =
    piiOutcome.summary.action === 'redact'
      ? {
          ...params,
          systemInstruction: piiOutcome.systemInstruction,
          contents: piiOutcome.contents,
          messages: piiOutcome.messages,
          ...(params.cachedPrefix
            ? { cachedPrefix: { ...params.cachedPrefix, content: piiOutcome.cachedPrefixContent ?? '' } }
            : {}),
        }
      : params;

  const systemText = effectiveParams.jsonMode
    ? `${effectiveParams.systemInstruction}\n\nRespond with valid raw JSON only (no markdown code fences).`.trim()
    : effectiveParams.systemInstruction;

  const cachedPrefixContent = effectiveParams.cachedPrefix?.content?.trim() || '';
  const systemField: unknown = cachedPrefixContent
    ? [
        {
          type: 'text',
          text: cachedPrefixContent,
          cache_control: { type: 'ephemeral' },
        },
        ...(systemText ? [{ type: 'text', text: systemText }] : []),
      ]
    : systemText || undefined;

  const normalizedMessages = normalizeProviderMessages(effectiveParams, { coalesceAdjacent: true });
  const body: Record<string, unknown> = {
    model: rawModel,
    max_tokens: effectiveMaxTokens,
    ...(systemField ? { system: systemField } : {}),
    messages: normalizedMessages,
    ...(thinkingBudget
      ? { thinking: { type: 'enabled', budget_tokens: thinkingBudget } }
      : { temperature: params.jsonMode ? 0.2 : 0.35 }),
  };

  return executeScheduledLlmCall(params, {
    provider,
    endpoint: `${getAnthropicBaseUrl()}/v1/messages`,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': key,
      'anthropic-version': ANTHROPIC_API_VERSION,
      ...(cachedPrefixContent ? { 'anthropic-beta': 'prompt-caching-2024-07-31' } : {}),
    },
    body,
    timeoutMs: 120_000,
    resetHeader: 'anthropic-ratelimit-requests-reset',
    fallbackResetHeader: 'anthropic-ratelimit-requests-reset',
    errSnippetLimit: 280,
    retryBody: (orig) => {
      let changed = false;
      const stripped: Record<string, unknown> = { ...orig };
      if ('thinking' in stripped) {
        delete stripped.thinking;
        stripped.max_tokens = requestedMaxTokens;
        stripped.temperature = params.jsonMode ? 0.2 : 0.35;
        changed = true;
      }
      if (Array.isArray(stripped.system)) {
        stripped.system = [cachedPrefixContent, systemText].filter(Boolean).join('\n\n');
        changed = true;
      }
      return changed ? stripped : null;
    },
    parsePayload: (raw) => {
      const data = raw as {
        model?: string;
        stop_reason?: string | null;
        content?: Array<{ type?: string; text?: string; thinking?: string }>;
        usage?: Record<string, unknown>;
      };
      const thoughtParts: string[] = [];
      const textParts: string[] = [];
      for (const block of Array.isArray(data.content) ? data.content : []) {
        if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
          thoughtParts.push(block.thinking.trim());
        } else if (block.type === 'text' && typeof block.text === 'string') {
          textParts.push(block.text);
        }
      }
      const usedModel =
        typeof data.model === 'string' && data.model.trim()
          ? data.model.startsWith('anthropic:') ? data.model : `anthropic:${data.model.trim()}`
          : params.model.startsWith('anthropic:') ? params.model : `anthropic:${rawModel}`;
      return {
        text: textParts.join('\n').trim(),
        thoughtText: thoughtParts.length > 0 ? thoughtParts.join('\n\n') : undefined,
        finishReason: typeof data.stop_reason === 'string' && data.stop_reason.trim() ? data.stop_reason.trim() : undefined,
        usage: extractAnthropicUsage(data.usage),
        usedModel,
      };
    },
  });
}

function buildOpenAiCompatRequestBody(
  provider: LlmProviderId,
  targetModelId: string,
  params: OpenAiCompatCallParams,
  explicitSupport?: ReasoningSupport,
): Record<string, unknown> {
  const rawModel = stripProviderPrefix(targetModelId);
  const support = explicitSupport ?? resolveReasoningSupport({ providerId: provider, modelId: targetModelId });
  const { bodyPatch, omitTemperature } = buildOpenAiReasoningPayload({
    provider,
    modelId: targetModelId,
    support,
    selectedLevel: params.thinkingLevel,
  });
  const isOpenAiReasoningSeries = provider === 'openai' && /^(o[134](?:-|$)|gpt-5)/i.test(rawModel);
  const cachedPrefixContent = params.cachedPrefix?.content?.trim() || '';
  const systemContent = cachedPrefixContent
    ? `${cachedPrefixContent}\n\n${params.systemInstruction}`.trim()
    : params.systemInstruction;
  const modelCeiling = Math.max(
    1024,
    Math.floor(params.modelOutputLimit ?? resolveModelWindowAndPricing(targetModelId).outputTokenLimit),
  );
  const clampedMaxOutput = Math.min(modelCeiling, Math.max(1, params.maxOutputTokens ?? 8192));
  const normalizedMessages = normalizeProviderMessages(params, { coalesceAdjacent: false });

  return {
    model: rawModel,
    messages: [
      ...(systemContent ? [{ role: 'system', content: systemContent }] : []),
      ...normalizedMessages,
    ],
    ...(isOpenAiReasoningSeries
      ? { max_completion_tokens: clampedMaxOutput }
      : { max_tokens: clampedMaxOutput }),
    ...(!omitTemperature && !isOpenAiReasoningSeries ? { temperature: params.jsonMode ? 0.2 : 0.35 } : {}),
    ...(params.jsonMode ? { response_format: { type: 'json_object' } } : {}),
    ...(provider === 'openai' && params.cachedPrefix?.key ? { prompt_cache_key: params.cachedPrefix.key } : {}),
    ...bodyPatch,
  };
}

export async function callOpenAiCompatCompletion(
  params: OpenAiCompatCallParams,
): Promise<LlmCompletionResult> {
  const provider = getProviderFromModelId(params.model);
  if (provider === 'gemini') {
    throw new Error(`callOpenAiCompatCompletion called with non-OpenAI model: ${params.model}`);
  }
  if (provider === 'anthropic') return callAnthropicCompletion(params);

  const key = getResolvedApiKey(provider);
  const def = getProviderKeyDefinition(provider);
  if (def.requiresKey && !key) {
    throw new Error(`${def.envVar} is not configured. Add it in Settings > Providers.`);
  }

  const piiOutcome = applyPreEgressPiiGuard({
    provider,
    model: params.model,
    councilId: params.councilId,
    endpointBaseUrl: getOpenAiProviderBaseUrl(provider),
    systemInstruction: params.systemInstruction,
    contents: params.contents,
    messages: params.messages,
    cachedPrefixContent: params.cachedPrefix?.content ?? null,
  });
  const effectiveParams: OpenAiCompatCallParams =
    piiOutcome.summary.action === 'redact'
      ? {
          ...params,
          systemInstruction: piiOutcome.systemInstruction,
          contents: piiOutcome.contents,
          messages: piiOutcome.messages,
          ...(params.cachedPrefix
            ? { cachedPrefix: { ...params.cachedPrefix, content: piiOutcome.cachedPrefixContent ?? '' } }
            : {}),
        }
      : params;

  const rawModel = stripProviderPrefix(effectiveParams.model);
  const body = buildOpenAiCompatRequestBody(provider, effectiveParams.model, effectiveParams, effectiveParams.reasoningSupport);

  return executeScheduledLlmCall(effectiveParams, {
    provider,
    endpoint: `${getOpenAiProviderBaseUrl(provider)}/chat/completions`,
    headers: buildOpenAiCompatHeaders(provider, key, { 'Content-Type': 'application/json' }),
    body,
    timeoutMs: def.isLocal ? 180_000 : 120_000,
    resetHeader: 'x-ratelimit-reset-requests',
    fallbackResetHeader: 'x-ratelimit-reset',
    errSnippetLimit: 260,
    retryBody: (orig) => {
      const stripped = stripUnsupportedReasoningParams(orig);
      if ('prompt_cache_key' in stripped) delete stripped.prompt_cache_key;
      if (def.isLocal && 'response_format' in stripped) delete stripped.response_format;
      return Object.keys(stripped).length !== Object.keys(orig).length ? stripped : null;
    },
    retryModelFallbacks: () => {
      const allowedSet =
        params.allowedModelIds && params.allowedModelIds.length > 0
          ? new Set(params.allowedModelIds)
          : null;
      return getSameProviderChatFallbackModels(provider, rawModel)
        .map((fallbackRaw) => `${provider}:${fallbackRaw}`)
        .filter((fallbackModelId) => !allowedSet || allowedSet.has(fallbackModelId))
        .map((fallbackModelId) => ({
          modelId: fallbackModelId,
          body: buildOpenAiCompatRequestBody(provider, fallbackModelId, effectiveParams),
        }));
    },
    parsePayload: (raw, effectiveModelId) => {
      const data = raw as {
        model?: string;
        usage?: Record<string, unknown>;
        choices?: Array<{
          finish_reason?: string | null;
          message?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null };
        }>;
      };
      const firstChoice = data.choices?.[0];
      const extracted = extractOpenAiThoughtAndText(firstChoice?.message);
      const usedModel =
        typeof data.model === 'string' && data.model.trim()
          ? data.model.startsWith(`${provider}:`) ? data.model : `${provider}:${data.model.trim()}`
          : effectiveModelId;
      return {
        text: extracted.text,
        thoughtText: extracted.thoughtText,
        finishReason:
          typeof firstChoice?.finish_reason === 'string' && firstChoice.finish_reason.trim()
            ? firstChoice.finish_reason.trim()
            : undefined,
        usage: extractOpenAiUsage(data.usage),
        usedModel,
      };
    },
  });
}

export interface LlmStreamDeltaEvent {
  delta: string;
  offset: number;
  thoughtDelta?: string;
}

export interface StreamLlmCallParams extends OpenAiCompatCallParams {
  onDelta?: (event: LlmStreamDeltaEvent) => void | Promise<void>;
}

export async function* parseSseStreamEvents(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
  options?: {
    idleTimeoutMs?: number | null;
    provider?: string;
    model?: string;
    getPartialText?: () => string;
    onStall?: (err: StreamStallError) => void;
  },
): AsyncGenerator<{ event?: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let currentEvent: string | undefined;
  let dataLines: string[] = [];
  const idleTimeoutMs =
    typeof options?.idleTimeoutMs === 'number' && options.idleTimeoutMs > 0
      ? Math.max(10, Math.round(options.idleTimeoutMs))
      : null;

  const flushEvent = (): { event?: string; data: string } | null => {
    const len = dataLines.length;
    if (len === 0) {
      currentEvent = undefined;
      return null;
    }
    const data = len === 1 ? dataLines[0] : dataLines.join('\n');
    const payload = currentEvent ? { event: currentEvent, data } : { data };
    currentEvent = undefined;
    dataLines = [];
    return payload;
  };

  try {
    while (true) {
      if (signal?.aborted) {
        throw createAbortError('Stream aborted.');
      }
      const readPromise = reader.read();
      const { value, done } = idleTimeoutMs
        ? await nextWithIdleTimeout(readPromise, {
            idleTimeoutMs,
            provider: options?.provider,
            model: options?.model,
            partialText: options?.getPartialText?.(),
            onStall: options?.onStall,
          })
        : await readPromise;
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let pos = 0;
      let newlineIdx = buffer.indexOf('\n', pos);
      while (newlineIdx !== -1) {
        const lineEnd =
          newlineIdx > pos && buffer.charCodeAt(newlineIdx - 1) === 13
            ? newlineIdx - 1
            : newlineIdx;
        const lineStart = pos;
        pos = newlineIdx + 1;

        if (lineEnd === lineStart) {
          const ev = flushEvent();
          if (ev) yield ev;
        } else {
          const firstChar = buffer.charCodeAt(lineStart);
          if (firstChar === 58) {
            // SSE comment / heartbeat (':') — ignore
          } else if (firstChar === 100 && buffer.startsWith('data:', lineStart)) {
            const valStart = lineStart + 5;
            const dataStart =
              valStart < lineEnd && buffer.charCodeAt(valStart) === 32 ? valStart + 1 : valStart;
            dataLines.push(buffer.slice(dataStart, lineEnd));
          } else if (firstChar === 101 && buffer.startsWith('event:', lineStart)) {
            currentEvent = buffer.slice(lineStart + 6, lineEnd).trim() || undefined;
          }
        }
        newlineIdx = buffer.indexOf('\n', pos);
      }
      if (pos > 0) {
        buffer = pos < buffer.length ? buffer.slice(pos) : '';
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      const trailing = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
      if (trailing.startsWith('data:')) {
        const dataVal = trailing.slice(5);
        dataLines.push(dataVal.startsWith(' ') ? dataVal.slice(1) : dataVal);
      }
    }
    const last = flushEvent();
    if (last) yield last;
  } finally {
    try {
      await reader.cancel();
    } catch {}
    try {
      reader.releaseLock();
    } catch {}
  }
}

export async function callUniversalNonGeminiCompletion(
  params: OpenAiCompatCallParams,
): Promise<LlmCompletionResult> {
  return getProviderFromModelId(params.model) === 'anthropic'
    ? callAnthropicCompletion(params)
    : callOpenAiCompatCompletion(params);
}

interface ThinkStreamFilter {
  push: (chunk: string) => { text: string; thought: string };
  flush: () => { text: string; thought: string };
}

function createThinkTagStreamFilter(): ThinkStreamFilter {
  let pending = '';
  let insideThink = false;

  const drain = (isFinal: boolean): { text: string; thought: string } => {
    let text = '';
    let thought = '';
    while (pending.length > 0) {
      if (!insideThink) {
        const openIdx = pending.indexOf('<think>');
        if (openIdx !== -1) {
          text += pending.slice(0, openIdx);
          pending = pending.slice(openIdx + '<think>'.length);
          insideThink = true;
          continue;
        }
        if (!isFinal) {
          const ltIdx = pending.lastIndexOf('<');
          if (ltIdx !== -1 && '<think>'.startsWith(pending.slice(ltIdx))) {
            text += pending.slice(0, ltIdx);
            pending = pending.slice(ltIdx);
            break;
          }
        }
        text += pending;
        pending = '';
      } else {
        const closeIdx = pending.indexOf('</think>');
        if (closeIdx !== -1) {
          thought += pending.slice(0, closeIdx);
          pending = pending.slice(closeIdx + '</think>'.length);
          insideThink = false;
          continue;
        }
        if (!isFinal) {
          const ltIdx = pending.lastIndexOf('<');
          if (ltIdx !== -1 && '</think>'.startsWith(pending.slice(ltIdx))) {
            thought += pending.slice(0, ltIdx);
            pending = pending.slice(ltIdx);
            break;
          }
        }
        thought += pending;
        pending = '';
      }
    }
    return { text, thought };
  };

  return {
    push: (chunk: string) => {
      pending += chunk;
      return drain(false);
    },
    flush: () => drain(true),
  };
}

function shouldFallbackFromStreamRejection(status: number, bodyText: string): boolean {
  if (status !== 400 && status !== 404 && status !== 422 && status !== 501) return false;
  return /stream|stream_options|include_usage|unsupported.*sse|event-stream/i.test(bodyText);
}

async function emitTextDeltaSafely(
  onDelta: StreamLlmCallParams['onDelta'],
  delta: string,
  offset: number,
  thoughtDelta?: string,
): Promise<void> {
  if (!onDelta || (!delta && !thoughtDelta)) return;
  await onDelta({ delta, offset, ...(thoughtDelta ? { thoughtDelta } : {}) });
}

async function streamAnthropicCompletion(
  params: StreamLlmCallParams,
): Promise<LlmCompletionResult> {
  const provider: LlmProviderId = 'anthropic';
  const key = getResolvedApiKey(provider);
  const def = getProviderKeyDefinition(provider);
  if (!key) throw new Error(`${def.envVar} is not configured. Add it in Settings > Providers.`);
  if (params.signal?.aborted) throw createAbortError('Request aborted before dispatch.');

  const startedAt = Date.now();
  const rawModel = stripProviderPrefix(params.model);
  const support = params.reasoningSupport ?? resolveReasoningSupport({ providerId: provider, modelId: params.model });
  const rawThinkingBudget = mapThinkingLevelToAnthropicBudget(params.thinkingLevel, support);
  const modelCeiling = Math.max(
    1024,
    Math.floor(params.modelOutputLimit ?? resolveModelWindowAndPricing(params.model).outputTokenLimit),
  );
  const requestedMaxTokens = Math.min(modelCeiling, Math.max(1, params.maxOutputTokens ?? 8192));
  const rawEffectiveMax = rawThinkingBudget
    ? Math.max(requestedMaxTokens, rawThinkingBudget + 4096)
    : requestedMaxTokens;
  const effectiveMaxTokens = Math.min(modelCeiling, rawEffectiveMax);
  const thinkingBudget =
    rawThinkingBudget && effectiveMaxTokens > 2048
      ? Math.min(rawThinkingBudget, effectiveMaxTokens - 1024)
      : null;
  const piiOutcome = applyPreEgressPiiGuard({
    provider,
    model: params.model,
    councilId: params.councilId,
    endpointBaseUrl: getAnthropicBaseUrl(),
    systemInstruction: params.systemInstruction,
    contents: params.contents,
    messages: params.messages,
    cachedPrefixContent: params.cachedPrefix?.content ?? null,
  });
  const effectiveParams: StreamLlmCallParams =
    piiOutcome.summary.action === 'redact'
      ? {
          ...params,
          systemInstruction: piiOutcome.systemInstruction,
          contents: piiOutcome.contents,
          messages: piiOutcome.messages,
          ...(params.cachedPrefix
            ? { cachedPrefix: { ...params.cachedPrefix, content: piiOutcome.cachedPrefixContent ?? '' } }
            : {}),
        }
      : params;

  const systemText = effectiveParams.jsonMode
    ? `${effectiveParams.systemInstruction}\n\nRespond with valid raw JSON only (no markdown code fences).`.trim()
    : effectiveParams.systemInstruction;
  const cachedPrefixContent = effectiveParams.cachedPrefix?.content?.trim() || '';
  const systemField: unknown = cachedPrefixContent
    ? [
        { type: 'text', text: cachedPrefixContent, cache_control: { type: 'ephemeral' } },
        ...(systemText ? [{ type: 'text', text: systemText }] : []),
      ]
    : systemText || undefined;

  const body: Record<string, unknown> = {
    model: rawModel,
    max_tokens: effectiveMaxTokens,
    stream: true,
    ...(systemField ? { system: systemField } : {}),
    messages: normalizeProviderMessages(effectiveParams, { coalesceAdjacent: true }),
    ...(thinkingBudget
      ? { thinking: { type: 'enabled', budget_tokens: thinkingBudget } }
      : { temperature: effectiveParams.jsonMode ? 0.2 : 0.35 }),
  };

  const cb = params.circuitBreaker ?? providerCircuitBreaker;
  const probeLease = cb.acquire(provider);
  let probeConsumed = false;
  syncLlmRatePoliciesFromStore();
  let slotAcquired = false;
  const fetchFn = params.fetchImpl ?? fetch;
  let accumulatedText = '';
  let accumulatedThought = '';
  let usedModel = params.model.startsWith('anthropic:') ? params.model : `anthropic:${rawModel}`;
  let finishReason: string | undefined;
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedTokens = 0;

  const configuredAnthropicTimeout =
    params.timeoutMs ?? getReliabilitySettings().providerTimeoutMs?.anthropic ?? 120_000;
  const stallTimeoutMs = resolveEffectiveStreamStallTimeoutMs(params.streamStallTimeoutMs);

  try {
    await llmRateScheduler.acquireSlot(provider, { signal: params.signal, maxWaitMs: 35_000 });
    slotAcquired = true;

    const doSend = (payload: Record<string, unknown>, signal: AbortSignal) => {
      const req = () =>
        fetchFn(`${getAnthropicBaseUrl()}/v1/messages`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream, application/json',
            'x-api-key': key,
            'anthropic-version': ANTHROPIC_API_VERSION,
            ...(cachedPrefixContent ? { 'anthropic-beta': 'prompt-caching-2024-07-31' } : {}),
          },
          body: JSON.stringify(payload),
          signal,
        });
      return params.disableInterceptorRetry ? runWithoutCoarenaInterceptorRetry(req) : req();
    };

    return await withTimeoutSignal(configuredAnthropicTimeout, params.signal, async (signal) => {
      const stallCtrl = new AbortController();
      const onOuterAbort = () => stallCtrl.abort(signal.reason ?? createAbortError('Request aborted.'));
      signal.addEventListener('abort', onOuterAbort, { once: true });
      try {
      const res = await doSend(body, stallCtrl.signal);
      llmRateScheduler.recordHeaders(provider, res.headers);

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        if (isContextOverflowError(new Error(`HTTP ${res.status}: ${errText}`))) {
          throw new Error(`${def.name} HTTP ${res.status}: ${errText.slice(0, 280)}`);
        }
        if (shouldFallbackFromStreamRejection(res.status, errText)) {
          probeConsumed = true;
          cb.releaseAbortedProbe(provider, probeLease.isHalfOpenProbe);
          if (slotAcquired) {
            llmRateScheduler.release(provider);
            slotAcquired = false;
          }
          const fallback = await callAnthropicCompletion(params);
          await emitTextDeltaSafely(params.onDelta, fallback.text, 0, fallback.thoughtText);
          return fallback;
        }
        const retryAfterMs = parseRetryAfterHeaderMs(res.headers);
        if (res.status === 429) {
          probeConsumed = true;
          cb.record429(provider, { retryAfterMs, error: errText.slice(0, 280) });
        }
        throw new ProviderHttpError({
          message: `${def.name} HTTP ${res.status}${errText ? `: ${errText.slice(0, 280)}` : ''}`,
          status: res.status,
          provider,
          retryAfterMs,
        });
      }

      const ct = (res.headers.get('content-type') ?? '').toLowerCase();
      if (!res.body || ct.includes('application/json') || (ct && !ct.includes('text/event-stream'))) {
        const data = (await res.json()) as {
          model?: string;
          stop_reason?: string | null;
          content?: Array<{ type?: string; text?: string; thinking?: string }>;
          usage?: Record<string, unknown>;
        };
        const thoughtParts: string[] = [];
        const textParts: string[] = [];
        for (const block of Array.isArray(data.content) ? data.content : []) {
          if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
            thoughtParts.push(block.thinking.trim());
          } else if (block.type === 'text' && typeof block.text === 'string') {
            textParts.push(block.text);
          }
        }
        const text = textParts.join('\n').trim();
        const cleanedText = params.jsonMode
          ? text.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim()
          : text;
        if (!cleanedText) throw new Error(`${def.name} returned an empty response for ${rawModel}.`);
        usedModel =
          typeof data.model === 'string' && data.model.trim()
            ? data.model.startsWith('anthropic:') ? data.model : `anthropic:${data.model.trim()}`
            : usedModel;
        const thoughtText = thoughtParts.length > 0 ? thoughtParts.join('\n\n') : undefined;
        await emitTextDeltaSafely(params.onDelta, cleanedText, 0, thoughtText);
        probeConsumed = true;
        cb.recordSuccess(provider);
        const durationMs = Date.now() - startedAt;
        llmRateScheduler.recordOutcome(provider, durationMs, undefined);
        providerTelemetry.record(provider, { durationMs, ok: true });
        return {
          text: cleanedText,
          usedModel,
          provider,
          durationMs,
          ...(thoughtText ? { thoughtText } : {}),
          ...(typeof data.stop_reason === 'string' && data.stop_reason.trim()
            ? { finishReason: data.stop_reason.trim() }
            : {}),
          truncated: isTruncatedFinishReason(data.stop_reason),
          usage: extractAnthropicUsage(data.usage),
        };
      }

      for await (const ev of parseSseStreamEvents(res.body, stallCtrl.signal, {
        idleTimeoutMs: stallTimeoutMs,
        provider,
        model: usedModel,
        getPartialText: () => accumulatedText,
        onStall: (stallErr) => stallCtrl.abort(stallErr),
      })) {
        if (ev.data === '[DONE]') break;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(ev.data) as Record<string, unknown>;
        } catch {
          continue;
        }
        const eventType = String(parsed.type ?? ev.event ?? '');
        if (eventType === 'error') {
          const errObj = parsed.error as { message?: string } | undefined;
          throw new Error(`${def.name} stream error: ${errObj?.message || 'Unknown stream error'}`);
        }
        if (eventType === 'message_start') {
          const msg = parsed.message as { model?: string; usage?: Record<string, unknown> } | undefined;
          if (typeof msg?.model === 'string' && msg.model.trim()) {
            usedModel = msg.model.startsWith('anthropic:') ? msg.model : `anthropic:${msg.model.trim()}`;
          }
          if (msg?.usage) {
            const u = msg.usage;
            cachedTokens += toSafeInt(u.cache_read_input_tokens);
            inputTokens += toSafeInt(u.input_tokens) + toSafeInt(u.cache_read_input_tokens) + toSafeInt(u.cache_creation_input_tokens);
          }
        } else if (eventType === 'content_block_delta') {
          const delta = parsed.delta as { type?: string; text?: string; thinking?: string } | undefined;
          if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
            const offset = accumulatedText.length;
            accumulatedText += delta.text;
            await emitTextDeltaSafely(params.onDelta, delta.text, offset);
          } else if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking.length > 0) {
            if (!isOpaqueReasoningBlob(delta.thinking)) {
              accumulatedThought += delta.thinking;
              await emitTextDeltaSafely(params.onDelta, '', accumulatedText.length, delta.thinking);
            }
          }
        } else if (eventType === 'message_delta') {
          const delta = parsed.delta as { stop_reason?: string | null } | undefined;
          if (typeof delta?.stop_reason === 'string' && delta.stop_reason.trim()) {
            finishReason = delta.stop_reason.trim();
          }
          const u = parsed.usage as Record<string, unknown> | undefined;
          if (u) {
            outputTokens = Math.max(outputTokens, toSafeInt(u.output_tokens));
          }
        }
      }

      const finalText = params.jsonMode
        ? accumulatedText.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim()
        : accumulatedText;
      if (!finalText) {
        throw new Error(`${def.name} returned an empty streamed response for ${rawModel}.`);
      }
      probeConsumed = true;
      cb.recordSuccess(provider);
      const durationMs = Date.now() - startedAt;
      llmRateScheduler.recordOutcome(provider, durationMs, undefined);
      providerTelemetry.record(provider, { durationMs, ok: true });
      const usage: LlmTokenUsage | undefined =
        inputTokens > 0 || outputTokens > 0
          ? { promptTokens: inputTokens, completionTokens: outputTokens, cachedTokens, totalTokens: inputTokens + outputTokens }
          : undefined;
      return {
        text: finalText,
        usedModel,
        provider,
        durationMs,
        ...(accumulatedThought.trim() ? { thoughtText: accumulatedThought.trim() } : {}),
        ...(finishReason ? { finishReason } : {}),
        truncated: isTruncatedFinishReason(finishReason),
        ...(usage ? { usage } : {}),
      };
      } finally {
        signal.removeEventListener('abort', onOuterAbort);
      }
    });
  } catch (err) {
    if (!probeConsumed) {
      const failureKind = classifyCircuitFailure(err);
      if (failureKind) {
        probeConsumed = true;
        cb.recordFailure(provider, failureKind, {
          error: err instanceof Error ? err.message : String(err),
        });
      } else {
        cb.releaseAbortedProbe(provider, probeLease.isHalfOpenProbe);
      }
    }
    if (!(err instanceof Error && err.name === 'AbortError')) {
      const elapsed = Date.now() - startedAt;
      const errMsg = err instanceof Error ? err.message : String(err);
      llmRateScheduler.recordOutcome(provider, elapsed, errMsg);
      providerTelemetry.record(provider, {
        durationMs: elapsed,
        ok: false,
        failureKind: classifyCircuitFailure(err),
        error: errMsg,
      });
    }
    if (accumulatedText.length > 0 && !(err instanceof PartialStreamError)) {
      throw new PartialStreamError({
        message: err instanceof Error ? err.message : String(err),
        partialText: accumulatedText,
        usedModel,
        originalError: err,
        code: err instanceof StreamStallError ? err.code : undefined,
      });
    }
    throw err;
  } finally {
    if (slotAcquired) {
      llmRateScheduler.release(provider);
    }
  }
}

async function streamOpenAiCompatCompletion(
  params: StreamLlmCallParams,
): Promise<LlmCompletionResult> {
  const provider = getProviderFromModelId(params.model);
  if (provider === 'gemini') {
    throw new Error(`streamOpenAiCompatCompletion called with Gemini model: ${params.model}`);
  }
  if (provider === 'anthropic') {
    return streamAnthropicCompletion(params);
  }

  const key = getResolvedApiKey(provider);
  const def = getProviderKeyDefinition(provider);
  if (def.requiresKey && !key) {
    throw new Error(`${def.envVar} is not configured. Add it in Settings > Providers.`);
  }
  if (params.signal?.aborted) throw createAbortError('Request aborted before dispatch.');

  const piiOutcome = applyPreEgressPiiGuard({
    provider,
    model: params.model,
    councilId: params.councilId,
    endpointBaseUrl: getOpenAiProviderBaseUrl(provider),
    systemInstruction: params.systemInstruction,
    contents: params.contents,
    messages: params.messages,
    cachedPrefixContent: params.cachedPrefix?.content ?? null,
  });
  const effectiveParams: StreamLlmCallParams =
    piiOutcome.summary.action === 'redact'
      ? {
          ...params,
          systemInstruction: piiOutcome.systemInstruction,
          contents: piiOutcome.contents,
          messages: piiOutcome.messages,
          ...(params.cachedPrefix
            ? { cachedPrefix: { ...params.cachedPrefix, content: piiOutcome.cachedPrefixContent ?? '' } }
            : {}),
        }
      : params;

  const startedAt = Date.now();
  const rawModel = stripProviderPrefix(effectiveParams.model);
  const baseBody = buildOpenAiCompatRequestBody(provider, effectiveParams.model, effectiveParams, effectiveParams.reasoningSupport);
  const streamBody: Record<string, unknown> = {
    ...baseBody,
    stream: true,
    stream_options: { include_usage: true },
  };

  const cb = params.circuitBreaker ?? providerCircuitBreaker;
  const probeLease = cb.acquire(provider);
  let probeConsumed = false;
  syncLlmRatePoliciesFromStore();
  let slotAcquired = false;
  const fetchFn = params.fetchImpl ?? fetch;
  let accumulatedText = '';
  let accumulatedThought = '';
  let usedModel = params.model;
  let finishReason: string | undefined;
  let usage: LlmTokenUsage | undefined;
  const thinkFilter = createThinkTagStreamFilter();

  const configuredOpenAiTimeout =
    params.timeoutMs ?? getReliabilitySettings().providerTimeoutMs?.[provider] ?? (def.isLocal ? 180_000 : 120_000);
  const stallTimeoutMs = resolveEffectiveStreamStallTimeoutMs(params.streamStallTimeoutMs);

  try {
    await llmRateScheduler.acquireSlot(provider, { signal: params.signal, maxWaitMs: 35_000 });
    slotAcquired = true;

    const doSend = (payload: Record<string, unknown>, signal: AbortSignal) => {
      const req = () =>
        fetchFn(`${getOpenAiProviderBaseUrl(provider)}/chat/completions`, {
          method: 'POST',
          headers: buildOpenAiCompatHeaders(provider, key, {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream, application/json',
          }),
          body: JSON.stringify(payload),
          signal,
        });
      return params.disableInterceptorRetry ? runWithoutCoarenaInterceptorRetry(req) : req();
    };

    return await withTimeoutSignal(configuredOpenAiTimeout, params.signal, async (signal) => {
      const stallCtrl = new AbortController();
      const onOuterAbort = () => stallCtrl.abort(signal.reason ?? createAbortError('Request aborted.'));
      signal.addEventListener('abort', onOuterAbort, { once: true });
      try {
      let res = await doSend(streamBody, stallCtrl.signal);
      llmRateScheduler.recordHeaders(provider, res.headers);

      if ((res.status === 400 || res.status === 422) && 'stream_options' in streamBody) {
        const errText = await res.text().catch(() => '');
        if (isContextOverflowError(new Error(`HTTP ${res.status}: ${errText}`))) {
          throw new Error(`${def.name} HTTP ${res.status}: ${errText.slice(0, 260)}`);
        }
        if (/stream_options|include_usage|unknown parameter|extra_forbidden/i.test(errText)) {
          const retryPayload = { ...streamBody };
          delete retryPayload.stream_options;
          res = await doSend(retryPayload, stallCtrl.signal);
          llmRateScheduler.recordHeaders(provider, res.headers);
        } else if (shouldFallbackFromStreamRejection(res.status, errText)) {
          probeConsumed = true;
          cb.releaseAbortedProbe(provider, probeLease.isHalfOpenProbe);
          if (slotAcquired) {
            llmRateScheduler.release(provider);
            slotAcquired = false;
          }
          const fallback = await callOpenAiCompatCompletion(params);
          await emitTextDeltaSafely(params.onDelta, fallback.text, 0, fallback.thoughtText);
          return fallback;
        } else {
          throw new Error(`${def.name} HTTP ${res.status}${errText ? `: ${errText.slice(0, 260)}` : ''}`);
        }
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        if (shouldFallbackFromStreamRejection(res.status, errText)) {
          probeConsumed = true;
          cb.releaseAbortedProbe(provider, probeLease.isHalfOpenProbe);
          if (slotAcquired) {
            llmRateScheduler.release(provider);
            slotAcquired = false;
          }
          const fallback = await callOpenAiCompatCompletion(params);
          await emitTextDeltaSafely(params.onDelta, fallback.text, 0, fallback.thoughtText);
          return fallback;
        }
        const retryAfterMs = parseRetryAfterHeaderMs(res.headers);
        if (res.status === 429) {
          probeConsumed = true;
          cb.record429(provider, { retryAfterMs, error: errText.slice(0, 260) });
        }
        throw new ProviderHttpError({
          message: `${def.name} HTTP ${res.status}${errText ? `: ${errText.slice(0, 260)}` : ''}`,
          status: res.status,
          provider,
          retryAfterMs,
        });
      }

      const ct = (res.headers.get('content-type') ?? '').toLowerCase();
      if (!res.body || ct.includes('application/json') || (ct && !ct.includes('text/event-stream'))) {
        const data = (await res.json()) as {
          model?: string;
          usage?: Record<string, unknown>;
          choices?: Array<{
            finish_reason?: string | null;
            message?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null };
          }>;
        };
        const firstChoice = data.choices?.[0];
        const extracted = extractOpenAiThoughtAndText(firstChoice?.message);
        const cleanedText = params.jsonMode
          ? extracted.text.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim()
          : extracted.text;
        if (!cleanedText) throw new Error(`${def.name} returned an empty response for ${rawModel}.`);
        usedModel =
          typeof data.model === 'string' && data.model.trim()
            ? data.model.startsWith(`${provider}:`) ? data.model : `${provider}:${data.model.trim()}`
            : usedModel;
        await emitTextDeltaSafely(params.onDelta, cleanedText, 0, extracted.thoughtText);
        probeConsumed = true;
        cb.recordSuccess(provider);
        const durationMs = Date.now() - startedAt;
        llmRateScheduler.recordOutcome(provider, durationMs, undefined);
        providerTelemetry.record(provider, { durationMs, ok: true });
        return {
          text: cleanedText,
          usedModel,
          provider,
          durationMs,
          ...(extracted.thoughtText ? { thoughtText: extracted.thoughtText } : {}),
          ...(typeof firstChoice?.finish_reason === 'string' && firstChoice.finish_reason.trim()
            ? { finishReason: firstChoice.finish_reason.trim() }
            : {}),
          truncated: isTruncatedFinishReason(firstChoice?.finish_reason),
          usage: extractOpenAiUsage(data.usage),
        };
      }

      for await (const ev of parseSseStreamEvents(res.body, stallCtrl.signal, {
        idleTimeoutMs: stallTimeoutMs,
        provider,
        model: usedModel,
        getPartialText: () => accumulatedText,
        onStall: (stallErr) => stallCtrl.abort(stallErr),
      })) {
        if (ev.data === '[DONE]') break;
        let parsed: {
          model?: string;
          usage?: Record<string, unknown>;
          error?: { message?: string };
          choices?: Array<{
            finish_reason?: string | null;
            delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null };
          }>;
        };
        try {
          parsed = JSON.parse(ev.data) as typeof parsed;
        } catch {
          continue;
        }
        if (parsed.error?.message) {
          throw new Error(`${def.name} stream error: ${parsed.error.message}`);
        }
        if (typeof parsed.model === 'string' && parsed.model.trim()) {
          usedModel = parsed.model.startsWith(`${provider}:`) ? parsed.model : `${provider}:${parsed.model.trim()}`;
        }
        if (parsed.usage) {
          usage = extractOpenAiUsage(parsed.usage) ?? usage;
        }
        const choice = parsed.choices?.[0];
        if (typeof choice?.finish_reason === 'string' && choice.finish_reason.trim()) {
          finishReason = choice.finish_reason.trim();
        }
        const deltaObj = choice?.delta;
        const reasoningDelta =
          typeof deltaObj?.reasoning_content === 'string' && deltaObj.reasoning_content
            ? deltaObj.reasoning_content
            : typeof deltaObj?.reasoning === 'string' && deltaObj.reasoning
              ? deltaObj.reasoning
              : '';
        if (reasoningDelta && !isOpaqueReasoningBlob(reasoningDelta)) {
          accumulatedThought += reasoningDelta;
          await emitTextDeltaSafely(params.onDelta, '', accumulatedText.length, reasoningDelta);
        }
        if (typeof deltaObj?.content === 'string' && deltaObj.content.length > 0) {
          const filtered = thinkFilter.push(deltaObj.content);
          if (filtered.thought && !isOpaqueReasoningBlob(filtered.thought)) {
            accumulatedThought += filtered.thought;
            await emitTextDeltaSafely(params.onDelta, '', accumulatedText.length, filtered.thought);
          }
          if (filtered.text) {
            const offset = accumulatedText.length;
            accumulatedText += filtered.text;
            await emitTextDeltaSafely(params.onDelta, filtered.text, offset);
          }
        }
      }

      const tail = thinkFilter.flush();
      if (tail.thought && !isOpaqueReasoningBlob(tail.thought)) {
        accumulatedThought += tail.thought;
      }
      if (tail.text) {
        const offset = accumulatedText.length;
        accumulatedText += tail.text;
        await emitTextDeltaSafely(params.onDelta, tail.text, offset);
      }

      const finalText = params.jsonMode
        ? accumulatedText.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim()
        : accumulatedText;
      if (!finalText) {
        throw new Error(`${def.name} returned an empty streamed response for ${rawModel}.`);
      }

      probeConsumed = true;
      cb.recordSuccess(provider);
      const durationMs = Date.now() - startedAt;
      llmRateScheduler.recordOutcome(provider, durationMs, undefined);
      providerTelemetry.record(provider, { durationMs, ok: true });
      return {
        text: finalText,
        usedModel,
        provider,
        durationMs,
        ...(accumulatedThought.trim() ? { thoughtText: accumulatedThought.trim() } : {}),
        ...(finishReason ? { finishReason } : {}),
        truncated: isTruncatedFinishReason(finishReason),
        ...(usage ? { usage } : {}),
      };
      } finally {
        signal.removeEventListener('abort', onOuterAbort);
      }
    });
  } catch (err) {
    if (!probeConsumed) {
      const failureKind = classifyCircuitFailure(err);
      if (failureKind) {
        probeConsumed = true;
        cb.recordFailure(provider, failureKind, {
          error: err instanceof Error ? err.message : String(err),
        });
      } else {
        cb.releaseAbortedProbe(provider, probeLease.isHalfOpenProbe);
      }
    }
    if (!(err instanceof Error && err.name === 'AbortError')) {
      const elapsed = Date.now() - startedAt;
      const errMsg = err instanceof Error ? err.message : String(err);
      llmRateScheduler.recordOutcome(provider, elapsed, errMsg);
      providerTelemetry.record(provider, {
        durationMs: elapsed,
        ok: false,
        failureKind: classifyCircuitFailure(err),
        error: errMsg,
      });
    }
    if (accumulatedText.length > 0 && !(err instanceof PartialStreamError)) {
      throw new PartialStreamError({
        message: err instanceof Error ? err.message : String(err),
        partialText: accumulatedText,
        usedModel,
        originalError: err,
        code: err instanceof StreamStallError ? err.code : undefined,
      });
    }
    throw err;
  } finally {
    if (slotAcquired) {
      llmRateScheduler.release(provider);
    }
  }
}

export async function streamUniversalLlmCompletion(
  params: StreamLlmCallParams,
): Promise<LlmCompletionResult> {
  const provider = getProviderFromModelId(params.model);
  if (provider === 'anthropic') {
    return streamAnthropicCompletion(params);
  }
  if (provider !== 'gemini') {
    return streamOpenAiCompatCompletion(params);
  }

  // Native Gemini streaming via @google/genai generateContentStream with clean fallback
  const apiKey = getResolvedApiKey('gemini');
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured. Add it in Settings > Providers.');
  }
  if (params.signal?.aborted) throw createAbortError('Request aborted before dispatch.');

  const startedAt = Date.now();
  const ai = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
  const cb = params.circuitBreaker ?? providerCircuitBreaker;
  const probeLease = cb.acquire('gemini');
  let probeConsumed = false;
  syncLlmRatePoliciesFromStore();
  let slotAcquired = false;
  let accumulatedText = '';
  let accumulatedThought = '';
  let finishReason: string | undefined;
  let usage: LlmTokenUsage | undefined;
  const geminiContents = normalizeProviderMessages(params, { coalesceAdjacent: true }).map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));
  const systemInstruction = params.cachedPrefix?.content?.trim()
    ? `${params.cachedPrefix.content.trim()}\n\n${params.systemInstruction}`.trim()
    : params.systemInstruction;

  const configuredGeminiTimeout =
    params.timeoutMs ?? getReliabilitySettings().providerTimeoutMs?.gemini ?? 120_000;
  const stallTimeoutMs = resolveEffectiveStreamStallTimeoutMs(params.streamStallTimeoutMs);

  try {
    await llmRateScheduler.acquireSlot('gemini', { signal: params.signal, maxWaitMs: 30_000 });
    slotAcquired = true;

    return await withTimeoutSignal(configuredGeminiTimeout, params.signal, async (signal) => {
      const stallCtrl = new AbortController();
      const onOuterAbort = () => stallCtrl.abort(signal.reason ?? createAbortError('Gemini stream aborted.'));
      signal.addEventListener('abort', onOuterAbort, { once: true });
      try {
      const modelsApi = ai.models as unknown as {
        generateContentStream?: (args: Record<string, unknown>) => Promise<AsyncIterable<Record<string, unknown>>>;
        generateContent: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
      };

      const requestConfig: Record<string, unknown> = {
        systemInstruction,
        abortSignal: stallCtrl.signal,
        ...(params.maxOutputTokens ? { maxOutputTokens: params.maxOutputTokens } : {}),
        ...(params.jsonMode ? { responseMimeType: 'application/json' } : {}),
      };

      if (typeof modelsApi.generateContentStream === 'function') {
        try {
          const stream = await modelsApi.generateContentStream({
            model: params.model,
            contents: geminiContents,
            config: requestConfig,
          });
          const iterator = stream[Symbol.asyncIterator]();
          try {
            while (true) {
              if (stallCtrl.signal.aborted) throw createAbortError('Gemini stream aborted.');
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
              if (stallCtrl.signal.aborted) throw createAbortError('Gemini stream aborted.');
              const chunkUsage = extractGeminiUsage(chunk);
              if (chunkUsage) usage = chunkUsage;
              const candidates = chunk.candidates as
                | Array<{
                    finishReason?: string | null;
                    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
                  }>
                | undefined;
              const cand = candidates?.[0];
              if (typeof cand?.finishReason === 'string' && cand.finishReason.trim()) {
                finishReason = cand.finishReason.trim();
              }
              const parts = cand?.content?.parts;
              if (Array.isArray(parts)) {
                for (const part of parts) {
                  if (typeof part?.text !== 'string' || !part.text) continue;
                  if (part.thought) {
                    accumulatedThought += part.text;
                    await emitTextDeltaSafely(params.onDelta, '', accumulatedText.length, part.text);
                  } else {
                    const offset = accumulatedText.length;
                    accumulatedText += part.text;
                    await emitTextDeltaSafely(params.onDelta, part.text, offset);
                  }
                }
              } else if (typeof chunk.text === 'string' && chunk.text) {
                const offset = accumulatedText.length;
                accumulatedText += chunk.text;
                await emitTextDeltaSafely(params.onDelta, chunk.text, offset);
              }
            }
          } finally {
            try {
              await iterator.return?.();
            } catch {
              // ignore stream close error
            }
          }
        } catch (streamErr) {
          if (
            accumulatedText.length > 0 ||
            stallCtrl.signal.aborted ||
            streamErr instanceof StreamStallError ||
            isContextOverflowError(streamErr)
          ) {
            throw streamErr;
          }
          // Fall back cleanly to non-streaming generateContent when stream endpoint rejected pre-token.
          const resp = await modelsApi.generateContent({
            model: params.model,
            contents: geminiContents,
            config: requestConfig,
          });
          const text = typeof resp.text === 'string' ? resp.text : '';
          accumulatedText = text;
          usage = extractGeminiUsage(resp);
          const cand = (resp.candidates as Array<{ finishReason?: string | null }> | undefined)?.[0];
          if (typeof cand?.finishReason === 'string' && cand.finishReason.trim()) {
            finishReason = cand.finishReason.trim();
          }
          await emitTextDeltaSafely(params.onDelta, text, 0);
        }
      } else {
        const resp = await modelsApi.generateContent({
          model: params.model,
          contents: geminiContents,
          config: requestConfig,
        });
        const text = typeof resp.text === 'string' ? resp.text : '';
        accumulatedText = text;
        usage = extractGeminiUsage(resp);
        await emitTextDeltaSafely(params.onDelta, text, 0);
      }

      const finalText = params.jsonMode
        ? accumulatedText.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim()
        : accumulatedText;
      if (!finalText) {
        throw new Error(`Gemini returned an empty streamed response for ${params.model}.`);
      }

      probeConsumed = true;
      cb.recordSuccess('gemini');
      const durationMs = Date.now() - startedAt;
      llmRateScheduler.recordOutcome('gemini', durationMs, undefined);
      providerTelemetry.record('gemini', { durationMs, ok: true });
      return {
        text: finalText,
        usedModel: params.model,
        provider: 'gemini',
        durationMs,
        ...(accumulatedThought.trim() ? { thoughtText: accumulatedThought.trim() } : {}),
        ...(finishReason ? { finishReason } : {}),
        truncated: isTruncatedFinishReason(finishReason),
        ...(usage ? { usage } : {}),
      };
      } finally {
        signal.removeEventListener('abort', onOuterAbort);
      }
    });
  } catch (err) {
    if (!probeConsumed) {
      const failureKind = classifyCircuitFailure(err);
      if (failureKind) {
        probeConsumed = true;
        cb.recordFailure('gemini', failureKind, {
          error: err instanceof Error ? err.message : String(err),
        });
      } else {
        cb.releaseAbortedProbe('gemini', probeLease.isHalfOpenProbe);
      }
    }
    if (!(err instanceof Error && err.name === 'AbortError')) {
      const elapsed = Date.now() - startedAt;
      const errMsg = err instanceof Error ? err.message : String(err);
      llmRateScheduler.recordOutcome('gemini', elapsed, errMsg);
      providerTelemetry.record('gemini', {
        durationMs: elapsed,
        ok: false,
        failureKind: classifyCircuitFailure(err),
        error: errMsg,
      });
    }
    if (accumulatedText.length > 0 && !(err instanceof PartialStreamError)) {
      throw new PartialStreamError({
        message: err instanceof Error ? err.message : String(err),
        partialText: accumulatedText,
        usedModel: params.model,
        originalError: err,
        code: err instanceof StreamStallError ? err.code : undefined,
      });
    }
    throw err;
  } finally {
    if (slotAcquired) {
      llmRateScheduler.release('gemini');
    }
  }
}

function isBlockedCloudMetadataUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      host === '169.254.169.254' ||
      host === '169.254.170.2' ||
      host.startsWith('169.254.') ||
      host.startsWith('::ffff:169.254.') ||
      host.startsWith('::ffff:a9fe:') ||
      host === 'fd00:ec2::254' ||
      host === 'metadata.google.internal' ||
      host === 'metadata.goog' ||
      host.endsWith('.metadata.google.internal')
    ) {
      return true;
    }
    // Reject obfuscated single-integer / hex / octal IPv4 forms (e.g., 2852039166 or 0xa9fea9fe)
    const rawHostMatch = urlStr.match(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/(?:[^/@]*@)?([^/:?#]+)/);
    const rawHost = rawHostMatch?.[1]?.toLowerCase() ?? '';
    if (/^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/.test(rawHost)) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

function isSameUrlOrigin(urlA: string, urlB: string): boolean {
  try {
    return new URL(urlA).origin === new URL(urlB).origin;
  } catch {
    return false;
  }
}

export async function discoverOllamaModels(
  baseUrlOverride?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OllamaDiscoveryResult> {
  const baseUrl = getOllamaNativeBaseUrl(baseUrlOverride);
  if (isBlockedCloudMetadataUrl(baseUrl)) {
    return { reachable: false, baseUrl, models: [], error: 'Blocked cloud metadata endpoint.' };
  }
  try {
    return await withTimeoutSignal(5_000, undefined, async (signal) => {
      const res = await fetchImpl(`${baseUrl}/api/tags`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        redirect: 'manual',
        signal,
      });
      if (!res.ok) {
        const snippet = (await res.text().catch(() => '')).slice(0, 140);
        return { reachable: false, baseUrl, models: [], error: `Ollama HTTP ${res.status}${snippet ? `: ${snippet}` : ''}` };
      }
      const payload = (await res.json()) as {
        models?: Array<{
          name?: string;
          model?: string;
          size?: number;
          modified_at?: string;
          details?: { family?: string; parameter_size?: string };
        }>;
      };
      const models: OllamaDiscoveredModel[] = (Array.isArray(payload.models) ? payload.models : [])
        .map((m) => {
          const name = String(m.name ?? m.model ?? '').trim();
          if (!name) return null;
          return {
            id: `ollama:${name}`,
            name,
            ...(typeof m.size === 'number' ? { sizeBytes: m.size } : {}),
            ...(m.details?.family ? { family: m.details.family } : {}),
            ...(m.details?.parameter_size ? { parameterSize: m.details.parameter_size } : {}),
            ...(m.modified_at ? { modifiedAt: m.modified_at } : {}),
          };
        })
        .filter((item): item is OllamaDiscoveredModel => item !== null);
      return { reachable: true, baseUrl, models };
    });
  } catch (err) {
    return {
      reachable: false,
      baseUrl,
      models: [],
      error: err instanceof Error ? err.message : 'Unable to reach local Ollama server.',
    };
  }
}

export async function testCustomOpenAiEndpoint(params: {
  baseUrl: string;
  apiKey?: string;
  model?: string;
  fetchImpl?: typeof fetch;
}): Promise<CustomEndpointTestResult> {
  const startedAt = Date.now();
  const cleanUrl = sanitizeBaseUrl(params.baseUrl);
  if (!cleanUrl) {
    return {
      ok: false,
      baseUrl: params.baseUrl,
      latencyMs: Date.now() - startedAt,
      models: [],
      message: 'Invalid base URL: must start with http:// or https://.',
    };
  }
  if (isBlockedCloudMetadataUrl(cleanUrl)) {
    return {
      ok: false,
      baseUrl: cleanUrl,
      latencyMs: Date.now() - startedAt,
      models: [],
      message: 'Invalid base URL: cloud metadata endpoints are blocked.',
    };
  }
  const fetchFn = params.fetchImpl ?? fetch;
  const headers = buildOpenAiCompatHeaders('custom', params.apiKey?.trim(), { Accept: 'application/json' });

  try {
    return await withTimeoutSignal(10_000, undefined, async (signal) => {
      const res = await fetchFn(`${cleanUrl}/models`, { method: 'GET', headers, redirect: 'manual', signal });
      const latencyMs = Date.now() - startedAt;
      if (res.ok) {
        const models = extractOpenAiModelRows(await res.json().catch(() => ({})))
          .map((r) => String(r.id ?? r.name ?? '').trim())
          .filter(Boolean);
        return {
          ok: true,
          baseUrl: cleanUrl,
          latencyMs,
          models,
          message: `Connected to ${cleanUrl} (${models.length} model${models.length === 1 ? '' : 's'} discovered).`,
        };
      }

      if ((res.status === 404 || res.status === 405) && params.model?.trim()) {
        const model = params.model.trim();
        const pingRes = await fetchFn(`${cleanUrl}/chat/completions`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }),
          redirect: 'manual',
          signal,
        });
        const pingLatency = Date.now() - startedAt;
        if (pingRes.ok) {
          return {
            ok: true,
            baseUrl: cleanUrl,
            latencyMs: pingLatency,
            models: [model],
            message: `Connected to ${cleanUrl} via chat completion probe (${model}).`,
          };
        }
        const snippet = (await pingRes.text().catch(() => '')).slice(0, 160);
        return { ok: false, baseUrl: cleanUrl, latencyMs: pingLatency, models: [], message: `Endpoint HTTP ${pingRes.status}${snippet ? `: ${snippet}` : ''}` };
      }

      const snippet = (await res.text().catch(() => '')).slice(0, 160);
      return { ok: false, baseUrl: cleanUrl, latencyMs, models: [], message: `Endpoint HTTP ${res.status}${snippet ? `: ${snippet}` : ''}` };
    });
  } catch (err) {
    return {
      ok: false,
      baseUrl: cleanUrl,
      latencyMs: Date.now() - startedAt,
      models: [],
      message: err instanceof Error ? err.message : `Unable to reach ${cleanUrl}.`,
    };
  }
}

const GEMINI_EMBED_BATCH_SIZE = 100;
const GEMINI_EMBED_CONCURRENCY = 4;
const OPENAI_EMBED_BATCH_SIZE = 256;
const OPENAI_EMBED_CONCURRENCY = 4;
const OLLAMA_EMBED_BATCH_SIZE = 256;
const OLLAMA_EMBED_CONCURRENCY = 4;
const OLLAMA_LEGACY_EMBED_CONCURRENCY = 8;

const NON_FALLBACK_EMBED_ERROR_RE =
  /\b(401|403|429)\b|API_KEY_INVALID|PERMISSION_DENIED|UNAUTHENTICATED|RESOURCE_EXHAUSTED|quota|rate[- ]?limit/i;

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runWorker = async (): Promise<void> => {
    while (true) {
      if (signal?.aborted) {
        throw createAbortError('Embedding request aborted.');
      }
      const idx = nextIndex;
      if (idx >= items.length) return;
      nextIndex = idx + 1;
      results[idx] = await worker(items[idx], idx);
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

function mergeTokenUsage(usages: Array<LlmTokenUsage | undefined>): LlmTokenUsage | undefined {
  let promptTokens = 0;
  let completionTokens = 0;
  let cachedTokens = 0;
  let reasoningTokens = 0;
  let totalTokens = 0;
  let any = false;
  for (const u of usages) {
    if (!u) continue;
    any = true;
    promptTokens += u.promptTokens;
    completionTokens += u.completionTokens;
    cachedTokens += u.cachedTokens;
    reasoningTokens += u.reasoningTokens ?? 0;
    totalTokens += u.totalTokens;
  }
  if (!any) return undefined;
  return {
    promptTokens,
    completionTokens,
    cachedTokens,
    ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
    totalTokens,
  };
}

export async function embedTexts(
  texts: string[],
  options: EmbedTextsOptions = {},
): Promise<EmbedTextsResult> {
  const cleaned = texts.map((t) => String(t ?? '').trim());
  if (cleaned.length === 0) {
    return { vectors: [], provider: options.provider ?? 'openai', model: options.model ?? 'none', dimensions: 0 };
  }
  const fetchFn = options.fetchImpl ?? fetch;

  const guardEmbeddingTexts = (
    provider: LlmProviderId,
    model: string,
    baseUrl?: string,
  ): string[] => {
    const guarded = applyPreEgressPiiGuard({
      provider,
      model,
      endpointBaseUrl: baseUrl,
      systemInstruction: '',
      contents: '',
      messages: cleaned.map((t) => ({ role: 'user' as const, content: t || ' ' })),
    });
    return guarded.messages?.map((m) => m.content) ?? cleaned.map((t) => t || ' ');
  };

  const tryGemini = async (): Promise<EmbedTextsResult> => {
    const apiKey = getResolvedApiKey('gemini');
    if (!apiKey) throw new Error('GEMINI_API_KEY not configured');
    const ai = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
    const model = options.model ?? 'gemini-embedding-001';
    const safeInputs = guardEmbeddingTexts('gemini', model).map((t) => t || ' ');

    const batches: string[][] = [];
    for (let i = 0; i < safeInputs.length; i += GEMINI_EMBED_BATCH_SIZE) {
      batches.push(safeInputs.slice(i, i + GEMINI_EMBED_BATCH_SIZE));
    }

    const embedSingle = async (text: string): Promise<number[]> => {
      if (options.signal?.aborted) {
        throw createAbortError('Embedding request aborted.');
      }
      const resp = await ai.models.embedContent({
        model,
        contents: text || ' ',
        ...(options.signal ? { config: { abortSignal: options.signal } } : {}),
      });
      return Array.from(resp.embeddings?.[0]?.values ?? []);
    };

    const batchResults = await runWithConcurrency(
      batches,
      GEMINI_EMBED_CONCURRENCY,
      async (batch) => {
        if (options.signal?.aborted) {
          throw createAbortError('Embedding request aborted.');
        }
        if (batch.length === 1) {
          return [await embedSingle(batch[0])];
        }
        try {
          const resp = await ai.models.embedContent({
            model,
            contents: batch,
            ...(options.signal ? { config: { abortSignal: options.signal } } : {}),
          });
          const embs = resp.embeddings;
          if (Array.isArray(embs) && embs.length === batch.length) {
            return embs.map((e) => Array.from(e?.values ?? []));
          }
        } catch (err) {
          if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
            throw err;
          }
          const msg = err instanceof Error ? err.message : String(err);
          if (NON_FALLBACK_EMBED_ERROR_RE.test(msg)) {
            throw err;
          }
          // Fall back to individual per-chunk calls if batch endpoint fails
          // (e.g. single malformed chunk, proxy incompatibility, or older API).
        }
        return runWithConcurrency(batch, GEMINI_EMBED_CONCURRENCY, embedSingle, options.signal);
      },
      options.signal,
    );

    const vectors = batchResults.flat();
    return { vectors, provider: 'gemini', model, dimensions: vectors[0]?.length ?? 0 };
  };

  const tryOpenAiStyle = async (provider: 'openai' | 'openrouter' | 'lmstudio' | 'custom'): Promise<EmbedTextsResult> => {
    const def = getProviderKeyDefinition(provider);
    const key = getResolvedApiKey(provider);
    if (def.requiresKey && !key) throw new Error(`${def.envVar} not configured`);
    const defaultModel =
      provider === 'openrouter'
        ? 'openai/text-embedding-3-small'
        : provider === 'openai'
          ? 'text-embedding-3-small'
          : process.env.LOCAL_EMBED_MODEL?.trim() || 'text-embedding-nomic-embed-text-v1.5';
    const model = options.model ?? defaultModel;
    const baseUrl = getOpenAiProviderBaseUrl(provider);
    const safeInputs = guardEmbeddingTexts(provider, model, baseUrl);
    const headers = buildOpenAiCompatHeaders(provider, key, { 'Content-Type': 'application/json' });

    const batches: string[][] = [];
    for (let i = 0; i < safeInputs.length; i += OPENAI_EMBED_BATCH_SIZE) {
      batches.push(safeInputs.slice(i, i + OPENAI_EMBED_BATCH_SIZE));
    }

    const batchResults = await runWithConcurrency(
      batches,
      OPENAI_EMBED_CONCURRENCY,
      async (batch) => {
        const res = await fetchFn(`${baseUrl}/embeddings`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ model, input: batch }),
          signal: options.signal,
        });
        if (!res.ok) {
          const snippet = (await res.text().catch(() => '')).slice(0, 180);
          throw new Error(`${def.name} embeddings HTTP ${res.status}: ${snippet}`);
        }
        const data = (await res.json()) as {
          data?: Array<{ index?: number; embedding?: number[] }>;
          usage?: Record<string, unknown>;
        };
        const rows = Array.isArray(data.data) ? [...data.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)) : [];
        const vectors = rows.map((r) => (Array.isArray(r.embedding) ? r.embedding : []));
        if (vectors.length !== batch.length) {
          throw new Error(`${def.name} embeddings returned ${vectors.length} vectors for ${batch.length} inputs.`);
        }
        return { vectors, usage: extractOpenAiUsage(data.usage) };
      },
      options.signal,
    );

    const vectors = batchResults.flatMap((r) => r.vectors);
    const usage = mergeTokenUsage(batchResults.map((r) => r.usage));
    return { vectors, provider, model, dimensions: vectors[0]?.length ?? 0, ...(usage ? { usage } : {}) };
  };

  const tryOllama = async (): Promise<EmbedTextsResult> => {
    const baseUrl = getOllamaNativeBaseUrl();
    const model = options.model ?? process.env.OLLAMA_EMBED_MODEL?.trim() ?? 'nomic-embed-text';
    const inputs = cleaned.map((t) => t || ' ');

    const embedLegacySingle = async (text: string): Promise<number[]> => {
      if (options.signal?.aborted) {
        throw createAbortError('Embedding request aborted.');
      }
      const leg = await fetchFn(`${baseUrl}/api/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, prompt: text || ' ' }),
        signal: options.signal,
      });
      if (!leg.ok) throw new Error(`Ollama /api/embeddings HTTP ${leg.status}`);
      const legData = (await leg.json()) as { embedding?: number[] };
      return Array.isArray(legData.embedding) ? legData.embedding : [];
    };

    const batches: string[][] = [];
    for (let i = 0; i < inputs.length; i += OLLAMA_EMBED_BATCH_SIZE) {
      batches.push(inputs.slice(i, i + OLLAMA_EMBED_BATCH_SIZE));
    }

    // Probe the first batch via modern /api/embed; fall back to concurrent /api/embeddings on 404.
    const firstRes = await fetchFn(`${baseUrl}/api/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: batches[0] }),
      signal: options.signal,
    });
    if (firstRes.status === 404) {
      const vectors = await runWithConcurrency(
        inputs,
        OLLAMA_LEGACY_EMBED_CONCURRENCY,
        embedLegacySingle,
        options.signal,
      );
      return { vectors, provider: 'ollama', model, dimensions: vectors[0]?.length ?? 0 };
    }
    if (!firstRes.ok) {
      const snippet = (await firstRes.text().catch(() => '')).slice(0, 180);
      throw new Error(`Ollama /api/embed HTTP ${firstRes.status}: ${snippet}`);
    }
    const firstData = (await firstRes.json()) as { embeddings?: number[][] };
    const firstVectors = Array.isArray(firstData.embeddings) ? firstData.embeddings : [];
    if (firstVectors.length !== batches[0].length) {
      throw new Error(`Ollama /api/embed returned ${firstVectors.length} vectors for ${batches[0].length} inputs.`);
    }

    if (batches.length === 1) {
      return { vectors: firstVectors, provider: 'ollama', model, dimensions: firstVectors[0]?.length ?? 0 };
    }

    const restBatches = await runWithConcurrency(
      batches.slice(1),
      OLLAMA_EMBED_CONCURRENCY,
      async (batch) => {
        const res = await fetchFn(`${baseUrl}/api/embed`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, input: batch }),
          signal: options.signal,
        });
        if (!res.ok) {
          const snippet = (await res.text().catch(() => '')).slice(0, 180);
          throw new Error(`Ollama /api/embed HTTP ${res.status}: ${snippet}`);
        }
        const data = (await res.json()) as { embeddings?: number[][] };
        const vecs = Array.isArray(data.embeddings) ? data.embeddings : [];
        if (vecs.length !== batch.length) {
          throw new Error(`Ollama /api/embed returned ${vecs.length} vectors for ${batch.length} inputs.`);
        }
        return vecs;
      },
      options.signal,
    );

    const vectors = [...firstVectors, ...restBatches.flat()];
    return { vectors, provider: 'ollama', model, dimensions: vectors[0]?.length ?? 0 };
  };

  const runProvider = (prov: LlmProviderId): Promise<EmbedTextsResult> => {
    if (prov === 'gemini') return tryGemini();
    if (prov === 'ollama') return tryOllama();
    if (prov === 'openai' || prov === 'openrouter' || prov === 'lmstudio' || prov === 'custom') {
      return tryOpenAiStyle(prov);
    }
    return Promise.reject(new Error(`Provider ${prov} does not support embeddings.`));
  };

  if (options.provider) return runProvider(options.provider);

  const candidates: LlmProviderId[] = [
    ...(['openai', 'gemini', 'openrouter'] as const).filter((p) => Boolean(getResolvedApiKey(p))),
    ...(['ollama', 'lmstudio', 'custom'] as const).filter((p) => Boolean(getResolvedProviderBaseUrl(p))),
  ];
  const errors: string[] = [];
  for (const prov of candidates) {
    if (options.signal?.aborted) {
      throw createAbortError('Embedding request aborted.');
    }
    try {
      return await runProvider(prov);
    } catch (err) {
      if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw err;
      }
      errors.push(`${prov}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(
    `No embedding provider succeeded (${errors.join(' | ') || 'none configured'}). Configure OpenAI, Gemini, OpenRouter, or local Ollama.`,
  );
}

export function getLlmProviderStatuses(models: ModelCatalogEntry[] = []): LlmProviderStatus[] {
  syncLlmRatePoliciesFromStore();
  const nowMs = Date.now();

  return LLM_PROVIDER_IDS.map((id) => {
    const def = getProviderKeyDefinition(id);
    const baseUrl = getResolvedProviderBaseUrl(id);
    const configured = isProviderConfiguredInStore(id);
    const snap = llmRateScheduler.getSnapshot(id, nowMs);
    const cbSnap = providerCircuitBreaker.getSnapshot(id, nowMs);
    const telSnap = providerTelemetry.getSnapshot(id);
    const provModels = models.filter((m) => (m.provider ?? getProviderFromModelId(m.id)) === id);
    const health: LlmProviderStatus['health'] = !configured
      ? 'unconfigured'
      : cbSnap.state === 'OPEN'
        ? 'circuit_open'
        : snap.cooldownUntilMs && snap.cooldownUntilMs > nowMs
          ? 'cooldown'
          : (telSnap.sampleCount > 0 && telSnap.errorRate >= 0.5) ||
              cbSnap.state === 'HALF_OPEN' ||
              Boolean(snap.lastError)
            ? 'degraded'
            : def.isLocal && provModels.length === 0
              ? 'unconfigured'
              : 'healthy';

    return {
      id,
      name: def.name,
      envVar: def.envVar,
      ...(baseUrl ? { baseUrl } : {}),
      consoleUrl: def.consoleUrl,
      description: def.description,
      configured,
      keySource: getApiKeySource(id),
      maskedKey: maskApiKey(getResolvedApiKey(id)),
      modelCount: provModels.length,
      freeModelCount: provModels.filter((m) => Boolean(m.isFree)).length,
      rpmLimit: snap.rpmLimit,
      rpmUsed: snap.rpmUsed,
      remainingRpm: snap.remainingRpm,
      inFlight: snap.inFlight,
      concurrencyLimit: snap.concurrencyLimit,
      limitSource: snap.limitSource,
      cooldownUntil: snap.cooldownUntilMs ? new Date(snap.cooldownUntilMs).toISOString() : undefined,
      lastLatencyMs: telSnap.lastLatencyMs ?? snap.lastLatencyMs,
      lastError: telSnap.lastError ?? cbSnap.lastError ?? snap.lastError,
      health,
      circuitState: cbSnap.state,
      openedUntilMs: cbSnap.openedUntilMs,
      consecutiveFailures: cbSnap.consecutiveFailures,
      ...(cbSnap.lastFailureKind ? { lastFailureKind: cbSnap.lastFailureKind } : {}),
      ...(telSnap.p50LatencyMs !== undefined ? { p50LatencyMs: telSnap.p50LatencyMs } : {}),
      ...(telSnap.p95LatencyMs !== undefined ? { p95LatencyMs: telSnap.p95LatencyMs } : {}),
      successRate: telSnap.successRate,
      errorRate: telSnap.errorRate,
      sampleCount: telSnap.sampleCount,
      protocol: def.protocol,
      requiresKey: def.requiresKey,
      isLocal: def.isLocal,
    };
  });
}

function buildSearchProbe(
  providerId: ApiKeyProviderId,
  key: string,
): { url: string; method: 'GET' | 'POST'; headers: Record<string, string>; body?: string } {
  const json = { 'Content-Type': 'application/json' };
  const accept = { Accept: 'application/json' };
  switch (providerId) {
    case 'tavily':
      return { url: 'https://api.tavily.com/search', method: 'POST', headers: json, body: JSON.stringify({ api_key: key, query: 'test', max_results: 1 }) };
    case 'brave':
      return { url: 'https://api.search.brave.com/res/v1/web/search?q=test&count=1', method: 'GET', headers: { ...accept, 'X-Subscription-Token': key } };
    case 'exa':
      return { url: 'https://api.exa.ai/search', method: 'POST', headers: { ...json, 'x-api-key': key }, body: JSON.stringify({ query: 'test', numResults: 1 }) };
    case 'firecrawl':
      return { url: 'https://api.firecrawl.dev/v1/search', method: 'POST', headers: { ...json, Authorization: `Bearer ${key}` }, body: JSON.stringify({ query: 'test', limit: 1 }) };
    case 'perplexity':
      return { url: 'https://api.perplexity.ai/search', method: 'POST', headers: { ...json, Authorization: `Bearer ${key}` }, body: JSON.stringify({ query: 'test', max_results: 1 }) };
    case 'xai':
      return { url: 'https://api.x.ai/v1/models', method: 'GET', headers: { ...accept, Authorization: `Bearer ${key}` } };
    default:
      return { url: 'https://api.search.tinyfish.ai?query=test&language=en', method: 'GET', headers: { ...accept, 'X-API-Key': key } };
  }
}

export async function testApiKeyConnection(
  providerId: ApiKeyProviderId,
  candidateKey?: string,
  fetchImpl: typeof fetch = fetch,
  candidateBaseUrl?: string,
): Promise<KeyTestResult> {
  const startedAt = Date.now();
  const def = getProviderKeyDefinition(providerId);
  const key = (candidateKey?.trim() || getResolvedApiKey(providerId) || '').trim();

  if (providerId === 'ollama') {
    const disc = await discoverOllamaModels(candidateBaseUrl, fetchImpl);
    const latencyMs = Date.now() - startedAt;
    llmRateScheduler.recordOutcome('ollama', latencyMs, disc.reachable ? undefined : disc.error);
    return disc.reachable
      ? {
          ok: true,
          providerId,
          latencyMs,
          message: `Connected to Ollama at ${disc.baseUrl} (${disc.models.length} local model${disc.models.length === 1 ? '' : 's'} discovered).`,
          discoveredModels: disc.models.length,
          sampleModels: disc.models.slice(0, 5).map((m) => m.name),
        }
      : { ok: false, providerId, latencyMs, message: disc.error ?? `Ollama not reachable at ${disc.baseUrl}.` };
  }

  if (providerId === 'lmstudio' || providerId === 'custom') {
    const storedBaseUrl = getResolvedProviderBaseUrl(providerId) ?? '';
    const baseUrl = sanitizeBaseUrl(candidateBaseUrl) ?? storedBaseUrl;
    if (!baseUrl) {
      return { ok: false, providerId, latencyMs: Date.now() - startedAt, message: `No base URL configured for ${def.name}.` };
    }
    let effectiveKey = candidateKey?.trim() || '';
    if (!effectiveKey && key) {
      const sameOrigin = !candidateBaseUrl || (Boolean(storedBaseUrl) && isSameUrlOrigin(baseUrl, storedBaseUrl));
      if (sameOrigin) {
        effectiveKey = key;
      }
    }
    const res = await testCustomOpenAiEndpoint({ baseUrl, apiKey: effectiveKey || undefined, fetchImpl });
    llmRateScheduler.recordOutcome(providerId, res.latencyMs, res.ok ? undefined : res.message);
    return {
      ok: res.ok,
      providerId,
      latencyMs: res.latencyMs,
      message: res.message,
      discoveredModels: res.models.length,
      sampleModels: res.models.slice(0, 5),
    };
  }

  if (!key) {
    return {
      ok: false,
      providerId,
      latencyMs: Date.now() - startedAt,
      message: `No API key provided or stored for ${def.name} (${def.envVar}).`,
    };
  }

  try {
    return await withTimeoutSignal(10_000, undefined, async (signal) => {
      if (providerId === 'gemini') {
        const ai = new GoogleGenAI({ apiKey: key, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
        const pager = await ai.models.list({ config: { pageSize: 30 } });
        const sample: string[] = [];
        let count = 0;
        for await (const m of pager) {
          count += 1;
          const id = (m.name ?? '').replace(/^models\//i, '');
          if (id && sample.length < 5) sample.push(id);
          if (count >= 60) break;
        }
        const latencyMs = Date.now() - startedAt;
        llmRateScheduler.recordOutcome('gemini', latencyMs, undefined);
        return { ok: true, providerId, latencyMs, message: `Connected to Gemini API (${count} models discovered).`, discoveredModels: count, sampleModels: sample };
      }

      if (providerId === 'anthropic' || OPENAI_COMPAT_TEST_PROVIDERS.has(providerId)) {
        const isAnthropic = providerId === 'anthropic';
        const defaultBase = isAnthropic ? getAnthropicBaseUrl() : getOpenAiProviderBaseUrl(providerId as LlmProviderId);
        const targetBase = sanitizeBaseUrl(candidateBaseUrl) ?? defaultBase;
        if (isBlockedCloudMetadataUrl(targetBase)) {
          return {
            ok: false,
            providerId,
            latencyMs: Date.now() - startedAt,
            message: 'Blocked cloud metadata endpoint.',
          };
        }
        if (candidateBaseUrl && !candidateKey?.trim() && !isSameUrlOrigin(targetBase, defaultBase)) {
          return {
            ok: false,
            providerId,
            latencyMs: Date.now() - startedAt,
            message: 'Refusing to send stored API key to a different custom base URL origin. Provide an explicit API key to test a custom origin.',
          };
        }
        const url = isAnthropic
          ? `${stripTrailingV1(targetBase)}/v1/models`
          : `${targetBase}/models`;
        const headers = isAnthropic
          ? { 'x-api-key': key, 'anthropic-version': ANTHROPIC_API_VERSION, Accept: 'application/json' }
          : buildOpenAiCompatHeaders(providerId as LlmProviderId, key, { Accept: 'application/json' });
        const res = await fetchImpl(url, { method: 'GET', headers, redirect: 'manual', signal });
        const headerStats = llmRateScheduler.recordHeaders(providerId as LlmProviderId, res.headers);
        const latencyMs = Date.now() - startedAt;
        if (!res.ok) {
          const snippet = (await res.text().catch(() => '')).slice(0, 160);
          const msg = `${def.name} HTTP ${res.status}${snippet ? `: ${snippet}` : ''}`;
          llmRateScheduler.recordOutcome(providerId as LlmProviderId, latencyMs, msg);
          return { ok: false, providerId, latencyMs, message: msg, ...headerStats };
        }
        const ids = extractOpenAiModelRows(await res.json())
          .map((r) => String(r.id ?? r.name ?? '').trim())
          .filter(Boolean);
        llmRateScheduler.recordOutcome(providerId as LlmProviderId, latencyMs, undefined);
        const label = isAnthropic ? `Anthropic (${ids.length} Claude model` : `${def.name} (${ids.length} model`;
        return {
          ok: true,
          providerId,
          latencyMs,
          message: `Connected to ${label}${ids.length === 1 ? '' : 's'} discovered).`,
          discoveredModels: ids.length,
          sampleModels: ids.slice(0, 5),
          ...headerStats,
        };
      }

      const probe = buildSearchProbe(providerId, key);
      const res = await fetchImpl(probe.url, { method: probe.method, headers: probe.headers, body: probe.body, signal });
      const latencyMs = Date.now() - startedAt;
      if (!res.ok) {
        const snippet = (await res.text().catch(() => '')).slice(0, 140);
        return { ok: false, providerId, latencyMs, message: `${def.name} rejected key (HTTP ${res.status}${snippet ? `: ${snippet}` : ''}).` };
      }
      return { ok: true, providerId, latencyMs, message: `${def.name} API key verified (${latencyMs}ms).` };
    });
  } catch (err) {
    return {
      ok: false,
      providerId,
      latencyMs: Date.now() - startedAt,
      message: err instanceof Error ? err.message : `Unable to reach ${def.name}.`,
    };
  }
}
