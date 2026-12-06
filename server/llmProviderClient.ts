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
  LLM_PROVIDER_IDS,
  maskApiKey,
} from './providerKeyStore';
import { resolveReasoningSupport } from './reasoningRegistry';

export const llmRateScheduler = new LlmRateScheduler();

const OPENAI_PROVIDER_BASE_URLS: Record<'subq' | 'coarena' | 'crowllm', string> = {
  subq: 'https://api.subq.ai/v1',
  coarena: 'https://coarena.ai/api/v1',
  crowllm: 'https://crowllm.com/v1',
};

export function getOpenAiProviderBaseUrl(provider: 'subq' | 'coarena' | 'crowllm'): string {
  return OPENAI_PROVIDER_BASE_URLS[provider];
}

export function isLlmProviderConfigured(provider: LlmProviderId): boolean {
  return Boolean(getResolvedApiKey(provider));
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

export async function callOpenAiCompatCompletion(
  params: OpenAiCompatCallParams,
): Promise<{ text: string; usedModel: string; durationMs: number; thoughtText?: string }> {
  const startedAt = Date.now();
  const provider = getProviderFromModelId(params.model);
  if (provider === 'gemini') {
    throw new Error(`callOpenAiCompatCompletion called with non-OpenAI model: ${params.model}`);
  }

  const key = getResolvedApiKey(provider);
  const def = getProviderKeyDefinition(provider);
  if (!key) {
    throw new Error(`${def.envVar} is not configured. Add it in Sources > API Vault.`);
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

  const baseBody: Record<string, unknown> = {
    model: rawModel,
    messages: [
      { role: 'system', content: params.systemInstruction },
      { role: 'user', content: params.contents },
    ],
    max_tokens: params.maxOutputTokens ?? 8192,
    ...(!omitTemperature ? { temperature: params.jsonMode ? 0.2 : 0.35 } : {}),
    ...(params.jsonMode ? { response_format: { type: 'json_object' } } : {}),
    ...bodyPatch,
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  const onAbort = () => controller.abort();
  params.signal?.addEventListener('abort', onAbort, { once: true });

  const sendRequest = (payload: Record<string, unknown>) =>
    fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

  try {
    let res = await sendRequest(baseBody);
    llmRateScheduler.recordHeaders(provider, res.headers);

    if (res.status === 400 || res.status === 422) {
      const stripped = stripUnsupportedReasoningParams(baseBody);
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
      choices?: Array<{
        message?: {
          content?: string | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
        };
      }>;
    };
    const extracted = extractOpenAiThoughtAndText(data.choices?.[0]?.message);
    let text = extracted.text;
    if (params.jsonMode) {
      text = text.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim();
    }
    if (!text) {
      const emptyMsg = `${def.name} returned an empty response for ${rawModel}.`;
      llmRateScheduler.recordOutcome(provider, elapsed, emptyMsg);
      throw new Error(emptyMsg);
    }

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
      durationMs: elapsed,
      ...(extracted.thoughtText ? { thoughtText: extracted.thoughtText } : {}),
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

export function getLlmProviderStatuses(models: ModelCatalogEntry[]): LlmProviderStatus[] {
  syncLlmRatePoliciesFromStore();
  const nowMs = Date.now();

  return LLM_PROVIDER_IDS.map((id) => {
    const def = getProviderKeyDefinition(id);
    const key = getResolvedApiKey(id);
    const keySource = getApiKeySource(id);
    const configured = Boolean(key);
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
    }

    return {
      id,
      name: def.name,
      envVar: def.envVar,
      ...(def.baseUrl ? { baseUrl: def.baseUrl } : {}),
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
    };
  });
}

export async function testApiKeyConnection(
  providerId: ApiKeyProviderId,
  candidateKey?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<KeyTestResult> {
  const startedAt = Date.now();
  const def = getProviderKeyDefinition(providerId);
  const key = (candidateKey?.trim() || getResolvedApiKey(providerId) || '').trim();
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

    if (providerId === 'subq' || providerId === 'coarena' || providerId === 'crowllm') {
      const baseUrl = getOpenAiProviderBaseUrl(providerId);
      const res = await fetchImpl(`${baseUrl}/models`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: 'application/json',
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
