import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CacheSavingsSummary,
  CostPricingSource,
  CostUsageRecord,
  LlmProviderId,
  SessionUsageSummary,
  UsageBucket,
} from '../src/council/types';
import { stripProviderPrefix } from '../src/council/modelCapabilities';
import type { LlmTokenUsage } from './llmProviderClient';
import { getModelsDevPricing } from './reasoningRegistry';
import { getChatsDbPath, getSessionBudgetCapFromDb } from './chatsDb';
import { atomicWriteFileAsyncWithRetry } from './fsAtomic';
import { atomicWriteFile, getCouncilDir, getWorkspacesRoot, resolveSafeChildPath } from './workspaceStore';

export interface ModelPricingRule {
  pattern: RegExp;
  inputPer1M: number;
  outputPer1M: number;
  cachedInputPer1M: number;
}

export interface CumulativeUsageTotals {
  totalCalls: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
  totalCostUsd: number;
  byProvider: Record<string, UsageBucket>;
  byModel: Record<string, UsageBucket>;
  byAgent: Record<string, UsageBucket>;
  byStage: Record<string, UsageBucket>;
  cacheSavings: CacheSavingsSummary;
  budgetExceededAt?: string;
  updatedAt: string;
}

export interface StoredUsageLedger {
  version: 1;
  councilId: string;
  budgetCapUsd: number | null;
  totals: CumulativeUsageTotals;
  records: CostUsageRecord[];
  /** Maps idempotencyKey -> recorded CostUsageRecord snapshot/id so retries never double-count even past record trimming. */
  seenIdempotencyKeys: Record<string, string>;
  /** Set when usage.json was unreadable/corrupt and recovered fail-safe from backup/DB. */
  corrupted?: boolean;
  corruptBackupPath?: string;
}

export class BudgetExceededError extends Error {
  readonly code = 'BUDGET_EXCEEDED';
  readonly councilId: string;
  readonly budgetCapUsd: number;
  readonly totalCostUsd: number;

  constructor(councilId: string, budgetCapUsd: number, totalCostUsd: number) {
    super(
      `Session budget cap of $${budgetCapUsd.toFixed(4)} exceeded (spent $${totalCostUsd.toFixed(4)}). Execution halted gracefully to prevent additional API spend.`,
    );
    this.name = 'BudgetExceededError';
    this.councilId = councilId;
    this.budgetCapUsd = budgetCapUsd;
    this.totalCostUsd = totalCostUsd;
  }
}

/**
 * USD per 1,000,000 tokens (first match wins).
 * Local providers (ollama, lmstudio) and `:free` endpoints always resolve to $0.
 */
export const MODEL_PRICING_TABLE: readonly ModelPricingRule[] = [
  // Free-tier tagged models
  { pattern: /:free$/i, inputPer1M: 0, outputPer1M: 0, cachedInputPer1M: 0 },

  // Anthropic Claude
  { pattern: /claude-opus-4[-.]5|claude-opus-5/i, inputPer1M: 5.0, outputPer1M: 25.0, cachedInputPer1M: 0.5 },
  { pattern: /claude-opus-4/i, inputPer1M: 15.0, outputPer1M: 75.0, cachedInputPer1M: 1.5 },
  { pattern: /claude-3-opus/i, inputPer1M: 15.0, outputPer1M: 75.0, cachedInputPer1M: 1.5 },
  { pattern: /claude-(?:sonnet-4|3[-.]7-sonnet|3[-.]5-sonnet)/i, inputPer1M: 3.0, outputPer1M: 15.0, cachedInputPer1M: 0.3 },
  { pattern: /claude-haiku-4[-.]5/i, inputPer1M: 1.0, outputPer1M: 5.0, cachedInputPer1M: 0.1 },
  { pattern: /claude-3[-.]5-haiku/i, inputPer1M: 0.8, outputPer1M: 4.0, cachedInputPer1M: 0.08 },
  { pattern: /claude-3-haiku/i, inputPer1M: 0.25, outputPer1M: 1.25, cachedInputPer1M: 0.03 },

  // OpenAI
  { pattern: /gpt-5-nano/i, inputPer1M: 0.05, outputPer1M: 0.4, cachedInputPer1M: 0.005 },
  { pattern: /gpt-5-mini/i, inputPer1M: 0.25, outputPer1M: 2.0, cachedInputPer1M: 0.025 },
  { pattern: /gpt-5/i, inputPer1M: 1.25, outputPer1M: 10.0, cachedInputPer1M: 0.125 },
  { pattern: /gpt-4\.1-nano/i, inputPer1M: 0.1, outputPer1M: 0.4, cachedInputPer1M: 0.025 },
  { pattern: /gpt-4\.1-mini/i, inputPer1M: 0.4, outputPer1M: 1.6, cachedInputPer1M: 0.1 },
  { pattern: /gpt-4\.1/i, inputPer1M: 2.0, outputPer1M: 8.0, cachedInputPer1M: 0.5 },
  { pattern: /gpt-4o-mini/i, inputPer1M: 0.15, outputPer1M: 0.6, cachedInputPer1M: 0.075 },
  { pattern: /gpt-4o/i, inputPer1M: 2.5, outputPer1M: 10.0, cachedInputPer1M: 1.25 },
  { pattern: /\bo4-mini\b|\bo3-mini\b/i, inputPer1M: 1.1, outputPer1M: 4.4, cachedInputPer1M: 0.275 },
  { pattern: /\bo3\b/i, inputPer1M: 2.0, outputPer1M: 8.0, cachedInputPer1M: 0.5 },
  { pattern: /\bo1-mini\b/i, inputPer1M: 1.1, outputPer1M: 4.4, cachedInputPer1M: 0.55 },
  { pattern: /\bo1\b/i, inputPer1M: 15.0, outputPer1M: 60.0, cachedInputPer1M: 7.5 },
  { pattern: /text-embedding-3-small/i, inputPer1M: 0.02, outputPer1M: 0, cachedInputPer1M: 0 },
  { pattern: /text-embedding-3-large/i, inputPer1M: 0.13, outputPer1M: 0, cachedInputPer1M: 0 },

  // Google Gemini
  { pattern: /gemini-4-(?:carbon|neon|argon)/i, inputPer1M: 1.25, outputPer1M: 10.0, cachedInputPer1M: 0.3125 },
  { pattern: /gemini-4-hydrogen/i, inputPer1M: 0.3, outputPer1M: 2.5, cachedInputPer1M: 0.075 },
  { pattern: /gemini-(?:3\.5|3\.1|3|2\.5)-pro/i, inputPer1M: 1.25, outputPer1M: 10.0, cachedInputPer1M: 0.3125 },
  { pattern: /gemini-(?:3\.1|3|2\.5)-flash-lite/i, inputPer1M: 0.1, outputPer1M: 0.4, cachedInputPer1M: 0.025 },
  { pattern: /gemini-(?:3\.1|3|2\.5)-flash/i, inputPer1M: 0.3, outputPer1M: 2.5, cachedInputPer1M: 0.075 },
  { pattern: /gemini-embedding|text-embedding-004/i, inputPer1M: 0.15, outputPer1M: 0, cachedInputPer1M: 0 },

  // DeepSeek, Qwen, SubQ, Llama, Mistral
  { pattern: /deepseek-r1|deepseek-reasoner/i, inputPer1M: 0.55, outputPer1M: 2.19, cachedInputPer1M: 0.14 },
  { pattern: /deepseek-(?:v3|chat)/i, inputPer1M: 0.27, outputPer1M: 1.1, cachedInputPer1M: 0.07 },
  { pattern: /subq-savant/i, inputPer1M: 1.5, outputPer1M: 6.0, cachedInputPer1M: 0.375 },
  { pattern: /subq-snap/i, inputPer1M: 0.25, outputPer1M: 1.0, cachedInputPer1M: 0.06 },
  { pattern: /qwen/i, inputPer1M: 0.3, outputPer1M: 1.2, cachedInputPer1M: 0.075 },
  { pattern: /llama/i, inputPer1M: 0.2, outputPer1M: 0.6, cachedInputPer1M: 0.05 },
  { pattern: /mistral/i, inputPer1M: 0.25, outputPer1M: 0.75, cachedInputPer1M: 0.06 },
];

const FALLBACK_UNKNOWN_PRICING = {
  inputPer1M: 0.5,
  outputPer1M: 1.5,
  cachedInputPer1M: 0.125,
};

const MAX_RECENT_RECORDS = 50;
const MAX_PERSISTED_RECORDS = 1000;
export const MAX_SEEN_IDEMPOTENCY_KEYS = 5_000;
const PERSIST_DEBOUNCE_MS = 200;

export interface CouncilUsageSummary {
  totalCostUsd: number;
  totalTokens: number;
  budgetCapUsd: number | null;
}

export const MAX_LEDGER_CACHE_ENTRIES = 32;
export const MAX_USAGE_SUMMARY_CACHE_ENTRIES = 5_000;
const USAGE_SUMMARY_REVALIDATE_MS = 30_000;
let rootDirOverrideForTests: string | null = null;
const ledgerCache = new Map<string, StoredUsageLedger>();
const pendingEvictedLedgers = new Map<string, StoredUsageLedger>();

interface CachedUsageSummaryEntry {
  summary: CouncilUsageSummary;
  filePath: string;
  mtimeMs: number;
  size: number;
  checkedAtMs: number;
}
const usageSummaryCache = new Map<string, CachedUsageSummaryEntry>();
let lastUsageSummaryRoot: string | null = null;

function syncUsageSummaryCacheRoot(): void {
  const activeRoot = rootDirOverrideForTests ?? getWorkspacesRoot();
  if (lastUsageSummaryRoot !== activeRoot) {
    usageSummaryCache.clear();
    lastUsageSummaryRoot = activeRoot;
  }
}

function setUsageSummaryCacheEntry(
  councilId: string,
  summary: CouncilUsageSummary,
  filePath: string,
  mtimeMs: number,
  size: number,
  nowMs = Date.now(),
): void {
  syncUsageSummaryCacheRoot();
  usageSummaryCache.delete(councilId);
  usageSummaryCache.set(councilId, {
    summary: {
      totalCostUsd: roundUsd(summary.totalCostUsd),
      totalTokens: Math.max(0, Math.floor(summary.totalTokens)),
      budgetCapUsd: normalizeBudgetCapUsd(summary.budgetCapUsd),
    },
    filePath,
    mtimeMs,
    size,
    checkedAtMs: nowMs,
  });
  while (usageSummaryCache.size > MAX_USAGE_SUMMARY_CACHE_ENTRIES) {
    const oldestKey = usageSummaryCache.keys().next().value;
    if (!oldestKey) break;
    usageSummaryCache.delete(oldestKey);
  }
}

function syncUsageSummaryFromLedger(ledger: StoredUsageLedger): void {
  let filePath = '';
  try {
    filePath = getUsageFilePath(ledger.councilId);
  } catch {
    return;
  }
  const existing = usageSummaryCache.get(ledger.councilId);
  setUsageSummaryCacheEntry(
    ledger.councilId,
    {
      totalCostUsd: ledger.totals.totalCostUsd,
      totalTokens: ledger.totals.totalTokens,
      budgetCapUsd: ledger.budgetCapUsd,
    },
    filePath,
    existing?.mtimeMs ?? -1,
    existing?.size ?? -1,
  );
}

export function getUsageSummaryCacheSize(): number {
  syncUsageSummaryCacheRoot();
  return usageSummaryCache.size;
}

interface SeenKeyState {
  map: Map<string, string>;
  cachedObj: Record<string, string> | null;
}
const seenKeyStateByLedger = new WeakMap<StoredUsageLedger, SeenKeyState>();

function trimSeenKeyMap(map: Map<string, string>, cap = MAX_SEEN_IDEMPOTENCY_KEYS): void {
  while (map.size > cap) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function attachSeenKeyProperty(ledger: StoredUsageLedger, state: SeenKeyState): void {
  seenKeyStateByLedger.set(ledger, state);
  Object.defineProperty(ledger, 'seenIdempotencyKeys', {
    enumerable: true,
    configurable: true,
    get(): Record<string, string> {
      if (!state.cachedObj) {
        const obj: Record<string, string> = {};
        for (const [k, v] of state.map) {
          obj[k] = v;
        }
        state.cachedObj = obj;
      }
      return state.cachedObj;
    },
    set(next: Record<string, string>) {
      state.map.clear();
      if (next && typeof next === 'object') {
        for (const [k, v] of Object.entries(next)) {
          if (typeof v === 'string') {
            state.map.set(k, v);
          }
        }
        trimSeenKeyMap(state.map);
      }
      state.cachedObj = null;
    },
  });
}

function getOrCreateSeenKeyState(ledger: StoredUsageLedger): SeenKeyState {
  let state = seenKeyStateByLedger.get(ledger);
  if (!state) {
    const map = new Map<string, string>();
    const raw = ledger.seenIdempotencyKeys;
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === 'string') {
          map.set(k, v);
        }
      }
      trimSeenKeyMap(map);
    }
    state = { map, cachedObj: null };
    attachSeenKeyProperty(ledger, state);
  }
  return state;
}

function evictLedgerCacheIfNeeded(): void {
  while (ledgerCache.size > MAX_LEDGER_CACHE_ENTRIES) {
    const oldestKey = ledgerCache.keys().next().value;
    if (!oldestKey) break;
    const evicted = ledgerCache.get(oldestKey);
    ledgerCache.delete(oldestKey);
    if (evicted && (dirtyLedgers.has(oldestKey) || persistTimers.has(oldestKey))) {
      const existingTimer = persistTimers.get(oldestKey);
      if (existingTimer) {
        clearTimeout(existingTimer);
        persistTimers.delete(oldestKey);
      }
      pendingEvictedLedgers.set(oldestKey, evicted);
      void enqueueAsyncLedgerWrite(oldestKey, evicted);
    }
  }
}

export function getLedgerCacheSize(): number {
  return ledgerCache.size;
}
const dirtyLedgers = new Set<string>();
const persistTimers = new Map<string, ReturnType<typeof setTimeout>>();
const persistWriteChains = new Map<string, Promise<void>>();
const persistVersions = new Map<string, number>();

function nextPersistVersion(councilId: string): number {
  const next = (persistVersions.get(councilId) ?? 0) + 1;
  persistVersions.set(councilId, next);
  return next;
}

function enqueueAsyncLedgerWrite(councilId: string, evictedSnapshot?: StoredUsageLedger): Promise<void> {
  const version = nextPersistVersion(councilId);
  const prev = persistWriteChains.get(councilId) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      if (persistVersions.get(councilId) !== version) return;
      const current = ledgerCache.get(councilId) ?? pendingEvictedLedgers.get(councilId) ?? evictedSnapshot;
      if (!current) return;
      dirtyLedgers.delete(councilId);
      let filePath = '';
      try {
        filePath = getUsageFilePath(councilId);
        const payload = serializeLedger(current);
        if (persistVersions.get(councilId) !== version) return;
        await atomicWriteFileAsyncWithRetry(filePath, payload);
        if (persistVersions.get(councilId) === version) {
          pendingEvictedLedgers.delete(councilId);
        }
      } catch (err) {
        if (persistVersions.get(councilId) === version) {
          dirtyLedgers.add(councilId);
        }
        console.error(`[costLedger] Async persist failed for "${councilId}" (${filePath}):`, err);
      }
    });
  const tracked = next.finally(() => {
    if (persistWriteChains.get(councilId) === tracked) {
      persistWriteChains.delete(councilId);
    }
  });
  persistWriteChains.set(councilId, tracked);
  return tracked;
}
const reservedUsdByCouncil = new Map<string, Map<string, number>>();
export const DEFAULT_DOWNGRADE_THRESHOLD_PCT = 0.8;
let budgetCapFallbackProvider: ((councilId: string) => number | null) | null = null;
let softCapThresholdProvider: (() => number) | null = null;

export function setCostLedgerBudgetCapFallbackProvider(
  fn: ((councilId: string) => number | null) | null,
): void {
  budgetCapFallbackProvider = fn;
}

export function setSoftCapThresholdProvider(fn: (() => number) | null): void {
  softCapThresholdProvider = fn;
}

export function normalizeDowngradeThresholdPct(raw?: number | null): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_DOWNGRADE_THRESHOLD_PCT;
  }
  return Math.round(Math.min(0.99, Math.max(0.5, raw)) * 1000) / 1000;
}

function resolveSoftCapThresholdPct(explicitThreshold?: number): number {
  if (typeof explicitThreshold === 'number' && Number.isFinite(explicitThreshold)) {
    return normalizeDowngradeThresholdPct(explicitThreshold);
  }
  if (softCapThresholdProvider) {
    try {
      return normalizeDowngradeThresholdPct(softCapThresholdProvider());
    } catch {
      return DEFAULT_DOWNGRADE_THRESHOLD_PCT;
    }
  }
  return DEFAULT_DOWNGRADE_THRESHOLD_PCT;
}

export function setCostLedgerRootDirForTests(dir: string | null): void {
  for (const timer of persistTimers.values()) clearTimeout(timer);
  persistTimers.clear();
  dirtyLedgers.clear();
  persistWriteChains.clear();
  persistVersions.clear();
  pendingEvictedLedgers.clear();
  reservedUsdByCouncil.clear();
  rootDirOverrideForTests = dir;
  ledgerCache.clear();
  usageSummaryCache.clear();
  lastUsageSummaryRoot = null;
}

export function clearSessionUsageCache(councilId?: string): void {
  if (councilId) {
    flushCostLedger(councilId);
    ledgerCache.delete(councilId);
    pendingEvictedLedgers.delete(councilId);
    reservedUsdByCouncil.delete(councilId);
    usageSummaryCache.delete(councilId);
  } else {
    flushCostLedger();
    ledgerCache.clear();
    pendingEvictedLedgers.clear();
    reservedUsdByCouncil.clear();
    usageSummaryCache.clear();
  }
}

export function deleteSessionUsage(councilId: string): void {
  const existingTimer = persistTimers.get(councilId);
  if (existingTimer) {
    clearTimeout(existingTimer);
    persistTimers.delete(councilId);
  }
  nextPersistVersion(councilId);
  dirtyLedgers.delete(councilId);
  ledgerCache.delete(councilId);
  pendingEvictedLedgers.delete(councilId);
  reservedUsdByCouncil.delete(councilId);
  usageSummaryCache.delete(councilId);
}

function getUsageFilePath(councilId: string): string {
  if (rootDirOverrideForTests) {
    const safeDir = resolveSafeChildPath(rootDirOverrideForTests, councilId);
    return resolveSafeChildPath(safeDir, 'usage.json');
  }
  const dir = getCouncilDir(councilId);
  return resolveSafeChildPath(dir, 'usage.json');
}

function roundUsd(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function estimateTokensFromChars(chars: number): number {
  if (!Number.isFinite(chars) || chars <= 0) return 0;
  return Math.max(1, Math.ceil(chars / 4));
}

export function lookupModelPricing(
  provider: LlmProviderId,
  model: string,
): {
  inputPer1M: number;
  outputPer1M: number;
  cachedInputPer1M: number;
  pricingSource: CostPricingSource;
} {
  if (provider === 'ollama' || provider === 'lmstudio') {
    return {
      inputPer1M: 0,
      outputPer1M: 0,
      cachedInputPer1M: 0,
      pricingSource: 'local_free',
    };
  }
  const rawModel = stripProviderPrefix(model);
  for (const rule of MODEL_PRICING_TABLE) {
    if (rule.pattern.test(rawModel) || rule.pattern.test(model)) {
      return {
        inputPer1M: rule.inputPer1M,
        outputPer1M: rule.outputPer1M,
        cachedInputPer1M: rule.cachedInputPer1M,
        pricingSource: 'table',
      };
    }
  }
  const mdPricing = getModelsDevPricing(provider, rawModel) ?? getModelsDevPricing(provider, model);
  if (mdPricing) {
    return {
      inputPer1M: mdPricing.inputPer1M,
      outputPer1M: mdPricing.outputPer1M,
      cachedInputPer1M: mdPricing.cachedInputPer1M,
      pricingSource: 'models_dev',
    };
  }
  return {
    ...FALLBACK_UNKNOWN_PRICING,
    pricingSource: 'unknown',
  };
}

export function estimateCallCostUsd(params: {
  provider: LlmProviderId;
  model: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens?: number;
}): { estimatedCostUsd: number; pricingSource: CostPricingSource } {
  const pricing = lookupModelPricing(params.provider, params.model);
  if (pricing.pricingSource === 'local_free') {
    return { estimatedCostUsd: 0, pricingSource: 'local_free' };
  }
  const prompt = Number.isFinite(params.promptTokens) ? Math.max(0, params.promptTokens) : 0;
  const rawCached = Number.isFinite(params.cachedTokens) ? Math.max(0, params.cachedTokens!) : 0;
  const cached = Math.min(prompt, rawCached);
  const uncachedPrompt = Math.max(0, prompt - cached);
  const completion = Number.isFinite(params.completionTokens) ? Math.max(0, params.completionTokens) : 0;

  const rawCost =
    (uncachedPrompt * pricing.inputPer1M +
      cached * pricing.cachedInputPer1M +
      completion * pricing.outputPer1M) /
    1_000_000;

  return {
    estimatedCostUsd: roundUsd(rawCost),
    pricingSource: pricing.pricingSource,
  };
}

export function estimateProviderPrefixSavingsUsd(params: {
  provider: LlmProviderId;
  model: string;
  cachedTokens: number;
}): number {
  const cached = Number.isFinite(params.cachedTokens) ? Math.max(0, params.cachedTokens) : 0;
  if (cached <= 0) return 0;
  const pricing = lookupModelPricing(params.provider, params.model);
  if (pricing.pricingSource === 'local_free') return 0;
  const discountPer1M = Math.max(0, pricing.inputPer1M - pricing.cachedInputPer1M);
  if (discountPer1M <= 0) return 0;
  return roundUsd((cached * discountPer1M) / 1_000_000);
}

function addToBucket(
  buckets: Record<string, UsageBucket>,
  key: string,
  rec: CostUsageRecord,
): void {
  const existing = buckets[key] ?? {
    calls: 0,
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    costUsd: 0,
  };
  existing.calls += 1;
  existing.promptTokens += rec.promptTokens;
  existing.completionTokens += rec.completionTokens;
  existing.cachedTokens += rec.cachedTokens;
  existing.totalTokens += rec.totalTokens;
  existing.costUsd = roundUsd(existing.costUsd + rec.estimatedCostUsd);
  buckets[key] = existing;
}

export function normalizeBudgetCapUsd(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0) return null;
  return roundUsd(num);
}

function createEmptyCacheSavings(): CacheSavingsSummary {
  return {
    exactResponseHits: 0,
    singleflightCoalesced: 0,
    providerPrefixHits: 0,
    savedPromptTokens: 0,
    savedCompletionTokens: 0,
    providerCachedTokens: 0,
    estimatedSavedUsd: 0,
  };
}

function normalizeCacheSavings(raw: unknown): CacheSavingsSummary {
  if (!raw || typeof raw !== 'object') return createEmptyCacheSavings();
  const obj = raw as Partial<CacheSavingsSummary>;
  const nonNegInt = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
  return {
    exactResponseHits: nonNegInt(obj.exactResponseHits),
    singleflightCoalesced: nonNegInt(obj.singleflightCoalesced),
    providerPrefixHits: nonNegInt(obj.providerPrefixHits),
    savedPromptTokens: nonNegInt(obj.savedPromptTokens),
    savedCompletionTokens: nonNegInt(obj.savedCompletionTokens),
    providerCachedTokens: nonNegInt(obj.providerCachedTokens),
    estimatedSavedUsd: roundUsd(Number(obj.estimatedSavedUsd ?? 0)),
  };
}

function createEmptyTotals(updatedAt = new Date().toISOString()): CumulativeUsageTotals {
  return {
    totalCalls: 0,
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    totalCostUsd: 0,
    byProvider: {},
    byModel: {},
    byAgent: {},
    byStage: {},
    cacheSavings: createEmptyCacheSavings(),
    updatedAt,
  };
}

function cloneBucketMap(raw: unknown): Record<string, UsageBucket> {
  if (!raw || typeof raw !== 'object') return {};
  const result: Record<string, UsageBucket> = {};
  for (const [key, val] of Object.entries(raw as Record<string, Partial<UsageBucket>>)) {
    if (!val || typeof val !== 'object') continue;
    result[key] = {
      calls: Number.isFinite(val.calls) ? Number(val.calls) : 0,
      promptTokens: Number.isFinite(val.promptTokens) ? Number(val.promptTokens) : 0,
      completionTokens: Number.isFinite(val.completionTokens) ? Number(val.completionTokens) : 0,
      cachedTokens: Number.isFinite(val.cachedTokens) ? Number(val.cachedTokens) : 0,
      totalTokens: Number.isFinite(val.totalTokens) ? Number(val.totalTokens) : 0,
      costUsd: roundUsd(Number(val.costUsd ?? 0)),
    };
  }
  return result;
}

function applyRecordToTotals(
  totals: CumulativeUsageTotals,
  rec: CostUsageRecord,
  budgetCapUsd: number | null,
): void {
  totals.totalCalls += 1;
  totals.promptTokens += rec.promptTokens;
  totals.completionTokens += rec.completionTokens;
  totals.cachedTokens += rec.cachedTokens;
  totals.totalTokens += rec.totalTokens;
  totals.totalCostUsd = roundUsd(totals.totalCostUsd + rec.estimatedCostUsd);
  totals.updatedAt = rec.timestamp;

  addToBucket(totals.byProvider, rec.provider, rec);
  addToBucket(totals.byModel, rec.model, rec);
  addToBucket(totals.byAgent, rec.agentName || 'council', rec);
  addToBucket(totals.byStage, rec.stage || 'general', rec);

  if (rec.cachedTokens > 0) {
    const prefixSavedUsd = estimateProviderPrefixSavingsUsd({
      provider: rec.provider,
      model: rec.model,
      cachedTokens: rec.cachedTokens,
    });
    totals.cacheSavings.providerPrefixHits += 1;
    totals.cacheSavings.providerCachedTokens += rec.cachedTokens;
    totals.cacheSavings.estimatedSavedUsd = roundUsd(
      totals.cacheSavings.estimatedSavedUsd + prefixSavedUsd,
    );
  }

  if (budgetCapUsd !== null && !totals.budgetExceededAt && totals.totalCostUsd >= budgetCapUsd) {
    totals.budgetExceededAt = rec.timestamp;
  }
}

function computeTotalsFromRecords(
  records: CostUsageRecord[],
  budgetCapUsd: number | null,
): CumulativeUsageTotals {
  const totals = createEmptyTotals(
    records.length > 0 ? records[records.length - 1].timestamp : new Date().toISOString(),
  );
  for (const rec of records) {
    applyRecordToTotals(totals, rec, budgetCapUsd);
  }
  return totals;
}

function normalizeStoredTotals(
  raw: unknown,
  fallbackRecords: CostUsageRecord[],
  budgetCapUsd: number | null,
): CumulativeUsageTotals {
  if (raw && typeof raw === 'object') {
    const obj = raw as Partial<CumulativeUsageTotals>;
    if (
      typeof obj.totalCalls === 'number' &&
      Number.isFinite(obj.totalCalls) &&
      obj.totalCalls >= fallbackRecords.length
    ) {
      return {
        totalCalls: obj.totalCalls,
        promptTokens: Number.isFinite(obj.promptTokens) ? Number(obj.promptTokens) : 0,
        completionTokens: Number.isFinite(obj.completionTokens) ? Number(obj.completionTokens) : 0,
        cachedTokens: Number.isFinite(obj.cachedTokens) ? Number(obj.cachedTokens) : 0,
        totalTokens: Number.isFinite(obj.totalTokens) ? Number(obj.totalTokens) : 0,
        totalCostUsd: roundUsd(Number(obj.totalCostUsd ?? 0)),
        byProvider: cloneBucketMap(obj.byProvider),
        byModel: cloneBucketMap(obj.byModel),
        byAgent: cloneBucketMap(obj.byAgent),
        byStage: cloneBucketMap(obj.byStage),
        cacheSavings: normalizeCacheSavings(obj.cacheSavings),
        ...(typeof obj.budgetExceededAt === 'string' && obj.budgetExceededAt
          ? { budgetExceededAt: obj.budgetExceededAt }
          : {}),
        updatedAt:
          typeof obj.updatedAt === 'string' && obj.updatedAt
            ? obj.updatedAt
            : fallbackRecords.length > 0
              ? fallbackRecords[fallbackRecords.length - 1].timestamp
              : new Date().toISOString(),
      };
    }
  }
  return computeTotalsFromRecords(fallbackRecords, budgetCapUsd);
}

function summarizeFromTotals(
  totals: CumulativeUsageTotals,
  recentRecords: CostUsageRecord[],
  budgetCapUsd: number | null,
  explicitThresholdPct?: number,
): SessionUsageSummary {
  const thresholdPct = resolveSoftCapThresholdPct(explicitThresholdPct);
  const budgetExceeded = budgetCapUsd !== null && totals.totalCostUsd >= budgetCapUsd;
  const budgetExceededAt = budgetExceeded
    ? totals.budgetExceededAt ?? totals.updatedAt
    : undefined;
  const budgetUsedFraction =
    budgetCapUsd !== null && budgetCapUsd > 0
      ? Math.round((totals.totalCostUsd / budgetCapUsd) * 10_000) / 10_000
      : null;
  const budgetRemainingUsd =
    budgetCapUsd !== null && budgetCapUsd > 0
      ? roundUsd(Math.max(0, budgetCapUsd - totals.totalCostUsd))
      : null;
  const budgetUtilizationPct =
    budgetUsedFraction !== null ? Math.round(budgetUsedFraction * 1000) / 10 : null;
  const budgetWarningTriggered =
    budgetCapUsd !== null &&
    budgetCapUsd > 0 &&
    totals.totalCostUsd >= budgetCapUsd * thresholdPct;
  const suggestedDowngradePreset = budgetWarningTriggered ? 'fast' : null;

  return {
    totalCalls: totals.totalCalls,
    promptTokens: totals.promptTokens,
    completionTokens: totals.completionTokens,
    cachedTokens: totals.cachedTokens,
    totalTokens: totals.totalTokens,
    totalCostUsd: totals.totalCostUsd,
    byProvider: cloneBucketMap(totals.byProvider),
    byModel: cloneBucketMap(totals.byModel),
    byAgent: cloneBucketMap(totals.byAgent),
    byStage: cloneBucketMap(totals.byStage),
    cacheSavings: normalizeCacheSavings(totals.cacheSavings),
    budgetCapUsd,
    budgetExceeded,
    ...(budgetExceededAt ? { budgetExceededAt } : {}),
    budgetUsedFraction,
    budgetRemainingUsd,
    budgetUtilizationPct,
    budgetWarningTriggered,
    suggestedDowngradePreset,
    downgradeThresholdPct: thresholdPct,
    updatedAt: totals.updatedAt,
    recentRecords: recentRecords.slice(-MAX_RECENT_RECORDS),
  };
}

export function summarizeUsageLedger(
  records: CostUsageRecord[],
  budgetCapUsd: number | null,
  downgradeThresholdPct?: number,
): SessionUsageSummary {
  const totals = computeTotalsFromRecords(records, budgetCapUsd);
  return summarizeFromTotals(totals, records, budgetCapUsd, downgradeThresholdPct);
}

function normalizeIdempotencyKey(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 256) : undefined;
}

function normalizeSeenIdempotencyKeysToMap(
  raw: unknown,
  records: CostUsageRecord[],
): Map<string, string> {
  const map = new Map<string, string>();
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
      const cleanKey = normalizeIdempotencyKey(key);
      if (cleanKey && typeof val === 'string' && val.trim()) {
        map.set(cleanKey, val.trim());
      }
    }
  }
  for (const rec of records) {
    const cleanKey = normalizeIdempotencyKey(rec.idempotencyKey);
    if (cleanKey && !map.has(cleanKey)) {
      map.set(cleanKey, rec.id);
    }
  }
  trimSeenKeyMap(map);
  return map;
}

function readFailSafeBudgetCap(councilId: string, explicitFallback?: number | null): number | null {
  if (budgetCapFallbackProvider) {
    try {
      const customCap = normalizeBudgetCapUsd(budgetCapFallbackProvider(councilId));
      if (customCap !== null) return customCap;
    } catch (err) {
      console.error(`[costLedger] Budget cap fallback provider failed for ${councilId}:`, err);
    }
  }
  try {
    const dbPath = getChatsDbPath();
    if (dbPath === ':memory:' || fs.existsSync(dbPath)) {
      const dbCap = normalizeBudgetCapUsd(getSessionBudgetCapFromDb(councilId));
      if (dbCap !== null) return dbCap;
    }
  } catch (err) {
    console.error(`[costLedger] Failed reading budget_cap_usd fail-safe from chats.db for ${councilId}:`, err);
  }
  return normalizeBudgetCapUsd(explicitFallback);
}

function backupCorruptUsageFile(filePath: string, councilId: string): string | undefined {
  const backupPath = `${filePath}.corrupt-${Date.now()}`;
  try {
    if (fs.existsSync(filePath)) {
      fs.renameSync(filePath, backupPath);
      return backupPath;
    }
  } catch (renameErr) {
    try {
      fs.copyFileSync(filePath, backupPath);
      return backupPath;
    } catch (copyErr) {
      console.error(
        `[costLedger] Failed backing up corrupt usage.json for ${councilId} (${filePath}):`,
        renameErr,
        copyErr,
      );
    }
  }
  return undefined;
}

export function loadSessionUsageLedger(
  councilId: string,
  options?: { fallbackBudgetCapUsd?: number | null },
): StoredUsageLedger {
  const cached = ledgerCache.get(councilId);
  if (cached) {
    // Refresh LRU order on access
    ledgerCache.delete(councilId);
    ledgerCache.set(councilId, cached);
    if (cached.budgetCapUsd === null && options?.fallbackBudgetCapUsd !== undefined) {
      const norm = normalizeBudgetCapUsd(options.fallbackBudgetCapUsd);
      if (norm !== null) cached.budgetCapUsd = norm;
    }
    return cached;
  }

  const pendingEvicted = pendingEvictedLedgers.get(councilId);
  if (pendingEvicted) {
    pendingEvictedLedgers.delete(councilId);
    if (pendingEvicted.budgetCapUsd === null && options?.fallbackBudgetCapUsd !== undefined) {
      const norm = normalizeBudgetCapUsd(options.fallbackBudgetCapUsd);
      if (norm !== null) pendingEvicted.budgetCapUsd = norm;
    }
    ledgerCache.set(councilId, pendingEvicted);
    evictLedgerCacheIfNeeded();
    return pendingEvicted;
  }

  let seenMap = new Map<string, string>();
  let loaded: StoredUsageLedger = {
    version: 1,
    councilId,
    budgetCapUsd: null,
    totals: createEmptyTotals(),
    records: [],
    seenIdempotencyKeys: {},
  };

  let filePath = '';
  try {
    filePath = getUsageFilePath(councilId);
    if (fs.existsSync(filePath)) {
      const rawText = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(rawText) as Partial<StoredUsageLedger>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('usage.json root is not a JSON object');
      }
      const budgetCapUsd =
        normalizeBudgetCapUsd(parsed.budgetCapUsd) ??
        readFailSafeBudgetCap(councilId, options?.fallbackBudgetCapUsd);
      const records = Array.isArray(parsed.records) ? parsed.records : [];
      seenMap = normalizeSeenIdempotencyKeysToMap(parsed.seenIdempotencyKeys, records);
      loaded = {
        version: 1,
        councilId,
        budgetCapUsd,
        totals: normalizeStoredTotals(parsed.totals, records, budgetCapUsd),
        records,
        seenIdempotencyKeys: {},
      };
    }
  } catch (err) {
    const preservedCap = readFailSafeBudgetCap(councilId, options?.fallbackBudgetCapUsd);
    const backupPath = filePath ? backupCorruptUsageFile(filePath, councilId) : undefined;
    console.error(
      `[costLedger] Corrupt usage.json detected for council "${councilId}" (${filePath || 'unknown path'}). ` +
        `Backed up to "${backupPath ?? 'backup_failed'}". Preserved budgetCapUsd=${preservedCap === null ? 'null' : `$${preservedCap.toFixed(4)}`}.`,
      err,
    );
    seenMap = new Map<string, string>();
    loaded = {
      version: 1,
      councilId,
      budgetCapUsd: preservedCap,
      totals: createEmptyTotals(),
      records: [],
      seenIdempotencyKeys: {},
      corrupted: true,
      ...(backupPath ? { corruptBackupPath: backupPath } : {}),
    };
  }

  attachSeenKeyProperty(loaded, { map: seenMap, cachedObj: null });
  ledgerCache.set(councilId, loaded);
  syncUsageSummaryFromLedger(loaded);
  evictLedgerCacheIfNeeded();
  return loaded;
}

function serializeLedger(ledger: StoredUsageLedger): string {
  const seenState = getOrCreateSeenKeyState(ledger);
  trimSeenKeyMap(seenState.map);
  const seenObj = seenState.cachedObj ?? (() => {
    const obj: Record<string, string> = {};
    for (const [k, v] of seenState.map) {
      obj[k] = v;
    }
    seenState.cachedObj = obj;
    return obj;
  })();
  const trimmed: StoredUsageLedger = {
    version: 1,
    councilId: ledger.councilId,
    budgetCapUsd: ledger.budgetCapUsd,
    totals: ledger.totals,
    records: ledger.records.slice(-MAX_PERSISTED_RECORDS),
    seenIdempotencyKeys: seenObj,
  };
  return JSON.stringify(trimmed);
}

function persistLedgerSync(ledger: StoredUsageLedger): void {
  const existingTimer = persistTimers.get(ledger.councilId);
  if (existingTimer) {
    clearTimeout(existingTimer);
    persistTimers.delete(ledger.councilId);
  }
  nextPersistVersion(ledger.councilId);
  dirtyLedgers.delete(ledger.councilId);
  try {
    const filePath = getUsageFilePath(ledger.councilId);
    atomicWriteFile(filePath, serializeLedger(ledger));
    pendingEvictedLedgers.delete(ledger.councilId);
  } catch (err) {
    dirtyLedgers.add(ledger.councilId);
    console.error(`[costLedger] Failed to persist usage.json synchronously for "${ledger.councilId}":`, err);
  }
}

function schedulePersistLedgerAsync(ledger: StoredUsageLedger): void {
  dirtyLedgers.add(ledger.councilId);
  const existingTimer = persistTimers.get(ledger.councilId);
  if (existingTimer) {
    clearTimeout(existingTimer);
  }
  const councilId = ledger.councilId;
  const timer = setTimeout(() => {
    persistTimers.delete(councilId);
    const current = ledgerCache.get(councilId);
    if (!current || !dirtyLedgers.has(councilId)) return;
    void enqueueAsyncLedgerWrite(councilId);
  }, PERSIST_DEBOUNCE_MS);
  if (typeof timer.unref === 'function') timer.unref();
  persistTimers.set(councilId, timer);
}

export function flushCostLedger(councilId?: string): void {
  if (councilId) {
    if (dirtyLedgers.has(councilId) || persistTimers.has(councilId) || pendingEvictedLedgers.has(councilId)) {
      const ledger = ledgerCache.get(councilId) ?? pendingEvictedLedgers.get(councilId);
      if (ledger) persistLedgerSync(ledger);
    }
    return;
  }
  const pendingIds = new Set([...dirtyLedgers, ...persistTimers.keys(), ...pendingEvictedLedgers.keys()]);
  for (const id of pendingIds) {
    const ledger = ledgerCache.get(id) ?? pendingEvictedLedgers.get(id);
    if (ledger) persistLedgerSync(ledger);
  }
}

export async function flushCostLedgerAsync(councilId?: string): Promise<void> {
  const targetIds = councilId
    ? (dirtyLedgers.has(councilId) ||
       persistTimers.has(councilId) ||
       persistWriteChains.has(councilId) ||
       pendingEvictedLedgers.has(councilId)
        ? [councilId]
        : [])
    : Array.from(
        new Set([
          ...dirtyLedgers,
          ...persistTimers.keys(),
          ...persistWriteChains.keys(),
          ...pendingEvictedLedgers.keys(),
        ]),
      );
  await Promise.all(
    targetIds.map(async (id) => {
      const t = persistTimers.get(id);
      if (t) {
        clearTimeout(t);
        persistTimers.delete(id);
      }
      if (dirtyLedgers.has(id) || t) {
        const ledger = ledgerCache.get(id) ?? pendingEvictedLedgers.get(id);
        if (ledger) {
          await enqueueAsyncLedgerWrite(id, ledger);
          return;
        }
      }
      const inflight = persistWriteChains.get(id);
      if (inflight) {
        await inflight;
      }
    }),
  );
}

export function getReservedBudgetUsd(councilId: string): number {
  const map = reservedUsdByCouncil.get(councilId);
  if (!map || map.size === 0) return 0;
  let total = 0;
  for (const val of map.values()) total += val;
  return roundUsd(total);
}

export function reserveSessionBudget(params: {
  councilId: string;
  estimatedMaxCostUsd: number;
  overrideCap?: number | null;
  reservationId?: string;
}): { reservationId: string; reservedUsd: number; effectiveSpentUsd: number } {
  const ledger = loadSessionUsageLedger(params.councilId);
  const effectiveCap =
    params.overrideCap !== undefined
      ? normalizeBudgetCapUsd(params.overrideCap)
      : ledger.budgetCapUsd;
  const reservationId = params.reservationId?.trim() || `res-${crypto.randomBytes(4).toString('hex')}`;
  const est = Math.max(0, roundUsd(Number.isFinite(params.estimatedMaxCostUsd) ? params.estimatedMaxCostUsd : 0));
  const existingMap = reservedUsdByCouncil.get(params.councilId);
  const priorForId = existingMap?.get(reservationId) ?? 0;
  const alreadyReserved = Math.max(0, roundUsd(getReservedBudgetUsd(params.councilId) - priorForId));
  const effectiveSpent = roundUsd(ledger.totals.totalCostUsd + alreadyReserved);

  if (effectiveCap !== null) {
    if (effectiveSpent >= effectiveCap || (est > 0 && effectiveSpent + est > effectiveCap)) {
      throw new BudgetExceededError(params.councilId, effectiveCap, roundUsd(effectiveSpent + est));
    }
  }

  if (est > 0) {
    let map = existingMap;
    if (!map) {
      map = new Map<string, number>();
      reservedUsdByCouncil.set(params.councilId, map);
    }
    map.set(reservationId, est);
  } else if (existingMap && existingMap.has(reservationId)) {
    existingMap.delete(reservationId);
    if (existingMap.size === 0) reservedUsdByCouncil.delete(params.councilId);
  }
  return {
    reservationId,
    reservedUsd: est,
    effectiveSpentUsd: roundUsd(effectiveSpent + est),
  };
}

export function settleSessionBudgetReservation(councilId: string, reservationId: string): number {
  const map = reservedUsdByCouncil.get(councilId);
  if (!map) return 0;
  const released = map.get(reservationId) ?? 0;
  map.delete(reservationId);
  if (map.size === 0) reservedUsdByCouncil.delete(councilId);
  return roundUsd(released);
}

function resolveSummaryBudgetCap(
  councilId: string,
  fileCap: number | null,
  options?: { fallbackBudgetCapUsd?: number | null; knownDbBudgetCapUsd?: number | null },
): number | null {
  if (fileCap !== null) return fileCap;
  if (options?.knownDbBudgetCapUsd !== undefined && !budgetCapFallbackProvider) {
    return (
      normalizeBudgetCapUsd(options.knownDbBudgetCapUsd) ??
      normalizeBudgetCapUsd(options.fallbackBudgetCapUsd)
    );
  }
  return readFailSafeBudgetCap(councilId, options?.fallbackBudgetCapUsd);
}

function extractLightweightSummaryFromParsed(
  parsed: Partial<StoredUsageLedger>,
): CouncilUsageSummary {
  const parsedCap = normalizeBudgetCapUsd(parsed.budgetCapUsd);
  const records = Array.isArray(parsed.records) ? parsed.records : [];
  const rawTotals = parsed.totals as Partial<CumulativeUsageTotals> | undefined;
  if (
    rawTotals &&
    typeof rawTotals === 'object' &&
    typeof rawTotals.totalCalls === 'number' &&
    Number.isFinite(rawTotals.totalCalls) &&
    rawTotals.totalCalls >= records.length
  ) {
    return {
      totalCostUsd: roundUsd(Number(rawTotals.totalCostUsd ?? 0)),
      totalTokens: Number.isFinite(rawTotals.totalTokens) ? Math.max(0, Number(rawTotals.totalTokens)) : 0,
      budgetCapUsd: parsedCap,
    };
  }

  let totalCostUsd = 0;
  let totalTokens = 0;
  for (const rec of records) {
    totalCostUsd += Number(rec.estimatedCostUsd ?? 0);
    totalTokens += Number(rec.totalTokens ?? 0);
  }
  return {
    totalCostUsd: roundUsd(totalCostUsd),
    totalTokens: Math.max(0, Math.floor(totalTokens)),
    budgetCapUsd: parsedCap,
  };
}

/**
 * Lightweight summary-only lookup for council listing (`GET /api/councils`).
 * Uses a bounded summary cache (`MAX_USAGE_SUMMARY_CACHE_ENTRIES = 5,000`) and reads
 * `usage.json` directly on cache miss without thrashing the 32-slot full-ledger cache.
 */
export function getCouncilUsageSummary(
  councilId: string,
  options?: { fallbackBudgetCapUsd?: number | null; knownDbBudgetCapUsd?: number | null },
): CouncilUsageSummary {
  syncUsageSummaryCacheRoot();

  const liveLedger = ledgerCache.get(councilId) ?? pendingEvictedLedgers.get(councilId);
  if (liveLedger) {
    const cap =
      liveLedger.budgetCapUsd !== null
        ? liveLedger.budgetCapUsd
        : normalizeBudgetCapUsd(options?.fallbackBudgetCapUsd);
    return {
      totalCostUsd: liveLedger.totals.totalCostUsd,
      totalTokens: liveLedger.totals.totalTokens,
      budgetCapUsd: cap,
    };
  }

  const nowMs = Date.now();
  const cached = usageSummaryCache.get(councilId);
  if (cached && nowMs - cached.checkedAtMs < USAGE_SUMMARY_REVALIDATE_MS) {
    return {
      totalCostUsd: cached.summary.totalCostUsd,
      totalTokens: cached.summary.totalTokens,
      budgetCapUsd: resolveSummaryBudgetCap(councilId, cached.summary.budgetCapUsd, options),
    };
  }

  let filePath = '';
  try {
    filePath = getUsageFilePath(councilId);
  } catch {
    return {
      totalCostUsd: 0,
      totalTokens: 0,
      budgetCapUsd: normalizeBudgetCapUsd(options?.fallbackBudgetCapUsd),
    };
  }

  if (cached && cached.filePath === filePath) {
    let stillFresh = false;
    try {
      const st = fs.statSync(filePath);
      if (st.mtimeMs === cached.mtimeMs && st.size === cached.size) {
        cached.checkedAtMs = nowMs;
        stillFresh = true;
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT' && cached.mtimeMs === -1) {
        cached.checkedAtMs = nowMs;
        stillFresh = true;
      }
    }
    if (stillFresh) {
      usageSummaryCache.delete(councilId);
      usageSummaryCache.set(councilId, cached);
      return {
        totalCostUsd: cached.summary.totalCostUsd,
        totalTokens: cached.summary.totalTokens,
        budgetCapUsd: resolveSummaryBudgetCap(councilId, cached.summary.budgetCapUsd, options),
      };
    }
  }

  try {
    const st = fs.statSync(filePath);
    const rawText = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(rawText) as Partial<StoredUsageLedger>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('usage.json root is not a JSON object');
    }
    const summary = extractLightweightSummaryFromParsed(parsed);
    setUsageSummaryCacheEntry(councilId, summary, filePath, st.mtimeMs, st.size, nowMs);
    return {
      totalCostUsd: summary.totalCostUsd,
      totalTokens: summary.totalTokens,
      budgetCapUsd: resolveSummaryBudgetCap(councilId, summary.budgetCapUsd, options),
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') {
      const empty: CouncilUsageSummary = {
        totalCostUsd: 0,
        totalTokens: 0,
        budgetCapUsd: null,
      };
      setUsageSummaryCacheEntry(councilId, empty, filePath, -1, -1, nowMs);
      return {
        totalCostUsd: 0,
        totalTokens: 0,
        budgetCapUsd: normalizeBudgetCapUsd(options?.fallbackBudgetCapUsd),
      };
    }
    // Corrupt usage.json: delegate to full loader to preserve fail-safe backup & recovery behavior.
    const recovered = loadSessionUsageLedger(councilId, {
      fallbackBudgetCapUsd: options?.fallbackBudgetCapUsd,
    });
    return {
      totalCostUsd: recovered.totals.totalCostUsd,
      totalTokens: recovered.totals.totalTokens,
      budgetCapUsd:
        recovered.budgetCapUsd !== null
          ? recovered.budgetCapUsd
          : normalizeBudgetCapUsd(options?.fallbackBudgetCapUsd),
    };
  }
}

export function getSessionUsageSummary(
  councilId: string,
  fallbackCap?: number | null,
  downgradeThresholdPct?: number,
): SessionUsageSummary {
  const ledger = loadSessionUsageLedger(councilId);
  const cap =
    ledger.budgetCapUsd !== null
      ? ledger.budgetCapUsd
      : normalizeBudgetCapUsd(fallbackCap);
  return summarizeFromTotals(ledger.totals, ledger.records, cap, downgradeThresholdPct);
}

export function setSessionBudgetCap(
  councilId: string,
  budgetCapUsd: number | null,
): SessionUsageSummary {
  const ledger = loadSessionUsageLedger(councilId);
  ledger.budgetCapUsd = normalizeBudgetCapUsd(budgetCapUsd);
  if (ledger.budgetCapUsd === null || ledger.totals.totalCostUsd < ledger.budgetCapUsd) {
    delete ledger.totals.budgetExceededAt;
  } else if (!ledger.totals.budgetExceededAt) {
    ledger.totals.budgetExceededAt = ledger.totals.updatedAt;
  }
  syncUsageSummaryFromLedger(ledger);
  persistLedgerSync(ledger);
  return summarizeFromTotals(ledger.totals, ledger.records, ledger.budgetCapUsd);
}

export function checkSessionBudgetOrThrow(
  councilId: string,
  overrideCap?: number | null,
): void {
  const ledger = loadSessionUsageLedger(councilId);
  const effectiveCap =
    overrideCap !== undefined
      ? normalizeBudgetCapUsd(overrideCap)
      : ledger.budgetCapUsd;
  if (effectiveCap === null) return;
  const reserved = getReservedBudgetUsd(councilId);
  const projected = roundUsd(ledger.totals.totalCostUsd + reserved);
  if (projected >= effectiveCap) {
    throw new BudgetExceededError(councilId, effectiveCap, projected);
  }
}

export function hasRecordedIdempotencyKey(councilId: string, idempotencyKey: string): boolean {
  const cleanKey = normalizeIdempotencyKey(idempotencyKey);
  if (!cleanKey) return false;
  const ledger = loadSessionUsageLedger(councilId);
  return getOrCreateSeenKeyState(ledger).map.has(cleanKey);
}

export function recordSessionLlmUsage(params: {
  councilId: string;
  provider: LlmProviderId;
  model: string;
  agentName?: string;
  stage?: string;
  idempotencyKey?: string;
  usage?: LlmTokenUsage;
  promptChars?: number;
  completionChars?: number;
  truncated?: boolean;
  budgetCapUsd?: number | null;
}): { record: CostUsageRecord; summary: SessionUsageSummary; deduplicated: boolean } {
  const ledger = loadSessionUsageLedger(params.councilId);
  if (params.budgetCapUsd !== undefined && ledger.budgetCapUsd === null) {
    ledger.budgetCapUsd = normalizeBudgetCapUsd(params.budgetCapUsd);
  }

  const seenState = getOrCreateSeenKeyState(ledger);
  const seenMap = seenState.map;
  const cleanIdempotencyKey = normalizeIdempotencyKey(params.idempotencyKey);
  const existingId = cleanIdempotencyKey ? seenMap.get(cleanIdempotencyKey) : undefined;
  if (cleanIdempotencyKey && existingId) {
    // O(1) LRU recency refresh under MAX_SEEN_IDEMPOTENCY_KEYS.
    seenMap.delete(cleanIdempotencyKey);
    seenMap.set(cleanIdempotencyKey, existingId);
    seenState.cachedObj = null;
    const existingRecord =
      ledger.records.find((r) => r.id === existingId || r.idempotencyKey === cleanIdempotencyKey) ?? {
        id: existingId,
        timestamp: ledger.totals.updatedAt,
        provider: params.provider,
        model: params.model,
        ...(params.agentName ? { agentName: params.agentName } : {}),
        ...(params.stage ? { stage: params.stage } : {}),
        idempotencyKey: cleanIdempotencyKey,
        promptTokens: 0,
        completionTokens: 0,
        cachedTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        pricingSource: lookupModelPricing(params.provider, params.model).pricingSource,
      };
    const summary = summarizeFromTotals(ledger.totals, ledger.records, ledger.budgetCapUsd);
    return { record: existingRecord, summary, deduplicated: true };
  }

  let promptTokens = Number.isFinite(params.usage?.promptTokens)
    ? Math.max(0, Math.round(params.usage!.promptTokens!))
    : 0;
  let completionTokens = Number.isFinite(params.usage?.completionTokens)
    ? Math.max(0, Math.round(params.usage!.completionTokens!))
    : 0;
  const rawCachedTokens = Number.isFinite(params.usage?.cachedTokens)
    ? Math.max(0, Math.round(params.usage!.cachedTokens!))
    : 0;
  const reasoningTokens = params.usage?.reasoningTokens;
  let estimatedTokens = Boolean(params.usage?.estimated);

  if (!params.usage || (promptTokens === 0 && completionTokens === 0)) {
    promptTokens = estimateTokensFromChars(params.promptChars ?? 0);
    completionTokens = estimateTokensFromChars(params.completionChars ?? 0);
    estimatedTokens = true;
  }

  const cachedTokens = Math.min(promptTokens, rawCachedTokens);
  const totalTokens =
    Number.isFinite(params.usage?.totalTokens) && params.usage!.totalTokens! >= promptTokens + completionTokens
      ? params.usage!.totalTokens!
      : promptTokens + completionTokens;

  const { estimatedCostUsd, pricingSource } = estimateCallCostUsd({
    provider: params.provider,
    model: params.model,
    promptTokens,
    completionTokens,
    cachedTokens,
  });

  const record: CostUsageRecord = {
    id: `use-${crypto.randomBytes(4).toString('hex')}`,
    timestamp: new Date().toISOString(),
    provider: params.provider,
    model: params.model,
    ...(params.agentName ? { agentName: params.agentName } : {}),
    ...(params.stage ? { stage: params.stage } : {}),
    ...(cleanIdempotencyKey ? { idempotencyKey: cleanIdempotencyKey } : {}),
    promptTokens,
    completionTokens,
    cachedTokens,
    ...(reasoningTokens ? { reasoningTokens } : {}),
    totalTokens,
    estimatedCostUsd,
    pricingSource,
    ...(estimatedTokens ? { estimatedTokens: true } : {}),
    ...(params.truncated ? { truncated: true } : {}),
  };

  const wasExceeded =
    ledger.budgetCapUsd !== null && ledger.totals.totalCostUsd >= ledger.budgetCapUsd;
  applyRecordToTotals(ledger.totals, record, ledger.budgetCapUsd);
  const nowExceeded =
    ledger.budgetCapUsd !== null && ledger.totals.totalCostUsd >= ledger.budgetCapUsd;
  ledger.records.push(record);
  if (cleanIdempotencyKey) {
    seenMap.delete(cleanIdempotencyKey);
    seenMap.set(cleanIdempotencyKey, record.id);
    trimSeenKeyMap(seenMap);
    seenState.cachedObj = null;
  }
  if (ledger.records.length > MAX_PERSISTED_RECORDS + 256) {
    ledger.records = ledger.records.slice(-MAX_PERSISTED_RECORDS);
  }
  syncUsageSummaryFromLedger(ledger);
  if (nowExceeded && !wasExceeded) {
    persistLedgerSync(ledger);
  } else {
    schedulePersistLedgerAsync(ledger);
  }

  const summary = summarizeFromTotals(ledger.totals, ledger.records, ledger.budgetCapUsd);
  return { record, summary, deduplicated: false };
}

/**
 * Records a $0.00-billed exact cache hit or singleflight-coalesced call in `cacheSavings`
 * using `lookupModelPricing(provider, model)` WITHOUT incrementing `totalCostUsd`, `totalCalls`,
 * or any provider/model/agent/stage billing bucket (preserving `totalCostUsd === sum(byProvider.costUsd)`).
 */
export function recordSessionCacheSaving(params: {
  councilId: string;
  provider: LlmProviderId;
  model: string;
  kind: 'exact_response' | 'singleflight_coalesced';
  savedPromptTokens: number;
  savedCompletionTokens: number;
  budgetCapUsd?: number | null;
}): { savedUsd: number; summary: SessionUsageSummary } {
  const ledger = loadSessionUsageLedger(params.councilId);
  if (params.budgetCapUsd !== undefined && ledger.budgetCapUsd === null) {
    ledger.budgetCapUsd = normalizeBudgetCapUsd(params.budgetCapUsd);
  }

  const promptTokens = Number.isFinite(params.savedPromptTokens)
    ? Math.max(0, Math.round(params.savedPromptTokens))
    : 0;
  const completionTokens = Number.isFinite(params.savedCompletionTokens)
    ? Math.max(0, Math.round(params.savedCompletionTokens))
    : 0;

  const pricing = lookupModelPricing(params.provider, params.model);
  const rawSavedUsd =
    pricing.pricingSource === 'local_free'
      ? 0
      : (promptTokens * pricing.inputPer1M + completionTokens * pricing.outputPer1M) / 1_000_000;
  const savedUsd = roundUsd(rawSavedUsd);

  if (params.kind === 'exact_response') {
    ledger.totals.cacheSavings.exactResponseHits += 1;
  } else {
    ledger.totals.cacheSavings.singleflightCoalesced += 1;
  }
  ledger.totals.cacheSavings.savedPromptTokens += promptTokens;
  ledger.totals.cacheSavings.savedCompletionTokens += completionTokens;
  ledger.totals.cacheSavings.estimatedSavedUsd = roundUsd(
    ledger.totals.cacheSavings.estimatedSavedUsd + savedUsd,
  );
  ledger.totals.updatedAt = new Date().toISOString();

  schedulePersistLedgerAsync(ledger);
  const summary = summarizeFromTotals(ledger.totals, ledger.records, ledger.budgetCapUsd);
  return { savedUsd, summary };
}

export function getLoadedSessionCacheSavingsSnapshot(): {
  aggregate: CacheSavingsSummary;
  bySession: Record<string, CacheSavingsSummary>;
} {
  const aggregate = createEmptyCacheSavings();
  const bySession: Record<string, CacheSavingsSummary> = {};
  for (const [councilId, ledger] of ledgerCache.entries()) {
    const cs = normalizeCacheSavings(ledger.totals.cacheSavings);
    bySession[councilId] = cs;
    aggregate.exactResponseHits += cs.exactResponseHits;
    aggregate.singleflightCoalesced += cs.singleflightCoalesced;
    aggregate.providerPrefixHits += cs.providerPrefixHits;
    aggregate.savedPromptTokens += cs.savedPromptTokens;
    aggregate.savedCompletionTokens += cs.savedCompletionTokens;
    aggregate.providerCachedTokens += cs.providerCachedTokens;
    aggregate.estimatedSavedUsd = roundUsd(aggregate.estimatedSavedUsd + cs.estimatedSavedUsd);
  }
  return { aggregate, bySession };
}
