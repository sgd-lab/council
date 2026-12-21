import { AsyncLocalStorage } from 'node:async_hooks';
import { ThinkingLevel } from '@google/genai';
import type {
  CouncilSession,
  ResearchProviderId,
  ThinkingLevelOption,
} from '../../src/council/types';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import type { LlmTokenUsage } from '../llmProviderClient';
import {
  checkSessionBudgetOrThrow,
  estimateCallCostUsd,
  getSessionUsageSummary,
  recordSessionCacheSaving,
  recordSessionLlmUsage,
  reserveSessionBudget,
  settleSessionBudgetReservation,
} from '../costLedger';

export const DEFAULT_MODEL = 'gemini-4-hydrogen';
export const FAST_MODEL = 'gemini-3.1-flash-lite';

export const ALL_RESEARCH_PROVIDERS: ResearchProviderId[] = [
  'google_search',
  'context_dev',
  'tavily',
  'perplexity',
  'xai',
  'tinyfish',
  'brave',
  'exa',
  'firecrawl',
  'openalex',
  'arxiv',
  'pubmed',
  'crossref',
];

export interface ActiveTelemetryContext {
  session: CouncilSession;
  runId?: string;
  agentName?: string;
  stage?: string;
}

export const activeTelemetryStorage = new AsyncLocalStorage<ActiveTelemetryContext>();

let broadcastSessionCallback: ((session: CouncilSession) => void) | null = null;

export function setTelemetryBroadcastCallback(fn: (session: CouncilSession) => void): void {
  broadcastSessionCallback = fn;
}

export function runWithTelemetryContext<T>(
  ctx: ActiveTelemetryContext,
  fn: () => T,
): T {
  return activeTelemetryStorage.run(ctx, fn);
}

export function hydrateSessionUsage(session: CouncilSession): CouncilSession {
  const summary = getSessionUsageSummary(session.id, session.budgetCapUsd);
  session.usageSummary = summary;
  session.budgetCapUsd = summary.budgetCapUsd;
  return session;
}

export function checkActiveBudgetBeforeLlmCall(explicitSession?: CouncilSession): void {
  const session = explicitSession ?? activeTelemetryStorage.getStore()?.session;
  if (!session) return;
  checkSessionBudgetOrThrow(session.id, session.budgetCapUsd);
}

export function reserveActiveBudgetForLlmCall(params: {
  model: string;
  promptChars: number;
  maxOutputTokens?: number;
  explicitSession?: CouncilSession;
}): { councilId: string; reservationId: string } | null {
  const session = params.explicitSession ?? activeTelemetryStorage.getStore()?.session;
  if (!session) return null;
  const provider = getProviderFromModelId(params.model);
  const promptTokens = Math.max(1, Math.ceil(Math.max(0, params.promptChars) / 4));
  const estOutputTokens = Math.min(2048, Math.max(256, params.maxOutputTokens ?? 1024));
  const { estimatedCostUsd } = estimateCallCostUsd({
    provider,
    model: params.model,
    promptTokens,
    completionTokens: estOutputTokens,
  });
  const res = reserveSessionBudget({
    councilId: session.id,
    estimatedMaxCostUsd: estimatedCostUsd,
    overrideCap: session.budgetCapUsd,
  });
  return { councilId: session.id, reservationId: res.reservationId };
}

export function settleActiveBudgetReservation(
  handle: { councilId: string; reservationId: string } | null | undefined,
): void {
  if (!handle) return;
  settleSessionBudgetReservation(handle.councilId, handle.reservationId);
}

export function recordActiveLlmTelemetry(params: {
  session?: CouncilSession;
  agentName?: string;
  stage?: string;
  idempotencyKey?: string;
  model: string;
  usage?: LlmTokenUsage;
  promptChars?: number;
  completionChars?: number;
  truncated?: boolean;
}): { deduplicated: boolean } {
  const ctx = activeTelemetryStorage.getStore();
  const session = params.session ?? ctx?.session;
  if (!session) return { deduplicated: false };
  const provider = getProviderFromModelId(params.model);
  const { summary, deduplicated } = recordSessionLlmUsage({
    councilId: session.id,
    provider,
    model: params.model,
    agentName: params.agentName ?? ctx?.agentName ?? 'coordinator',
    stage: params.stage ?? ctx?.stage ?? session.orchestrationStage,
    idempotencyKey: params.idempotencyKey,
    usage: params.usage,
    promptChars: params.promptChars,
    completionChars: params.completionChars,
    truncated: params.truncated,
    budgetCapUsd: session.budgetCapUsd,
  });
  session.usageSummary = summary;
  session.budgetCapUsd = summary.budgetCapUsd;
  if (!deduplicated) {
    broadcastSessionCallback?.(session);
  }
  return { deduplicated };
}

export function recordActiveCacheSaving(params: {
  session?: CouncilSession;
  model: string;
  kind: 'exact_response' | 'singleflight_coalesced';
  savedPromptTokens: number;
  savedCompletionTokens: number;
}): { savedUsd: number } {
  const ctx = activeTelemetryStorage.getStore();
  const session = params.session ?? ctx?.session;
  if (!session) return { savedUsd: 0 };
  const provider = getProviderFromModelId(params.model);
  const { savedUsd, summary } = recordSessionCacheSaving({
    councilId: session.id,
    provider,
    model: params.model,
    kind: params.kind,
    savedPromptTokens: params.savedPromptTokens,
    savedCompletionTokens: params.savedCompletionTokens,
    budgetCapUsd: session.budgetCapUsd,
  });
  session.usageSummary = summary;
  session.budgetCapUsd = summary.budgetCapUsd;
  broadcastSessionCallback?.(session);
  return { savedUsd };
}

export function extractHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url.slice(0, 40) || 'source';
  }
}

export function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function formatCurrentUtcDate(): string {
  const now = new Date();
  const human = now.toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return `${human} (${now.toISOString().slice(0, 10)} UTC)`;
}

export function toSdkThinkingLevel(level: ThinkingLevelOption): ThinkingLevel | undefined {
  switch (String(level).toUpperCase()) {
    case 'MINIMAL':
    case 'ULTRA_FAST':
    case 'FAST':
      return ThinkingLevel.MINIMAL;
    case 'LOW':
      return ThinkingLevel.LOW;
    case 'MEDIUM':
      return ThinkingLevel.MEDIUM;
    case 'HIGH':
      return ThinkingLevel.HIGH;
    case 'XHIGH':
    case 'MAX':
      return ThinkingLevel.XHIGH;
    default:
      return undefined;
  }
}
