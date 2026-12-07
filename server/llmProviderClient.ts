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

export interface OpenAiCompatCallParams {
  model: string;
  contents: string;
  systemInstruction: string;
  thinkingLevel?: ThinkingLevelOption;
  reasoningSupport?: ReasoningSupport;
  jsonMode?: boolean;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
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

function stripTrailingV1(url: string): string {
  return url.replace(/\/+$/, '').replace(/\/v1$/i, '');
}

function ensureOpenAiV1BaseUrl(url: string): string {
  const clean = url.replace(/\/+$/, '');
  if (/\/v1$/i.test(clean)) return clean;
  return `${clean}/v1`;
}

export function getProviderBaseUrl(provider: LlmProviderId): string {
  const resolved = getResolvedProviderBaseUrl(provider) ?? DEFAULT_PROVIDER_BASE_URLS[provider] ?? '';
  return resolved.replace(/\/+$/, '');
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
  if (provider === 'ollama') {
    return ensureOpenAiV1BaseUrl(base);
  }
  return base;
}

export function getAnthropicBaseUrl(): string {
  const base = getProviderBaseUrl('anthropic') || 'https://api.anthropic.com';
  return stripTrailingV1(base);
}

export function getOllamaNativeBaseUrl(override?: string): string {
  const cleanOverride = sanitizeBaseUrl(override);
  const raw = cleanOverride ?? (getProviderBaseUrl('ollama') || 'http://127.0.0.1:11434');
  return stripTrailingV1(raw);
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

function getOpenRouterHeaders(): Record<string, string> {
  return {
    'HTTP-Referer': process.env.OPENROUTER_REFERER?.trim() || 'https://council.local',
    'X-Title': process.env.OPENROUTER_APP_TITLE?.trim() || 'Council Research Studio',
  };
}

function toSafeInt(val: unknown): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num);
}

export function extractGeminiUsage(response: unknown): LlmTokenUsage | undefined {
  if (!response || typeof response !== 'object') return undefined;
  const meta = (response as { usageMetadata?: Record<string, unknown> }).usageMetadata;
  if (!meta || typeof meta !== 'object') return undefined;
  const promptTokens = toSafeInt(meta.promptTokenCount ?? meta.inputTokenCount);
  const completionTokens = toSafeInt(meta.candidatesTokenCount ?? meta.outputTokenCount);
  const cachedTokens = toSafeInt(meta.cachedContentTokenCount);
  const reasoningTokens = toSafeInt(meta.thoughtsTokenCount);
  const totalTokens =
    toSafeInt(meta.totalTokenCount) || promptTokens + completionTokens + reasoningTokens;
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
  const promptDetails = (u.prompt_tokens_details ?? u.input_tokens_details) as
    | Record<string, unknown>
    | undefined;
  const completionDetails = (u.completion_tokens_details ?? u.output_tokens_details) as
    | Record<string, unknown>
    | undefined;
  const cachedTokens = toSafeInt(
    promptDetails?.cached_tokens ?? u.cache_read_input_tokens ?? u.cached_tokens,
  );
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
  const inputTokens = toSafeInt(u.input_tokens);
  const cacheRead = toSafeInt(u.cache_read_input_tokens);
  const cacheCreate = toSafeInt(u.cache_creation_input_tokens);
  const completionTokens = toSafeInt(u.output_tokens);
  const promptTokens = inputTokens + cacheRead + cacheCreate;
  const totalTokens = promptTokens + completionTokens;
  if (promptTokens === 0 && completionTokens === 0) return undefined;
  return {
    promptTokens,
    completionTokens,
    cachedTokens: cacheRead,
    totalTokens,
  };
}

function isOpaqueReasoningBlob(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (/^(rt\d+\.\d+\.|gAAAA|eyJ[A-Za-z0-9_-]{30,})/.test(trimmed)) return true;
  if (trimmed.length >= 96 && !/\s/.test(trimmed) && /^[A-Za-z0-9+/=_.-]+$/.test(trimmed)) {
    return true;
  }
  if (trimmed.length >= 160) {
    const spaces = (trimmed.match(/\s/g) ?? []).length;
    if (spaces / trimmed.length < 0.02) return true;
  }
  return false;
}

export function extractOpenAiThoughtAndText(message?: {
  content?: string | null;
  reasoning_content?: string | null;
  reasoning?: string | null;
}): { text: string; thoughtText?: string } {
  const thoughtParts: string[] = [];
  if (
    typeof message?.reasoning_content === 'string' &&
    message.reasoning_content.trim() &&
    !isOpaqueReasoningBlob(message.reasoning_content)
  ) {
    thoughtParts.push(message.reasoning_content.trim());
  } else if (
    typeof message?.reasoning === 'string' &&
    message.reasoning.trim() &&
    !isOpaqueReasoningBlob(message.reasoning)
  ) {
    thoughtParts.push(message.reasoning.trim());
  }

  let rawContent = typeof message?.content === 'string' ? message.content : '';
  const thinkRe = /<think>([\s\S]*?)<\/think>/gi;
  let match: RegExpExecArray | null;
  while ((match = thinkRe.exec(rawContent)) !== null) {
    const inner = match[1].trim();
    if (inner && !isOpaqueReasoningBlob(inner)) thoughtParts.push(inner);
  }
  rawContent = rawContent.replace(thinkRe, '').trim();

  const thoughtText = thoughtParts.length > 0 ? thoughtParts.join('\n\n').trim() : undefined;
  return { text: rawContent, thoughtText };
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
  if (!thinkingLevel) return null;
  const norm = normalizeEffortToken(String(thinkingLevel));
  if (!norm || norm === 'auto' || norm === 'off') return null;
  if (support && !support.supported) return null;
  switch (norm) {
    case 'ultra_fast':
    case 'fast':
    case 'minimal':
      return 1024;
    case 'low':
      return 2048;
    case 'medium':
      return 6000;
    case 'on':
      return 8000;
    case 'high':
      return 12000;
    case 'xhigh':
      return 20000;
    case 'max':
      return 32000;
    default:
      return null;
  }
}

export async function callAnthropicCompletion(
  params: OpenAiCompatCallParams,
): Promise<LlmCompletionResult> {
  const startedAt = Date.now();
  const provider: LlmProviderId = 'anthropic';
  const key = getResolvedApiKey(provider);
  const def = getProviderKeyDefinition(provider);
  if (!key) {
    throw new Error(`${def.envVar} is not configured. Add it in Settings > Providers.`);
  }

  syncLlmRatePoliciesFromStore();
  await llmRateScheduler.acquireSlot(provider, { signal: params.signal, maxWaitMs: 35_000 });

  const rawModel = stripProviderPrefix(params.model);
  const endpoint = `${getAnthropicBaseUrl()}/v1/messages`;
  const fetchFn = params.fetchImpl ?? fetch;

  const support =
    params.reasoningSupport ??
    resolveReasoningSupport({
      providerId: provider,
      modelId: params.model,
    });

  const thinkingBudget = mapThinkingLevelToAnthropicBudget(params.thinkingLevel, support);
  const requestedMaxTokens = params.maxOutputTokens ?? 8192;
  const effectiveMaxTokens = thinkingBudget
    ? Math.max(requestedMaxTokens, thinkingBudget + 4096)
    : requestedMaxTokens;

  const systemText = params.jsonMode
    ? `${params.systemInstruction}\n\nRespond with valid raw JSON only (no markdown code fences).`.trim()
    : params.systemInstruction;

  const baseBody: Record<string, unknown> = {
    model: rawModel,
    max_tokens: effectiveMaxTokens,
    ...(systemText ? { system: systemText } : {}),
    messages: [{ role: 'user', content: params.contents }],
    ...(thinkingBudget
      ? { thinking: { type: 'enabled', budget_tokens: thinkingBudget } }
      : { temperature: params.jsonMode ? 0.2 : 0.35 }),
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  const onAbort = () => controller.abort();
  params.signal?.addEventListener('abort', onAbort, { once: true });

  const sendRequest = (payload: Record<string, unknown>) =>
    fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': ANTHROPIC_API_VERSION,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

  try {
    let res = await sendRequest(baseBody);
    llmRateScheduler.recordHeaders(provider, res.headers);

    // Retry once without extended thinking if the model rejects `thinking`
    if ((res.status === 400 || res.status === 422) && 'thinking' in baseBody) {
      const stripped = { ...baseBody };
      delete stripped.thinking;
      stripped.max_tokens = requestedMaxTokens;
      stripped.temperature = params.jsonMode ? 0.2 : 0.35;
      res = await sendRequest(stripped);
      llmRateScheduler.recordHeaders(provider, res.headers);
    }

    const elapsed = Date.now() - startedAt;

    if (res.status === 429) {
      const retryMs =
        parseDurationOrResetMs(res.headers.get('retry-after')) ??
        parseDurationOrResetMs(res.headers.get('anthropic-ratelimit-requests-reset')) ??
        parseRateLimitResetMs(
          res.headers.get('retry-after'),
          res.headers.get('anthropic-ratelimit-requests-reset'),
        );
      llmRateScheduler.markRateLimited(provider, retryMs);
    }

    if (!res.ok) {
      const errText = (await res.text().catch(() => '')).slice(0, 280);
      const errMsg = `${def.name} HTTP ${res.status}${errText ? `: ${errText}` : ''}`;
      llmRateScheduler.recordOutcome(provider, elapsed, errMsg);
      throw new Error(errMsg);
    }

    const data = (await res.json()) as {
      model?: string;
      stop_reason?: string | null;
      content?: Array<{
        type?: string;
        text?: string;
        thinking?: string;
      }>;
      usage?: Record<string, unknown>;
    };

    const blocks = Array.isArray(data.content) ? data.content : [];
    const thoughtParts: string[] = [];
    const textParts: string[] = [];
    for (const block of blocks) {
      if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
        thoughtParts.push(block.thinking.trim());
      } else if (block.type === 'text' && typeof block.text === 'string') {
        textParts.push(block.text);
      }
    }

    let text = textParts.join('\n').trim();
    if (params.jsonMode) {
      text = text.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim();
    }
    if (!text) {
      const emptyMsg = `${def.name} returned an empty response for ${rawModel}.`;
      llmRateScheduler.recordOutcome(provider, elapsed, emptyMsg);
      throw new Error(emptyMsg);
    }

    const finishReason =
      typeof data.stop_reason === 'string' && data.stop_reason.trim()
        ? data.stop_reason.trim()
        : undefined;
    const truncated = isTruncatedFinishReason(finishReason);
    const usage = extractAnthropicUsage(data.usage);

    llmRateScheduler.recordOutcome(provider, elapsed, undefined);
    const resolvedUsedModel =
      typeof data.model === 'string' && data.model.trim()
        ? data.model.startsWith('anthropic:')
          ? data.model
          : `anthropic:${data.model.trim()}`
        : params.model.startsWith('anthropic:')
          ? params.model
          : `anthropic:${rawModel}`;

    return {
      text,
      usedModel: resolvedUsedModel,
      provider,
      durationMs: elapsed,
      ...(thoughtParts.length > 0 ? { thoughtText: thoughtParts.join('\n\n') } : {}),
      ...(finishReason ? { finishReason } : {}),
      truncated,
      ...(usage ? { usage } : {}),
    };
  } catch (err) {
    const elapsed = Date.now() - startedAt;
    const msg = err instanceof Error ? err.message : String(err);
    llmRateScheduler.recordOutcome(provider, elapsed, msg);
    throw err;
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onAbort);
    llmRateScheduler.release(provider);
  }
}

export async function callOpenAiCompatCompletion(
  params: OpenAiCompatCallParams,
): Promise<LlmCompletionResult> {
  const startedAt = Date.now();
  const provider = getProviderFromModelId(params.model);
  if (provider === 'gemini') {
    throw new Error(`callOpenAiCompatCompletion called with non-OpenAI model: ${params.model}`);
  }
  if (provider === 'anthropic') {
    return callAnthropicCompletion(params);
  }

  const key = getResolvedApiKey(provider);
  const def = getProviderKeyDefinition(provider);
  if (def.requiresKey && !key) {
    throw new Error(`${def.envVar} is not configured. Add it in Settings > Providers.`);
  }

  syncLlmRatePoliciesFromStore();
  await llmRateScheduler.acquireSlot(provider, { signal: params.signal, maxWaitMs: 35_000 });

  const rawModel = stripProviderPrefix(params.model);
  const baseUrl = getOpenAiProviderBaseUrl(provider);
  const endpoint = `${baseUrl}/chat/completions`;
  const fetchFn = params.fetchImpl ?? fetch;

  const support =
    params.reasoningSupport ??
    resolveReasoningSupport({
      providerId: provider,
      modelId: params.model,
    });

  const { bodyPatch, omitTemperature } = buildOpenAiReasoningPayload({
    provider,
    modelId: params.model,
    support,
    selectedLevel: params.thinkingLevel,
  });

  const isOpenAiReasoningSeries =
    provider === 'openai' && /^(o[134](?:-|$)|gpt-5)/i.test(rawModel);

  const baseBody: Record<string, unknown> = {
    model: rawModel,
    messages: [
      { role: 'system', content: params.systemInstruction },
      { role: 'user', content: params.contents },
    ],
    ...(isOpenAiReasoningSeries
      ? { max_completion_tokens: params.maxOutputTokens ?? 8192 }
      : { max_tokens: params.maxOutputTokens ?? 8192 }),
    ...(!omitTemperature && !isOpenAiReasoningSeries
      ? { temperature: params.jsonMode ? 0.2 : 0.35 }
      : {}),
    ...(params.jsonMode ? { response_format: { type: 'json_object' } } : {}),
    ...bodyPatch,
  };

  const controller = new AbortController();
  const timeoutMs = def.isLocal ? 180_000 : 120_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  params.signal?.addEventListener('abort', onAbort, { once: true });

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(key ? { Authorization: `Bearer ${key}` } : {}),
    ...(provider === 'openrouter' ? getOpenRouterHeaders() : {}),
  };

  const sendRequest = (payload: Record<string, unknown>) =>
    fetchFn(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

  try {
    let res = await sendRequest(baseBody);
    llmRateScheduler.recordHeaders(provider, res.headers);

    if (res.status === 400 || res.status === 422) {
      const stripped = stripUnsupportedReasoningParams(baseBody);
      // Also strip response_format for local models that don't support json_object
      if (def.isLocal && 'response_format' in stripped) {
        delete stripped.response_format;
      }
      if (Object.keys(stripped).length !== Object.keys(baseBody).length) {
        res = await sendRequest(stripped);
        llmRateScheduler.recordHeaders(provider, res.headers);
      }
    }

    const elapsed = Date.now() - startedAt;

    if (res.status === 429) {
      const retryMs =
        parseDurationOrResetMs(res.headers.get('retry-after')) ??
        parseDurationOrResetMs(res.headers.get('x-ratelimit-reset-requests')) ??
        parseRateLimitResetMs(res.headers.get('retry-after'), res.headers.get('x-ratelimit-reset'));
      llmRateScheduler.markRateLimited(provider, retryMs);
    }

    if (!res.ok) {
      const errText = (await res.text().catch(() => '')).slice(0, 260);
      const errMsg = `${def.name} HTTP ${res.status}${errText ? `: ${errText}` : ''}`;
      llmRateScheduler.recordOutcome(provider, elapsed, errMsg);
      throw new Error(errMsg);
    }

    const data = (await res.json()) as {
      model?: string;
      usage?: Record<string, unknown>;
      choices?: Array<{
        finish_reason?: string | null;
        message?: {
          content?: string | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
        };
      }>;
    };
    const firstChoice = data.choices?.[0];
    const finishReason =
      typeof firstChoice?.finish_reason === 'string' && firstChoice.finish_reason.trim()
        ? firstChoice.finish_reason.trim()
        : undefined;
    const truncated = isTruncatedFinishReason(finishReason);
    const extracted = extractOpenAiThoughtAndText(firstChoice?.message);
    let text = extracted.text;
    if (params.jsonMode) {
      text = text.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim();
    }
    if (!text) {
      const emptyMsg = `${def.name} returned an empty response for ${rawModel}.`;
      llmRateScheduler.recordOutcome(provider, elapsed, emptyMsg);
      throw new Error(emptyMsg);
    }

    const usage = extractOpenAiUsage(data.usage);

    llmRateScheduler.recordOutcome(provider, elapsed, undefined);
    const resolvedUsedModel =
      typeof data.model === 'string' && data.model.trim()
        ? data.model.startsWith(`${provider}:`)
          ? data.model
          : `${provider}:${data.model.trim()}`
        : params.model;
    return {
      text,
      usedModel: resolvedUsedModel,
      provider,
      durationMs: elapsed,
      ...(extracted.thoughtText ? { thoughtText: extracted.thoughtText } : {}),
      ...(finishReason ? { finishReason } : {}),
      truncated,
      ...(usage ? { usage } : {}),
    };
  } catch (err) {
    const elapsed = Date.now() - startedAt;
    const msg = err instanceof Error ? err.message : String(err);
    llmRateScheduler.recordOutcome(provider, elapsed, msg);
    throw err;
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onAbort);
    llmRateScheduler.release(provider);
  }
}

export async function callUniversalNonGeminiCompletion(
  params: OpenAiCompatCallParams,
): Promise<LlmCompletionResult> {
  const provider = getProviderFromModelId(params.model);
  if (provider === 'anthropic') {
    return callAnthropicCompletion(params);
  }
  return callOpenAiCompatCompletion(params);
}

export async function discoverOllamaModels(
  baseUrlOverride?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OllamaDiscoveryResult> {
  const baseUrl = getOllamaNativeBaseUrl(baseUrlOverride);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    const res = await fetchImpl(`${baseUrl}/api/tags`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      const snippet = (await res.text().catch(() => '')).slice(0, 140);
      return {
        reachable: false,
        baseUrl,
        models: [],
        error: `Ollama HTTP ${res.status}${snippet ? `: ${snippet}` : ''}`,
      };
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
    const rows = Array.isArray(payload.models) ? payload.models : [];
    const models: OllamaDiscoveredModel[] = rows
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
    return {
      reachable: true,
      baseUrl,
      models,
    };
  } catch (err) {
    return {
      reachable: false,
      baseUrl,
      models: [],
      error: err instanceof Error ? err.message : 'Unable to reach local Ollama server.',
    };
  } finally {
    clearTimeout(timer);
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
  const fetchFn = params.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(params.apiKey?.trim() ? { Authorization: `Bearer ${params.apiKey.trim()}` } : {}),
  };

  try {
    const res = await fetchFn(`${cleanUrl}/models`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    const latencyMs = Date.now() - startedAt;
    if (res.ok) {
      const payload = (await res.json().catch(() => ({}))) as {
        data?: Array<{ id?: string; name?: string }>;
        models?: Array<{ id?: string; name?: string }>;
      };
      const rows = Array.isArray(payload.data)
        ? payload.data
        : Array.isArray(payload.models)
          ? payload.models
          : [];
      const models = rows.map((r) => String(r.id ?? r.name ?? '').trim()).filter(Boolean);
      return {
        ok: true,
        baseUrl: cleanUrl,
        latencyMs,
        models,
        message: `Connected to ${cleanUrl} (${models.length} model${models.length === 1 ? '' : 's'} discovered).`,
      };
    }

    // Fallback probe if /models isn't implemented but user gave a model ID
    if ((res.status === 404 || res.status === 405) && params.model?.trim()) {
      const pingRes = await fetchFn(`${cleanUrl}/chat/completions`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: params.model.trim(),
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 1,
        }),
        signal: controller.signal,
      });
      const pingLatency = Date.now() - startedAt;
      if (pingRes.ok) {
        return {
          ok: true,
          baseUrl: cleanUrl,
          latencyMs: pingLatency,
          models: [params.model.trim()],
          message: `Connected to ${cleanUrl} via chat completion probe (${params.model.trim()}).`,
        };
      }
      const snippet = (await pingRes.text().catch(() => '')).slice(0, 160);
      return {
        ok: false,
        baseUrl: cleanUrl,
        latencyMs: pingLatency,
        models: [],
        message: `Endpoint HTTP ${pingRes.status}${snippet ? `: ${snippet}` : ''}`,
      };
    }

    const snippet = (await res.text().catch(() => '')).slice(0, 160);
    return {
      ok: false,
      baseUrl: cleanUrl,
      latencyMs,
      models: [],
      message: `Endpoint HTTP ${res.status}${snippet ? `: ${snippet}` : ''}`,
    };
  } catch (err) {
    return {
      ok: false,
      baseUrl: cleanUrl,
      latencyMs: Date.now() - startedAt,
      models: [],
      message: err instanceof Error ? err.message : `Unable to reach ${cleanUrl}.`,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function embedTexts(
  texts: string[],
  options: EmbedTextsOptions = {},
): Promise<EmbedTextsResult> {
  const cleaned = texts.map((t) => String(t ?? '').trim());
  if (cleaned.length === 0) {
    return {
      vectors: [],
      provider: options.provider ?? 'openai',
      model: options.model ?? 'none',
      dimensions: 0,
    };
  }

  const fetchFn = options.fetchImpl ?? fetch;

  const tryGemini = async (): Promise<EmbedTextsResult> => {
    const apiKey = getResolvedApiKey('gemini');
    if (!apiKey) throw new Error('GEMINI_API_KEY not configured');
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const model = options.model ?? 'gemini-embedding-001';
    const vectors: number[][] = [];
    for (const text of cleaned) {
      const resp = await ai.models.embedContent({
        model,
        contents: text || ' ',
      });
      const vals = resp.embeddings?.[0]?.values ?? [];
      vectors.push(Array.from(vals));
    }
    return {
      vectors,
      provider: 'gemini',
      model,
      dimensions: vectors[0]?.length ?? 0,
    };
  };

  const tryOpenAiStyle = async (
    provider: 'openai' | 'openrouter' | 'lmstudio' | 'custom',
  ): Promise<EmbedTextsResult> => {
    const def = getProviderKeyDefinition(provider);
    const key = getResolvedApiKey(provider);
    if (def.requiresKey && !key) {
      throw new Error(`${def.envVar} not configured`);
    }
    const baseUrl = getOpenAiProviderBaseUrl(provider);
    const defaultModel =
      provider === 'openrouter'
        ? 'openai/text-embedding-3-small'
        : provider === 'openai'
          ? 'text-embedding-3-small'
          : process.env.LOCAL_EMBED_MODEL?.trim() || 'text-embedding-nomic-embed-text-v1.5';
    const model = options.model ?? defaultModel;

    const res = await fetchFn(`${baseUrl}/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(provider === 'openrouter' ? getOpenRouterHeaders() : {}),
      },
      body: JSON.stringify({
        model,
        input: cleaned.map((t) => t || ' '),
      }),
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
    const rows = Array.isArray(data.data) ? [...data.data] : [];
    rows.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const vectors = rows.map((r) => (Array.isArray(r.embedding) ? r.embedding : []));
    if (vectors.length !== cleaned.length) {
      throw new Error(`${def.name} embeddings returned ${vectors.length} vectors for ${cleaned.length} inputs.`);
    }
    const usage = extractOpenAiUsage(data.usage);
    return {
      vectors,
      provider,
      model,
      dimensions: vectors[0]?.length ?? 0,
      ...(usage ? { usage } : {}),
    };
  };

  const tryOllama = async (): Promise<EmbedTextsResult> => {
    const baseUrl = getOllamaNativeBaseUrl();
    const model = options.model ?? process.env.OLLAMA_EMBED_MODEL?.trim() ?? 'nomic-embed-text';
    const res = await fetchFn(`${baseUrl}/api/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        input: cleaned.map((t) => t || ' '),
      }),
      signal: options.signal,
    });
    if (res.ok) {
      const data = (await res.json()) as { embeddings?: number[][] };
      const vectors = Array.isArray(data.embeddings) ? data.embeddings : [];
      if (vectors.length === cleaned.length) {
        return {
          vectors,
          provider: 'ollama',
          model,
          dimensions: vectors[0]?.length ?? 0,
        };
      }
    }
    if (res.status === 404) {
      // Legacy Ollama <0.2.6 fallback: /api/embeddings (single prompt per call)
      const vectors: number[][] = [];
      for (const text of cleaned) {
        const leg = await fetchFn(`${baseUrl}/api/embeddings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, prompt: text || ' ' }),
          signal: options.signal,
        });
        if (!leg.ok) {
          throw new Error(`Ollama /api/embeddings HTTP ${leg.status}`);
        }
        const legData = (await leg.json()) as { embedding?: number[] };
        vectors.push(Array.isArray(legData.embedding) ? legData.embedding : []);
      }
      return {
        vectors,
        provider: 'ollama',
        model,
        dimensions: vectors[0]?.length ?? 0,
      };
    }
    const snippet = (await res.text().catch(() => '')).slice(0, 180);
    throw new Error(`Ollama /api/embed HTTP ${res.status}: ${snippet}`);
  };

  const runProvider = (prov: LlmProviderId): Promise<EmbedTextsResult> => {
    switch (prov) {
      case 'gemini':
        return tryGemini();
      case 'openai':
        return tryOpenAiStyle('openai');
      case 'openrouter':
        return tryOpenAiStyle('openrouter');
      case 'ollama':
        return tryOllama();
      case 'lmstudio':
        return tryOpenAiStyle('lmstudio');
      case 'custom':
        return tryOpenAiStyle('custom');
      default:
        return Promise.reject(new Error(`Provider ${prov} does not support embeddings.`));
    }
  };

  if (options.provider) {
    return runProvider(options.provider);
  }

  // Auto-select across configured providers (never locked to Gemini)
  const candidates: LlmProviderId[] = [];
  if (getResolvedApiKey('openai')) candidates.push('openai');
  if (getResolvedApiKey('gemini')) candidates.push('gemini');
  if (getResolvedApiKey('openrouter')) candidates.push('openrouter');
  if (getResolvedProviderBaseUrl('ollama')) candidates.push('ollama');
  if (getResolvedProviderBaseUrl('lmstudio')) candidates.push('lmstudio');
  if (getResolvedProviderBaseUrl('custom')) candidates.push('custom');

  const errors: string[] = [];
  for (const prov of candidates) {
    try {
      return await runProvider(prov);
    } catch (err) {
      errors.push(`${prov}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(
    `No embedding provider succeeded (${errors.join(' | ') || 'none configured'}). Configure OpenAI, Gemini, OpenRouter, or local Ollama.`,
  );
}

export function getLlmProviderStatuses(models: ModelCatalogEntry[]): LlmProviderStatus[] {
  syncLlmRatePoliciesFromStore();
  const nowMs = Date.now();

  return LLM_PROVIDER_IDS.map((id) => {
    const def = getProviderKeyDefinition(id);
    const key = getResolvedApiKey(id);
    const keySource = getApiKeySource(id);
    const baseUrl = getResolvedProviderBaseUrl(id);
    const configured = isProviderConfiguredInStore(id);
    const snap = llmRateScheduler.getSnapshot(id, nowMs);
    const provModels = models.filter((m) => (m.provider ?? getProviderFromModelId(m.id)) === id);
    const freeModelCount = provModels.filter((m) => Boolean(m.isFree)).length;

    let health: LlmProviderStatus['health'] = 'healthy';
    if (!configured) {
      health = 'unconfigured';
    } else if (snap.cooldownUntilMs && snap.cooldownUntilMs > nowMs) {
      health = 'cooldown';
    } else if (snap.lastError) {
      health = 'degraded';
    } else if (def.isLocal && provModels.length === 0) {
      // Local provider is configured by default but has no discovered models yet
      health = 'unconfigured';
    }

    return {
      id,
      name: def.name,
      envVar: def.envVar,
      ...(baseUrl ? { baseUrl } : {}),
      consoleUrl: def.consoleUrl,
      description: def.description,
      configured,
      keySource,
      maskedKey: maskApiKey(key),
      modelCount: provModels.length,
      freeModelCount,
      rpmLimit: snap.rpmLimit,
      rpmUsed: snap.rpmUsed,
      remainingRpm: snap.remainingRpm,
      inFlight: snap.inFlight,
      concurrencyLimit: snap.concurrencyLimit,
      limitSource: snap.limitSource,
      cooldownUntil: snap.cooldownUntilMs ? new Date(snap.cooldownUntilMs).toISOString() : undefined,
      lastLatencyMs: snap.lastLatencyMs,
      lastError: snap.lastError,
      health,
      protocol: def.protocol,
      requiresKey: def.requiresKey,
      isLocal: def.isLocal,
    };
  });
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
    if (!disc.reachable) {
      llmRateScheduler.recordOutcome('ollama', latencyMs, disc.error);
      return {
        ok: false,
        providerId,
        latencyMs,
        message: disc.error ?? `Ollama not reachable at ${disc.baseUrl}.`,
      };
    }
    llmRateScheduler.recordOutcome('ollama', latencyMs, undefined);
    return {
      ok: true,
      providerId,
      latencyMs,
      message: `Connected to Ollama at ${disc.baseUrl} (${disc.models.length} local model${disc.models.length === 1 ? '' : 's'} discovered).`,
      discoveredModels: disc.models.length,
      sampleModels: disc.models.slice(0, 5).map((m) => m.name),
    };
  }

  if (providerId === 'lmstudio' || providerId === 'custom') {
    const baseUrl =
      sanitizeBaseUrl(candidateBaseUrl) ?? getResolvedProviderBaseUrl(providerId) ?? '';
    if (!baseUrl) {
      return {
        ok: false,
        providerId,
        latencyMs: Date.now() - startedAt,
        message: `No base URL configured for ${def.name}.`,
      };
    }
    const res = await testCustomOpenAiEndpoint({
      baseUrl,
      apiKey: key || undefined,
      fetchImpl,
    });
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

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);

  try {
    if (providerId === 'gemini') {
      const ai = new GoogleGenAI({
        apiKey: key,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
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
      return {
        ok: true,
        providerId,
        latencyMs,
        message: `Connected to Gemini API (${count} models discovered).`,
        discoveredModels: count,
        sampleModels: sample,
      };
    }

    if (providerId === 'anthropic') {
      const baseUrl = stripTrailingV1(
        sanitizeBaseUrl(candidateBaseUrl) ?? getAnthropicBaseUrl(),
      );
      const res = await fetchImpl(`${baseUrl}/v1/models`, {
        method: 'GET',
        headers: {
          'x-api-key': key,
          'anthropic-version': ANTHROPIC_API_VERSION,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      const headerStats = llmRateScheduler.recordHeaders('anthropic', res.headers);
      const latencyMs = Date.now() - startedAt;
      if (!res.ok) {
        const snippet = (await res.text().catch(() => '')).slice(0, 160);
        const msg = `${def.name} HTTP ${res.status}${snippet ? `: ${snippet}` : ''}`;
        llmRateScheduler.recordOutcome('anthropic', latencyMs, msg);
        return {
          ok: false,
          providerId,
          latencyMs,
          message: msg,
          ...headerStats,
        };
      }
      const payload = (await res.json()) as {
        data?: Array<{ id?: string; display_name?: string }>;
      };
      const ids = (Array.isArray(payload.data) ? payload.data : [])
        .map((r) => String(r.id ?? '').trim())
        .filter(Boolean);
      llmRateScheduler.recordOutcome('anthropic', latencyMs, undefined);
      return {
        ok: true,
        providerId,
        latencyMs,
        message: `Connected to Anthropic (${ids.length} Claude model${ids.length === 1 ? '' : 's'} discovered).`,
        discoveredModels: ids.length,
        sampleModels: ids.slice(0, 5),
        ...headerStats,
      };
    }

    if (
      providerId === 'openai' ||
      providerId === 'openrouter' ||
      providerId === 'subq' ||
      providerId === 'coarena' ||
      providerId === 'crowllm'
    ) {
      const baseUrl =
        sanitizeBaseUrl(candidateBaseUrl) ?? getOpenAiProviderBaseUrl(providerId);
      const res = await fetchImpl(`${baseUrl}/models`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: 'application/json',
          ...(providerId === 'openrouter' ? getOpenRouterHeaders() : {}),
        },
        signal: controller.signal,
      });
      const headerStats = llmRateScheduler.recordHeaders(providerId, res.headers);
      const latencyMs = Date.now() - startedAt;

      if (!res.ok) {
        const snippet = (await res.text().catch(() => '')).slice(0, 160);
        const msg = `${def.name} HTTP ${res.status}${snippet ? `: ${snippet}` : ''}`;
        llmRateScheduler.recordOutcome(providerId, latencyMs, msg);
        return {
          ok: false,
          providerId,
          latencyMs,
          message: msg,
          ...headerStats,
        };
      }

      const payload = (await res.json()) as {
        data?: Array<{ id?: string; name?: string }>;
        models?: Array<{ id?: string; name?: string }>;
      };
      const rows = Array.isArray(payload.data)
        ? payload.data
        : Array.isArray(payload.models)
          ? payload.models
          : [];
      const ids = rows.map((r) => String(r.id ?? r.name ?? '').trim()).filter(Boolean);
      llmRateScheduler.recordOutcome(providerId, latencyMs, undefined);
      return {
        ok: true,
        providerId,
        latencyMs,
        message: `Connected to ${def.name} (${ids.length} model${ids.length === 1 ? '' : 's'} discovered).`,
        discoveredModels: ids.length,
        sampleModels: ids.slice(0, 5),
        ...headerStats,
      };
    }

    let res: Response;
    if (providerId === 'tavily') {
      res = await fetchImpl('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: key, query: 'test', max_results: 1 }),
        signal: controller.signal,
      });
    } else if (providerId === 'brave') {
      res = await fetchImpl('https://api.search.brave.com/res/v1/web/search?q=test&count=1', {
        method: 'GET',
        headers: { 'X-Subscription-Token': key, Accept: 'application/json' },
        signal: controller.signal,
      });
    } else if (providerId === 'exa') {
      res = await fetchImpl('https://api.exa.ai/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': key },
        body: JSON.stringify({ query: 'test', numResults: 1 }),
        signal: controller.signal,
      });
    } else if (providerId === 'firecrawl') {
      res = await fetchImpl('https://api.firecrawl.dev/v1/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ query: 'test', limit: 1 }),
        signal: controller.signal,
      });
    } else if (providerId === 'perplexity') {
      res = await fetchImpl('https://api.perplexity.ai/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ query: 'test', max_results: 1 }),
        signal: controller.signal,
      });
    } else if (providerId === 'xai') {
      res = await fetchImpl('https://api.x.ai/v1/models', {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        signal: controller.signal,
      });
    } else {
      res = await fetchImpl('https://api.search.tinyfish.ai?query=test&language=en', {
        method: 'GET',
        headers: { 'X-API-Key': key, Accept: 'application/json' },
        signal: controller.signal,
      });
    }

    const latencyMs = Date.now() - startedAt;
    if (!res.ok) {
      const snippet = (await res.text().catch(() => '')).slice(0, 140);
      return {
        ok: false,
        providerId,
        latencyMs,
        message: `${def.name} rejected key (HTTP ${res.status}${snippet ? `: ${snippet}` : ''}).`,
      };
    }

    return {
      ok: true,
      providerId,
      latencyMs,
      message: `${def.name} API key verified (${latencyMs}ms).`,
    };
  } catch (err) {
    return {
      ok: false,
      providerId,
      latencyMs: Date.now() - startedAt,
      message: err instanceof Error ? err.message : `Unable to reach ${def.name}.`,
    };
  } finally {
    clearTimeout(timer);
  }
}
