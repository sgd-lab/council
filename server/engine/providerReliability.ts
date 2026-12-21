import { z } from 'zod';
import type {
  LlmProviderId,
  ModelCatalogEntry,
  ProviderErrorCode,
  ProviderHealthEntry,
  ProviderHealthReport,
  ProviderProbeResult,
  ReliabilitySettings,
  RetryAttemptSummary,
} from '../../src/council/types';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import { parseDurationOrResetMs } from '../../src/council/rateLimiter';
import { getAppSetting, setAppSetting } from '../chatsDb';
import { isAirGapEnabled, isLoopbackHost } from '../airGapGuard';
import {
  getProviderKeyDefinition,
  getResolvedProviderBaseUrl,
  isProviderConfiguredInStore,
  LLM_PROVIDER_IDS,
} from '../providerKeyStore';
import {
  CircuitBreakerOpenError,
  classifyCircuitFailure,
  providerCircuitBreaker,
  type CircuitFailureKind,
  type ProviderCircuitBreaker,
} from './providerCircuitBreaker';
import { StreamStallError } from './streamingHelper';

export const RELIABILITY_SETTING_KEYS = {
  autoFallbackEnabled: 'reliability.autoFallbackEnabled',
  providerFallbackChain: 'reliability.providerFallbackChain',
  fallbackChains: 'reliability.fallbackChains',
  streamStallTimeoutMs: 'reliability.streamStallTimeoutMs',
  streamStallEnabled: 'reliability.streamStallEnabled',
  providerTimeoutMs: 'reliability.providerTimeoutMs',
  structuredRepairMaxAttempts: 'reliability.structuredRepairMaxAttempts',
} as const;

export const DEFAULT_RELIABILITY_SETTINGS: ReliabilitySettings = {
  autoFallbackEnabled: true,
  providerFallbackChain: [],
  fallbackChains: {},
  streamStallTimeoutMs: 25_000,
  streamStallEnabled: true,
  providerTimeoutMs: {},
  structuredRepairMaxAttempts: 1,
};

export const ReliabilitySettingsSchema = z.object({
  autoFallbackEnabled: z.boolean().default(true),
  providerFallbackChain: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  fallbackChains: z.record(z.string(), z.array(z.string().trim().min(1).max(200)).max(20)).default({}),
  streamStallTimeoutMs: z.number().int().min(5_000).max(120_000).default(25_000),
  streamStallEnabled: z.boolean().default(true),
  providerTimeoutMs: z.record(z.string(), z.number().int().min(5_000).max(300_000)).default({}),
  structuredRepairMaxAttempts: z.number().int().min(0).max(2).default(1),
});

export const ReliabilitySettingsPatchSchema = z.object({
  autoFallbackEnabled: z.boolean().optional(),
  providerFallbackChain: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  fallbackChains: z.record(z.string(), z.array(z.string().trim().min(1).max(200)).max(20)).optional(),
  streamStallTimeoutMs: z.number().int().min(5_000).max(120_000).optional(),
  streamStallEnabled: z.boolean().optional(),
  providerTimeoutMs: z.record(z.string(), z.number().int().min(5_000).max(300_000)).optional(),
  structuredRepairMaxAttempts: z.number().int().min(0).max(2).optional(),
});

function dedupeModelIds(ids: readonly string[] | undefined): string[] {
  if (!Array.isArray(ids)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

let reliabilityReadWarned = false;

export function getReliabilitySettings(): ReliabilitySettings {
  try {
    const autoFallback = getAppSetting<boolean>(RELIABILITY_SETTING_KEYS.autoFallbackEnabled);
    const defaultChain = getAppSetting<string[]>(RELIABILITY_SETTING_KEYS.providerFallbackChain);
    const chainsMap = getAppSetting<Record<string, string[]>>(RELIABILITY_SETTING_KEYS.fallbackChains);
    const stallMs = getAppSetting<number>(RELIABILITY_SETTING_KEYS.streamStallTimeoutMs);
    const stallEnabled = getAppSetting<boolean>(RELIABILITY_SETTING_KEYS.streamStallEnabled);
    const timeoutMap = getAppSetting<Record<string, number>>(RELIABILITY_SETTING_KEYS.providerTimeoutMs);
    const repairAttempts = getAppSetting<number>(RELIABILITY_SETTING_KEYS.structuredRepairMaxAttempts);

    const normalizedMap: Record<string, string[]> = {};
    if (chainsMap && typeof chainsMap === 'object') {
      for (const [key, list] of Object.entries(chainsMap)) {
        const cleaned = dedupeModelIds(list);
        if (cleaned.length > 0) normalizedMap[key] = cleaned;
      }
    }
    const normalizedDefault = dedupeModelIds(
      Array.isArray(defaultChain) && defaultChain.length > 0
        ? defaultChain
        : normalizedMap.default,
    );
    if (normalizedDefault.length > 0 && !normalizedMap.default) {
      normalizedMap.default = normalizedDefault;
    }

    const parsed = ReliabilitySettingsSchema.safeParse({
      autoFallbackEnabled:
        typeof autoFallback === 'boolean' ? autoFallback : DEFAULT_RELIABILITY_SETTINGS.autoFallbackEnabled,
      providerFallbackChain: normalizedDefault,
      fallbackChains: normalizedMap,
      streamStallTimeoutMs:
        typeof stallMs === 'number' && Number.isFinite(stallMs)
          ? Math.min(120_000, Math.max(5_000, Math.round(stallMs)))
          : DEFAULT_RELIABILITY_SETTINGS.streamStallTimeoutMs,
      streamStallEnabled:
        typeof stallEnabled === 'boolean' ? stallEnabled : DEFAULT_RELIABILITY_SETTINGS.streamStallEnabled,
      providerTimeoutMs:
        timeoutMap && typeof timeoutMap === 'object' ? timeoutMap : DEFAULT_RELIABILITY_SETTINGS.providerTimeoutMs,
      structuredRepairMaxAttempts:
        typeof repairAttempts === 'number' && Number.isFinite(repairAttempts)
          ? Math.min(2, Math.max(0, Math.round(repairAttempts)))
          : DEFAULT_RELIABILITY_SETTINGS.structuredRepairMaxAttempts,
    });

    if (parsed.success) {
      return parsed.data;
    }
    return { ...DEFAULT_RELIABILITY_SETTINGS };
  } catch (err) {
    if (!reliabilityReadWarned) {
      reliabilityReadWarned = true;
      console.warn(
        '[reliability] Using default reliability settings (app_settings unavailable):',
        err instanceof Error ? err.message : String(err),
      );
    }
    return { ...DEFAULT_RELIABILITY_SETTINGS };
  }
}

export function updateReliabilitySettings(
  patch: Partial<ReliabilitySettings>,
): ReliabilitySettings {
  const validatedPatch = ReliabilitySettingsPatchSchema.parse(patch);
  const current = getReliabilitySettings();

  const nextFallbackChains: Record<string, string[]> = { ...current.fallbackChains };
  if (validatedPatch.fallbackChains !== undefined) {
    for (const k of Object.keys(nextFallbackChains)) {
      delete nextFallbackChains[k];
    }
    for (const [key, list] of Object.entries(validatedPatch.fallbackChains)) {
      const cleaned = dedupeModelIds(list);
      if (cleaned.length > 0) nextFallbackChains[key] = cleaned;
    }
  }

  const nextDefaultChain =
    validatedPatch.providerFallbackChain !== undefined
      ? dedupeModelIds(validatedPatch.providerFallbackChain)
      : validatedPatch.fallbackChains !== undefined
        ? dedupeModelIds(nextFallbackChains.default ?? [])
        : current.providerFallbackChain;

  if (nextDefaultChain.length > 0) {
    nextFallbackChains.default = nextDefaultChain;
  } else {
    delete nextFallbackChains.default;
  }

  const next: ReliabilitySettings = ReliabilitySettingsSchema.parse({
    autoFallbackEnabled: validatedPatch.autoFallbackEnabled ?? current.autoFallbackEnabled,
    providerFallbackChain: nextDefaultChain,
    fallbackChains: nextFallbackChains,
    streamStallTimeoutMs: validatedPatch.streamStallTimeoutMs ?? current.streamStallTimeoutMs,
    streamStallEnabled: validatedPatch.streamStallEnabled ?? current.streamStallEnabled,
    providerTimeoutMs:
      validatedPatch.providerTimeoutMs !== undefined
        ? validatedPatch.providerTimeoutMs
        : current.providerTimeoutMs,
    structuredRepairMaxAttempts:
      validatedPatch.structuredRepairMaxAttempts ?? current.structuredRepairMaxAttempts,
  });

  setAppSetting(RELIABILITY_SETTING_KEYS.autoFallbackEnabled, next.autoFallbackEnabled);
  setAppSetting(RELIABILITY_SETTING_KEYS.providerFallbackChain, next.providerFallbackChain);
  setAppSetting(RELIABILITY_SETTING_KEYS.fallbackChains, next.fallbackChains);
  setAppSetting(RELIABILITY_SETTING_KEYS.streamStallTimeoutMs, next.streamStallTimeoutMs);
  setAppSetting(RELIABILITY_SETTING_KEYS.streamStallEnabled, next.streamStallEnabled);
  setAppSetting(RELIABILITY_SETTING_KEYS.providerTimeoutMs, next.providerTimeoutMs);
  setAppSetting(RELIABILITY_SETTING_KEYS.structuredRepairMaxAttempts, next.structuredRepairMaxAttempts);
  reliabilityReadWarned = false;
  return next;
}

/**
 * Resolves explicit ordered fallback models configured by the user for `primaryModel`.
 * Checks: exact model key -> provider key -> `default` / `providerFallbackChain`.
 */
export function resolveConfiguredFallbackChain(
  primaryModel: string,
  settings?: ReliabilitySettings,
  explicitOverride?: string[],
): string[] {
  if (Array.isArray(explicitOverride) && explicitOverride.length > 0) {
    return dedupeModelIds(explicitOverride).filter((id) => id !== primaryModel);
  }
  const effective = settings ?? getReliabilitySettings();
  if (!effective.autoFallbackEnabled) return [];
  const provider = getProviderFromModelId(primaryModel);
  const candidates = [
    ...(effective.fallbackChains[primaryModel] ?? []),
    ...(effective.fallbackChains[provider] ?? []),
    ...(effective.fallbackChains.default ?? []),
    ...(effective.providerFallbackChain ?? []),
  ];
  return dedupeModelIds(candidates).filter((id) => id !== primaryModel);
}

export function resolveEffectiveTimeoutMs(
  provider: LlmProviderId,
  overrideMs?: number,
  isSubAgent?: boolean,
  settings?: ReliabilitySettings,
): number {
  if (typeof overrideMs === 'number' && Number.isFinite(overrideMs) && overrideMs > 0) {
    return Math.max(50, Math.round(overrideMs));
  }
  const effective = settings ?? getReliabilitySettings();
  const perProvider = effective.providerTimeoutMs?.[provider];
  if (typeof perProvider === 'number' && Number.isFinite(perProvider) && perProvider >= 5_000) {
    return Math.min(300_000, Math.round(perProvider));
  }
  return isSubAgent ? 45_000 : 90_000;
}

/**
 * Returns the effective inter-chunk idle timeout (ms), or `null` when stall detection is disabled.
 * Explicit per-call overrides allow low values (e.g., 50ms) for deterministic unit tests.
 */
export function resolveEffectiveStreamStallTimeoutMs(
  overrideMs?: number | null,
  settings?: ReliabilitySettings,
): number | null {
  if (overrideMs === null || overrideMs === 0) return null;
  if (typeof overrideMs === 'number' && Number.isFinite(overrideMs) && overrideMs > 0) {
    return Math.max(25, Math.round(overrideMs));
  }
  const effective = settings ?? getReliabilitySettings();
  if (!effective.streamStallEnabled) return null;
  return Math.min(120_000, Math.max(5_000, Math.round(effective.streamStallTimeoutMs)));
}

// ---------------------------------------------------------------------------
// Error Normalization, Retry-After Parsing & User-Actionable Messages
// ---------------------------------------------------------------------------

export class ProviderHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | null;
  readonly provider: LlmProviderId;
  readonly errorCode: ProviderErrorCode;

  constructor(params: {
    message: string;
    status: number;
    provider: LlmProviderId;
    retryAfterMs?: number | null;
    errorCode?: ProviderErrorCode;
  }) {
    super(params.message);
    this.name = 'ProviderHttpError';
    this.status = params.status;
    this.provider = params.provider;
    this.retryAfterMs =
      typeof params.retryAfterMs === 'number' && Number.isFinite(params.retryAfterMs) && params.retryAfterMs > 0
        ? Math.round(params.retryAfterMs)
        : null;
    this.errorCode = params.errorCode ?? classifyProviderErrorCode(this);
  }
}

export class ProviderReliabilityError extends Error {
  readonly code: ProviderErrorCode;
  readonly fixHint: string;
  readonly provider?: LlmProviderId;
  readonly model?: string;
  readonly attempts: RetryAttemptSummary[];
  readonly originalError: unknown;

  constructor(params: {
    code: ProviderErrorCode;
    message: string;
    fixHint: string;
    provider?: LlmProviderId;
    model?: string;
    attempts?: RetryAttemptSummary[];
    originalError?: unknown;
  }) {
    super(params.message);
    this.name = 'ProviderReliabilityError';
    this.code = params.code;
    this.fixHint = params.fixHint;
    this.provider = params.provider;
    this.model = params.model;
    this.attempts = params.attempts ?? [];
    this.originalError = params.originalError;
  }
}

export function parseRetryAfterHeaderMs(
  headers: Headers | Record<string, string | null | undefined>,
  nowMs = Date.now(),
): number | null {
  const get = (name: string): string | null => {
    if (typeof (headers as Headers).get === 'function') {
      return (headers as Headers).get(name);
    }
    const rec = headers as Record<string, string | null | undefined>;
    const found = Object.entries(rec).find(([k]) => k.toLowerCase() === name.toLowerCase());
    return found?.[1] ?? null;
  };
  const retryAfterMsRaw = get('retry-after-ms');
  if (retryAfterMsRaw !== null) {
    const parsedMs = Number(retryAfterMsRaw.trim());
    if (Number.isFinite(parsedMs) && parsedMs > 0) {
      return Math.min(120_000, Math.round(parsedMs));
    }
  }
  const retryAfterRaw = get('retry-after');
  const fromHelper = parseDurationOrResetMs(retryAfterRaw, nowMs);
  if (fromHelper !== null) return fromHelper;
  if (retryAfterRaw !== null) {
    const parsedDate = Date.parse(retryAfterRaw.trim());
    if (Number.isFinite(parsedDate)) {
      const deltaMs = parsedDate - nowMs;
      if (deltaMs > 0) return Math.min(120_000, Math.round(deltaMs));
    }
  }
  return null;
}

export function extractRetryAfterMsFromError(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const rec = err as { retryAfterMs?: unknown; originalError?: unknown };
  if (typeof rec.retryAfterMs === 'number' && Number.isFinite(rec.retryAfterMs) && rec.retryAfterMs > 0) {
    return Math.round(rec.retryAfterMs);
  }
  if (rec.originalError && rec.originalError !== err) {
    return extractRetryAfterMsFromError(rec.originalError);
  }
  return null;
}

export function classifyProviderErrorCode(err: unknown): ProviderErrorCode {
  if (err instanceof ProviderReliabilityError) return err.code;
  if (err instanceof CircuitBreakerOpenError) return 'PROVIDER_CIRCUIT_OPEN';
  if (err instanceof StreamStallError) return 'PROVIDER_STREAM_STALL';

  const msg = err instanceof Error ? err.message : String(err ?? '');
  const status =
    err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : undefined;

  if (/err_air_gap_violation|air-gap/i.test(msg)) return 'AIR_GAP_BLOCKED';
  if (/structured output validation failed/i.test(msg)) return 'STRUCTURED_OUTPUT_INVALID';
  if (status === 401 || status === 403 || /\b(401|403)\b|invalid api key|unauthorized|permission_denied/i.test(msg)) {
    return 'PROVIDER_AUTH';
  }
  if (status === 402 || /\b402\b|insufficient_quota|billing details|paid tier|free tier/i.test(msg)) {
    return 'PROVIDER_QUOTA';
  }
  if (status === 429 || /\b429\b|too many requests|resource_exhausted|rate[ _-]?limit/i.test(msg)) {
    return 'PROVIDER_RATE_LIMIT';
  }
  if (status === 413 || /context_length_exceeded|maximum context length|prompt is too long|token limit/i.test(msg)) {
    return 'PROVIDER_CONTEXT_OVERFLOW';
  }
  if (classifyCircuitFailure(err) === 'stall') return 'PROVIDER_STREAM_STALL';
  if (classifyCircuitFailure(err) === 'timeout') return 'PROVIDER_TIMEOUT';
  if (/ollama|lmstudio|127\.0\.0\.1:11434|localhost:11434|127\.0\.0\.1:1234/i.test(msg) && /econnrefused|fetch failed|not reachable/i.test(msg)) {
    return 'PROVIDER_UNREACHABLE_LOCAL';
  }
  if (classifyCircuitFailure(err) === 'network') return 'PROVIDER_NETWORK';
  if (classifyCircuitFailure(err) === 'server_5xx') return 'PROVIDER_SERVER_ERROR';
  return 'ALL_PROVIDERS_FAILED';
}

export function getFixHintForErrorCode(code: ProviderErrorCode, provider?: LlmProviderId): string {
  const label = provider ? getProviderKeyDefinition(provider).name : 'provider';
  switch (code) {
    case 'PROVIDER_AUTH':
      return `Verify or rotate your ${label} API key in Settings > Providers.`;
    case 'PROVIDER_QUOTA':
      return `Check billing/credits for ${label} or add a fallback model in Settings > Providers > Health & Fallbacks.`;
    case 'PROVIDER_RATE_LIMIT':
      return `Wait briefly, lower RPM/concurrency in Settings > Providers > Rate Limits, or configure a fallback model.`;
    case 'PROVIDER_CIRCUIT_OPEN':
      return `${label} circuit breaker is open to avoid cascading failures. Wait for cooldown or switch to a configured fallback model.`;
    case 'PROVIDER_STREAM_STALL':
      return `${label} stopped emitting stream chunks. Check connection, raise stream-stall timeout, or add a fallback model.`;
    case 'PROVIDER_TIMEOUT':
      return `${label} exceeded its timeout. Retry, reduce prompt size, or increase timeout in Settings > Providers.`;
    case 'PROVIDER_UNREACHABLE_LOCAL':
      return `Start your local runtime (Ollama / LM Studio) and verify its endpoint URL in Settings > Providers.`;
    case 'PROVIDER_NETWORK':
      return `Check network connectivity, DNS, or proxy settings for ${label}.`;
    case 'PROVIDER_SERVER_ERROR':
      return `${label} experienced a server outage (HTTP 5xx). Retry shortly or rely on a fallback provider.`;
    case 'PROVIDER_CONTEXT_OVERFLOW':
      return `Compact the conversation or switch to a model with a larger context window.`;
    case 'AIR_GAP_BLOCKED':
      return `Air-Gap mode is active. Use a local loopback model (Ollama / LM Studio) or disable Air-Gap mode.`;
    case 'STRUCTURED_OUTPUT_INVALID':
      return `Retry with a stronger JSON-capable model or inspect validation issues.`;
    case 'ALL_PROVIDERS_FAILED':
    default:
      return `Inspect configured keys and fallback chain in Settings > Providers > Health & Fallbacks.`;
  }
}

export function formatActionableProviderError(
  err: unknown,
  context?: { provider?: LlmProviderId; model?: string; attempts?: RetryAttemptSummary[] },
): { code: ProviderErrorCode; message: string; fixHint: string; attempts: RetryAttemptSummary[] } {
  const code = classifyProviderErrorCode(err);
  const rawMsg = err instanceof Error ? err.message : String(err ?? 'Unknown provider error.');
  const fixHint = getFixHintForErrorCode(code, context?.provider);
  const attempts =
    context?.attempts ?? (err instanceof ProviderReliabilityError ? err.attempts : []);
  const targetLabel = context?.model
    ? `${context.model}`
    : context?.provider
      ? getProviderKeyDefinition(context.provider).name
      : '';
  const baseMessage =
    attempts.length > 1
      ? `All ${attempts.length} provider attempt(s) failed${targetLabel ? ` starting from ${targetLabel}` : ''}: ${rawMsg}`
      : rawMsg;
  const fullMessage = baseMessage.includes(fixHint) ? baseMessage : `${baseMessage} Next step: ${fixHint}`;
  return { code, message: fullMessage, fixHint, attempts };
}

// ---------------------------------------------------------------------------
// Rolling Provider Latency & Outcome Telemetry (bounded ring buffer)
// ---------------------------------------------------------------------------

interface TelemetrySample {
  durationMs: number;
  ok: boolean;
  tsMs: number;
  failureKind?: CircuitFailureKind;
  error?: string;
}

export interface ProviderTelemetrySnapshot {
  provider: LlmProviderId;
  sampleCount: number;
  successCount: number;
  failureCount: number;
  successRate: number;
  errorRate: number;
  p50LatencyMs?: number;
  p95LatencyMs?: number;
  lastLatencyMs?: number;
  lastSuccessAt?: string;
  lastError?: string;
  lastErrorAt?: string;
  lastFailureKind?: CircuitFailureKind;
}

const DEFAULT_MAX_SAMPLES = 200;

function computePercentile(sorted: number[], p: number): number | undefined {
  if (sorted.length === 0) return undefined;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]);
}

export class ProviderTelemetryTracker {
  private readonly maxSamples: number;
  private readonly samplesByProvider = new Map<LlmProviderId, TelemetrySample[]>();
  private readonly totalsByProvider = new Map<
    LlmProviderId,
    { lastSuccessAtMs?: number; lastErrorAtMs?: number; lastError?: string; lastFailureKind?: CircuitFailureKind; lastLatencyMs?: number }
  >();

  constructor(maxSamples = DEFAULT_MAX_SAMPLES) {
    this.maxSamples = Math.max(10, Math.floor(maxSamples));
  }

  public record(
    provider: LlmProviderId,
    outcome: {
      durationMs: number;
      ok: boolean;
      failureKind?: CircuitFailureKind | null;
      error?: string;
      nowMs?: number;
    },
  ): void {
    const nowMs = outcome.nowMs ?? Date.now();
    const durationMs = Math.max(0, Math.round(Number.isFinite(outcome.durationMs) ? outcome.durationMs : 0));
    let ring = this.samplesByProvider.get(provider);
    if (!ring) {
      ring = [];
      this.samplesByProvider.set(provider, ring);
    }
    ring.push({
      durationMs,
      ok: outcome.ok,
      tsMs: nowMs,
      ...(outcome.failureKind ? { failureKind: outcome.failureKind } : {}),
      ...(outcome.error ? { error: outcome.error.slice(0, 240) } : {}),
    });
    if (ring.length > this.maxSamples) {
      ring.splice(0, ring.length - this.maxSamples);
    }

    const meta = this.totalsByProvider.get(provider) ?? {};
    meta.lastLatencyMs = durationMs;
    if (outcome.ok) {
      meta.lastSuccessAtMs = nowMs;
    } else {
      meta.lastErrorAtMs = nowMs;
      if (outcome.error) meta.lastError = outcome.error.slice(0, 240);
      if (outcome.failureKind) meta.lastFailureKind = outcome.failureKind;
    }
    this.totalsByProvider.set(provider, meta);
  }

  public getSnapshot(provider: LlmProviderId): ProviderTelemetrySnapshot {
    const ring = this.samplesByProvider.get(provider) ?? [];
    const meta = this.totalsByProvider.get(provider);
    const sampleCount = ring.length;
    let successCount = 0;
    const latencies: number[] = [];
    for (const s of ring) {
      if (s.ok) successCount += 1;
      if (s.durationMs > 0 || s.ok) {
        latencies.push(s.durationMs);
      }
    }
    const failureCount = sampleCount - successCount;
    const successRate = sampleCount > 0 ? Math.round((successCount / sampleCount) * 1000) / 1000 : 1;
    const errorRate = sampleCount > 0 ? Math.round((failureCount / sampleCount) * 1000) / 1000 : 0;
    latencies.sort((a, b) => a - b);

    return {
      provider,
      sampleCount,
      successCount,
      failureCount,
      successRate,
      errorRate,
      ...(latencies.length > 0
        ? {
            p50LatencyMs: computePercentile(latencies, 50),
            p95LatencyMs: computePercentile(latencies, 95),
          }
        : {}),
      ...(meta?.lastLatencyMs !== undefined ? { lastLatencyMs: meta.lastLatencyMs } : {}),
      ...(meta?.lastSuccessAtMs ? { lastSuccessAt: new Date(meta.lastSuccessAtMs).toISOString() } : {}),
      ...(meta?.lastError ? { lastError: meta.lastError } : {}),
      ...(meta?.lastErrorAtMs ? { lastErrorAt: new Date(meta.lastErrorAtMs).toISOString() } : {}),
      ...(meta?.lastFailureKind ? { lastFailureKind: meta.lastFailureKind } : {}),
    };
  }

  public reset(provider?: LlmProviderId): void {
    if (provider) {
      this.samplesByProvider.delete(provider);
      this.totalsByProvider.delete(provider);
    } else {
      this.samplesByProvider.clear();
      this.totalsByProvider.clear();
    }
  }
}

export const providerTelemetry = new ProviderTelemetryTracker();

// ---------------------------------------------------------------------------
// Live Health Report & Opt-in Air-Gap-Aware Active Probe
// ---------------------------------------------------------------------------

export function buildProviderHealthReport(
  models: ModelCatalogEntry[],
  deps: {
    getSchedulerSnapshot: (id: LlmProviderId, nowMs: number) => {
      rpmLimit: number;
      rpmUsed: number;
      remainingRpm: number;
      inFlight: number;
      concurrencyLimit: number;
      cooldownUntilMs: number | null;
      lastLatencyMs?: number;
      lastError?: string;
    };
    circuitBreaker?: ProviderCircuitBreaker;
    telemetry?: ProviderTelemetryTracker;
    settings?: ReliabilitySettings;
    nowMs?: number;
  },
): ProviderHealthReport {
  const nowMs = deps.nowMs ?? Date.now();
  const cb = deps.circuitBreaker ?? providerCircuitBreaker;
  const telemetry = deps.telemetry ?? providerTelemetry;
  const settings = deps.settings ?? getReliabilitySettings();
  const airGapEnabled = isAirGapEnabled();

  const providers: ProviderHealthEntry[] = LLM_PROVIDER_IDS.map((id) => {
    const def = getProviderKeyDefinition(id);
    const baseUrl = getResolvedProviderBaseUrl(id);
    const configured = isProviderConfiguredInStore(id);
    const rateSnap = deps.getSchedulerSnapshot(id, nowMs);
    const cbSnap = cb.getSnapshot(id, nowMs);
    const telSnap = telemetry.getSnapshot(id);
    const modelCount = models.filter((m) => (m.provider ?? getProviderFromModelId(m.id)) === id).length;

    const status: ProviderHealthEntry['status'] = !configured
      ? 'unconfigured'
      : cbSnap.state === 'OPEN'
        ? 'circuit_open'
        : rateSnap.cooldownUntilMs && rateSnap.cooldownUntilMs > nowMs
          ? 'cooldown'
          : telSnap.sampleCount > 0 && telSnap.errorRate >= 0.5
            ? 'degraded'
            : cbSnap.state === 'HALF_OPEN' || Boolean(rateSnap.lastError)
              ? 'degraded'
              : def.isLocal && modelCount === 0
                ? 'unconfigured'
                : 'healthy';

    const activeChain =
      settings.fallbackChains[id] ??
      settings.fallbackChains.default ??
      settings.providerFallbackChain;

    return {
      id,
      name: def.name,
      configured,
      isLocal: Boolean(def.isLocal),
      ...(baseUrl ? { baseUrl } : {}),
      modelCount,
      status,
      circuitState: cbSnap.state,
      consecutiveFailures: cbSnap.consecutiveFailures,
      openedUntilMs: cbSnap.openedUntilMs,
      ...(cbSnap.lastFailureKind ? { lastFailureKind: cbSnap.lastFailureKind } : {}),
      failuresByKind: cbSnap.failuresByKind,
      sampleCount: telSnap.sampleCount,
      successRate: telSnap.successRate,
      errorRate: telSnap.errorRate,
      ...(telSnap.p50LatencyMs !== undefined ? { p50LatencyMs: telSnap.p50LatencyMs } : {}),
      ...(telSnap.p95LatencyMs !== undefined ? { p95LatencyMs: telSnap.p95LatencyMs } : {}),
      ...(telSnap.lastLatencyMs !== undefined
        ? { lastLatencyMs: telSnap.lastLatencyMs }
        : rateSnap.lastLatencyMs !== undefined
          ? { lastLatencyMs: rateSnap.lastLatencyMs }
          : {}),
      ...(telSnap.lastError || cbSnap.lastError || rateSnap.lastError
        ? { lastError: telSnap.lastError ?? cbSnap.lastError ?? rateSnap.lastError }
        : {}),
      ...(telSnap.lastErrorAt
        ? { lastErrorAt: telSnap.lastErrorAt }
        : cbSnap.lastFailureAtMs
          ? { lastErrorAt: new Date(cbSnap.lastFailureAtMs).toISOString() }
          : {}),
      ...(telSnap.lastSuccessAt ? { lastSuccessAt: telSnap.lastSuccessAt } : {}),
      rpmUsed: rateSnap.rpmUsed,
      rpmLimit: rateSnap.rpmLimit,
      inFlight: rateSnap.inFlight,
      concurrencyLimit: rateSnap.concurrencyLimit,
      cooldownUntil: rateSnap.cooldownUntilMs ? new Date(rateSnap.cooldownUntilMs).toISOString() : undefined,
      activeFallbackChain: activeChain,
      effectiveTimeoutMs: resolveEffectiveTimeoutMs(id, undefined, false, settings),
    };
  });

  return {
    generatedAt: new Date(nowMs).toISOString(),
    airGapEnabled,
    settings,
    providers,
  };
}

function isProviderLoopback(id: LlmProviderId): boolean {
  const baseUrl = getResolvedProviderBaseUrl(id);
  if (!baseUrl) {
    return id === 'ollama' || id === 'lmstudio';
  }
  try {
    const parsed = new URL(baseUrl);
    return isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

export async function probeProvidersHealth(params: {
  providerIds?: LlmProviderId[];
  testConnection: (providerId: LlmProviderId) => Promise<{ ok: boolean; latencyMs: number; message: string }>;
  circuitBreaker?: ProviderCircuitBreaker;
  telemetry?: ProviderTelemetryTracker;
}): Promise<ProviderProbeResult[]> {
  const cb = params.circuitBreaker ?? providerCircuitBreaker;
  const telemetry = params.telemetry ?? providerTelemetry;
  const airGap = isAirGapEnabled();
  const targets: LlmProviderId[] =
    params.providerIds && params.providerIds.length > 0
      ? params.providerIds.filter((id): id is LlmProviderId => LLM_PROVIDER_IDS.includes(id))
      : LLM_PROVIDER_IDS.filter((id) => isProviderConfiguredInStore(id));

  const results: ProviderProbeResult[] = [];
  for (const id of targets) {
    const configured = isProviderConfiguredInStore(id);
    if (!configured) {
      results.push({
        providerId: id,
        ok: false,
        skipped: true,
        latencyMs: 0,
        message: `${getProviderKeyDefinition(id).name} is not configured.`,
      });
      continue;
    }

    if (airGap && !isProviderLoopback(id)) {
      results.push({
        providerId: id,
        ok: false,
        skipped: true,
        skippedAirGap: true,
        errorCode: 'AIR_GAP_BLOCKED',
        latencyMs: 0,
        message: `Skipped ${getProviderKeyDefinition(id).name}: Air-Gap mode blocks non-loopback network probes.`,
      });
      continue;
    }

    const startedAt = Date.now();
    try {
      const probe = await params.testConnection(id);
      const latencyMs = probe.latencyMs || Date.now() - startedAt;
      if (probe.ok) {
        cb.recordSuccess(id);
        telemetry.record(id, { durationMs: latencyMs, ok: true });
        results.push({
          providerId: id,
          ok: true,
          latencyMs,
          message: probe.message,
        });
      } else {
        const failureKind = classifyCircuitFailure(new Error(probe.message));
        if (failureKind) {
          cb.recordFailure(id, failureKind, { error: probe.message });
        }
        telemetry.record(id, {
          durationMs: latencyMs,
          ok: false,
          failureKind,
          error: probe.message,
        });
        results.push({
          providerId: id,
          ok: false,
          latencyMs,
          errorCode: classifyProviderErrorCode(new Error(probe.message)),
          message: probe.message,
        });
      }
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      const msg = err instanceof Error ? err.message : String(err);
      const failureKind = classifyCircuitFailure(err);
      if (failureKind) {
        cb.recordFailure(id, failureKind, { error: msg });
      }
      telemetry.record(id, {
        durationMs: latencyMs,
        ok: false,
        failureKind,
        error: msg,
      });
      results.push({
        providerId: id,
        ok: false,
        latencyMs,
        errorCode: classifyProviderErrorCode(err),
        message: msg,
      });
    }
  }

  return results;
}
