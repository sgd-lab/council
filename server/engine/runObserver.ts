import crypto from 'node:crypto';
import type { CircuitBreakerState } from './providerCircuitBreaker';
import {
  getAppSetting,
  hasCouncilSessionInDb,
  insertRunStepTrace,
  listRunStepTraces,
  pruneRunStepTraces,
  setAppSetting,
  type RunStepTraceRecord,
  type RunStepTraceStatus,
} from '../chatsDb';
import { estimateCallCostUsd } from '../costLedger';
import { redactSecrets, redactValue, structuredLogger } from '../structuredLogger';
import type { LlmProviderId } from '../../src/council/types';

export const DEFAULT_TRACE_RETENTION_DAYS = 14;
export const PROMPT_PREVIEW_MAX_CHARS = 2_000;
export const PROMPT_EXTENDED_MAX_CHARS = 8_000;
export const RESPONSE_PREVIEW_MAX_CHARS = 2_000;
export const RESPONSE_EXTENDED_MAX_CHARS = 8_000;
export const ERROR_MESSAGE_MAX_CHARS = 500;

export const SETTING_TRACE_RETENTION_DAYS = 'debug.traceRetentionDays';
export const SETTING_CAPTURE_REDACTED_PROMPTS = 'debug.captureRedactedPrompts';

export interface DebugTraceSettings {
  traceRetentionDays: number;
  captureRedactedPrompts: boolean;
}

export interface RecordRunStepTraceInput {
  id?: string;
  runId: string;
  councilId: string;
  stage: string;
  agentName: string;
  provider: string;
  model: string;
  prompt?: string;
  response?: string;
  promptTokens?: number;
  completionTokens?: number;
  cachedTokens?: number;
  costUsd?: number;
  latencyMs?: number;
  retries?: number;
  status: RunStepTraceStatus;
  errorCode?: string | null;
  errorMessage?: string | null;
  startedAt?: string;
  finishedAt?: string;
  fallbackFromModel?: string | null;
  circuitState?: CircuitBreakerState | string | null;
  cacheHit?: boolean;
  metadata?: Record<string, unknown>;
}

export interface OfflineTraceReplayResult {
  mode: 'offline_trace_replay';
  runId: string;
  totalSteps: number;
  replayedSteps: Array<{
    id: string;
    stage: string;
    agentName: string;
    provider: string;
    model: string;
    status: RunStepTraceStatus;
    responseRedacted: string;
    promptTokens: number;
    completionTokens: number;
    costUsd: number;
    latencyMs: number;
    retries: number;
    startedAt: string;
    finishedAt: string | null;
  }>;
  note: string;
}

export function getDebugTraceSettings(): DebugTraceSettings {
  let traceRetentionDays = DEFAULT_TRACE_RETENTION_DAYS;
  let captureRedactedPrompts = false;
  try {
    const rawDays = getAppSetting<number>(SETTING_TRACE_RETENTION_DAYS);
    if (typeof rawDays === 'number' && Number.isFinite(rawDays)) {
      traceRetentionDays = Math.max(1, Math.min(90, Math.floor(rawDays)));
    }
    const rawCapture = getAppSetting<boolean>(SETTING_CAPTURE_REDACTED_PROMPTS);
    if (typeof rawCapture === 'boolean') {
      captureRedactedPrompts = rawCapture;
    }
  } catch {
    // DB may not be initialized in isolated unit tests; fall back to defaults.
  }
  return { traceRetentionDays, captureRedactedPrompts };
}

export function updateDebugTraceSettings(patch: Partial<DebugTraceSettings>): DebugTraceSettings {
  const current = getDebugTraceSettings();
  const next: DebugTraceSettings = {
    traceRetentionDays:
      typeof patch.traceRetentionDays === 'number' && Number.isFinite(patch.traceRetentionDays)
        ? Math.max(1, Math.min(90, Math.floor(patch.traceRetentionDays)))
        : current.traceRetentionDays,
    captureRedactedPrompts:
      typeof patch.captureRedactedPrompts === 'boolean'
        ? patch.captureRedactedPrompts
        : current.captureRedactedPrompts,
  };
  setAppSetting(SETTING_TRACE_RETENTION_DAYS, next.traceRetentionDays);
  setAppSetting(SETTING_CAPTURE_REDACTED_PROMPTS, next.captureRedactedPrompts);
  return next;
}

export function sanitizeTraceText(text: string | undefined, maxChars: number): string {
  if (!text) return '';
  return redactSecrets(text, maxChars);
}

export function recordRunStepTrace(input: RecordRunStepTraceInput): RunStepTraceRecord {
  const settings = getDebugTraceSettings();
  const rawPrompt = input.prompt ?? '';
  const promptSha256 = rawPrompt
    ? crypto.createHash('sha256').update(rawPrompt, 'utf8').digest('hex')
    : null;
  // Privacy-by-default: omit prompt bodies when debug.captureRedactedPrompts is false; always keep promptSha256.
  const promptRedacted = settings.captureRedactedPrompts
    ? sanitizeTraceText(rawPrompt, PROMPT_EXTENDED_MAX_CHARS)
    : '';
  const responseRedacted = settings.captureRedactedPrompts
    ? sanitizeTraceText(input.response ?? '', RESPONSE_EXTENDED_MAX_CHARS)
    : sanitizeTraceText(input.response ?? '', 240);
  const errorMessage = input.errorMessage
    ? sanitizeTraceText(input.errorMessage, ERROR_MESSAGE_MAX_CHARS)
    : null;

  const promptTokens = Math.max(0, Math.floor(input.promptTokens ?? 0));
  const completionTokens = Math.max(0, Math.floor(input.completionTokens ?? 0));
  const cachedTokens = Math.max(0, Math.floor(input.cachedTokens ?? 0));
  const latencyMs = Math.max(0, Math.round(input.latencyMs ?? 0));
  const retries = Math.max(0, Math.floor(input.retries ?? 0));

  let costUsd = typeof input.costUsd === 'number' && Number.isFinite(input.costUsd)
    ? Math.max(0, input.costUsd)
    : 0;
  if (input.costUsd === undefined && !input.cacheHit && (promptTokens > 0 || completionTokens > 0)) {
    try {
      const est = estimateCallCostUsd({
        provider: input.provider as LlmProviderId,
        model: input.model,
        promptTokens,
        completionTokens,
        cachedTokens,
      });
      costUsd = est.estimatedCostUsd;
    } catch {
      costUsd = 0;
    }
  }

  const now = new Date().toISOString();
  const startedAt = input.startedAt ?? now;
  const finishedAt = input.finishedAt ?? now;
  const metadata: Record<string, unknown> = {
    ...(input.metadata ? (redactValue(input.metadata) as Record<string, unknown>) : {}),
    ...(promptSha256 ? { promptSha256 } : {}),
    ...(input.fallbackFromModel ? { fallbackFromModel: input.fallbackFromModel } : {}),
    ...(input.circuitState ? { circuitState: input.circuitState } : {}),
    ...(input.cacheHit !== undefined ? { cacheHit: Boolean(input.cacheHit) } : {}),
  };

  const trace = insertRunStepTrace({
    id: input.id,
    runId: input.runId,
    councilId: input.councilId,
    stage: input.stage || 'unknown',
    agentName: input.agentName || 'coordinator',
    provider: input.provider || 'unknown',
    model: input.model || 'unknown',
    promptRedacted,
    responseRedacted,
    promptTokens,
    completionTokens,
    cachedTokens,
    costUsd,
    latencyMs,
    retries,
    status: input.status,
    errorCode: input.errorCode ?? null,
    errorMessage,
    startedAt,
    finishedAt,
    metadata,
  });

  const logLevel =
    input.status === 'error'
      ? 'error'
      : retries > 0 || Boolean(input.fallbackFromModel)
        ? 'warn'
        : 'info';
  structuredLogger.log(
    logLevel,
    'run-observer',
    `${input.agentName} ${input.model} ${input.status} in ${latencyMs}ms (tok=${promptTokens + completionTokens}, retries=${retries}, $${costUsd.toFixed(4)})`,
    {
      runId: input.runId,
      councilId: input.councilId,
      stage: input.stage,
      agent: input.agentName,
      meta: {
        provider: input.provider,
        model: input.model,
        status: input.status,
        latencyMs,
        retries,
        cacheHit: Boolean(input.cacheHit),
        fallbackFromModel: input.fallbackFromModel ?? undefined,
        errorCode: input.errorCode ?? undefined,
      },
    },
  );

  return trace;
}

export function recordRunStepTraceSafe(
  input: RecordRunStepTraceInput,
): RunStepTraceRecord | null {
  try {
    if (!input.runId || !input.councilId) return null;
    if (!hasCouncilSessionInDb(input.councilId)) return null;
    return recordRunStepTrace(input);
  } catch (err) {
    structuredLogger.warn('run-observer', `Skipped step trace write: ${err instanceof Error ? err.message : String(err)}`, {
      runId: input.runId,
      councilId: input.councilId,
      stage: input.stage,
    });
    return null;
  }
}

export function pruneExpiredStepTraces(retentionDaysOverride?: number): number {
  try {
    const days = retentionDaysOverride ?? getDebugTraceSettings().traceRetentionDays;
    return pruneRunStepTraces(days);
  } catch {
    return 0;
  }
}

export function buildReplayFromTraces(runId: string): OfflineTraceReplayResult {
  const steps = listRunStepTraces(runId, { limit: 1_000 });
  return {
    mode: 'offline_trace_replay',
    runId,
    totalSteps: steps.length,
    replayedSteps: steps.map((s) => ({
      id: s.id,
      stage: s.stage,
      agentName: s.agentName,
      provider: s.provider,
      model: s.model,
      status: s.status,
      responseRedacted: s.responseRedacted,
      promptTokens: s.promptTokens,
      completionTokens: s.completionTokens,
      costUsd: s.costUsd,
      latencyMs: s.latencyMs,
      retries: s.retries,
      startedAt: s.startedAt,
      finishedAt: s.finishedAt,
    })),
    note: 'Deterministic offline trace replay assembled from redacted run_step_traces records (no live LLM calls issued).',
  };
}
