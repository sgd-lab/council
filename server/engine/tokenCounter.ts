import type { LlmProviderId } from '../../src/council/types';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import { estimateTokensFromChars } from '../costLedger';
import { resolveModelWindowAndPricing } from '../modelCatalog';

export interface ProviderTokenProfile {
  charsPerToken: number;
  messageOverhead: number;
  defaultSafetyMargin: number;
}

export const PROVIDER_TOKEN_PROFILES: Readonly<Record<LlmProviderId, ProviderTokenProfile>> = {
  anthropic: { charsPerToken: 3.5, messageOverhead: 4, defaultSafetyMargin: 1.1 },
  openai: { charsPerToken: 3.7, messageOverhead: 4, defaultSafetyMargin: 1.08 },
  openrouter: { charsPerToken: 3.7, messageOverhead: 4, defaultSafetyMargin: 1.08 },
  custom: { charsPerToken: 3.7, messageOverhead: 4, defaultSafetyMargin: 1.1 },
  gemini: { charsPerToken: 3.8, messageOverhead: 4, defaultSafetyMargin: 1.08 },
  ollama: { charsPerToken: 3.4, messageOverhead: 6, defaultSafetyMargin: 1.12 },
  lmstudio: { charsPerToken: 3.4, messageOverhead: 6, defaultSafetyMargin: 1.12 },
  subq: { charsPerToken: 3.4, messageOverhead: 6, defaultSafetyMargin: 1.12 },
  coarena: { charsPerToken: 3.4, messageOverhead: 6, defaultSafetyMargin: 1.12 },
  crowllm: { charsPerToken: 3.4, messageOverhead: 6, defaultSafetyMargin: 1.12 },
};

const CODE_JSON_MULTIPLIER = 1.15;
const CODE_JSON_PUNCT_THRESHOLD = 0.15;
const MIN_CALIBRATION = 0.75;
const MAX_CALIBRATION = 1.4;
const CALIBRATION_EMA_ALPHA = 0.35;
const DEFAULT_TOKEN_BUDGET_RATIO = 0.7;

const calibrationByProvider = new Map<LlmProviderId, number>();

export function clampCalibrationFactor(factor: number): number {
  if (!Number.isFinite(factor) || factor <= 0) return 1;
  return Math.max(MIN_CALIBRATION, Math.min(MAX_CALIBRATION, factor));
}

export function getProviderCalibrationFactor(provider: LlmProviderId): number {
  return calibrationByProvider.get(provider) ?? 1;
}

export function calibrateTokenEstimator(
  provider: LlmProviderId,
  estimatedPromptTokens: number,
  actualPromptTokens: number,
): number {
  if (
    !Number.isFinite(estimatedPromptTokens) ||
    !Number.isFinite(actualPromptTokens) ||
    estimatedPromptTokens < 16 ||
    actualPromptTokens <= 0
  ) {
    return getProviderCalibrationFactor(provider);
  }
  const observedRatio = clampCalibrationFactor(actualPromptTokens / estimatedPromptTokens);
  const existing = calibrationByProvider.get(provider);
  const updated =
    existing === undefined
      ? observedRatio
      : clampCalibrationFactor(existing * (1 - CALIBRATION_EMA_ALPHA) + observedRatio * CALIBRATION_EMA_ALPHA);
  const rounded = Math.round(updated * 1000) / 1000;
  calibrationByProvider.set(provider, rounded);
  return rounded;
}

export function resetTokenCalibration(provider?: LlmProviderId): void {
  if (provider) calibrationByProvider.delete(provider);
  else calibrationByProvider.clear();
}

export function isCodeOrJsonDense(text: string): boolean {
  if (!text || text.length < 40) return false;
  let punctCount = 0;
  const sampleLen = Math.min(text.length, 4000);
  for (let i = 0; i < sampleLen; i += 1) {
    const ch = text.charCodeAt(i);
    // {} [] () < > ; : = , " ' ` \ /
    if (
      ch === 123 || ch === 125 || ch === 91 || ch === 93 ||
      ch === 40 || ch === 41 || ch === 60 || ch === 62 ||
      ch === 59 || ch === 58 || ch === 61 || ch === 44 ||
      ch === 34 || ch === 39 || ch === 96 || ch === 92 || ch === 47
    ) {
      punctCount += 1;
    }
  }
  return punctCount / sampleLen > CODE_JSON_PUNCT_THRESHOLD;
}

export function estimateTextTokens(
  text: string,
  provider: LlmProviderId = 'gemini',
  options?: {
    safetyMargin?: number;
    applyCalibration?: boolean;
  },
): number {
  if (!text) return 0;
  const profile = PROVIDER_TOKEN_PROFILES[provider] ?? PROVIDER_TOKEN_PROFILES.custom;
  // Base anchored on costLedger.estimateTokensFromChars scaled to provider ratio
  const baseline4 = estimateTokensFromChars(text.length);
  const ratioAdjusted = Math.max(
    baseline4 * (4 / profile.charsPerToken),
    text.length / profile.charsPerToken,
  );
  const densityMult = isCodeOrJsonDense(text) ? CODE_JSON_MULTIPLIER : 1;
  const safetyMargin =
    options?.safetyMargin !== undefined && Number.isFinite(options.safetyMargin) && options.safetyMargin >= 1
      ? options.safetyMargin
      : profile.defaultSafetyMargin;
  const cal = options?.applyCalibration === false ? 1 : getProviderCalibrationFactor(provider);
  return Math.max(1, Math.ceil(ratioAdjusted * densityMult * safetyMargin * cal));
}

export function estimateMessageTokens(
  message: { role: string; content: string; name?: string },
  provider: LlmProviderId = 'gemini',
  options?: { safetyMargin?: number; applyCalibration?: boolean },
): number {
  const profile = PROVIDER_TOKEN_PROFILES[provider] ?? PROVIDER_TOKEN_PROFILES.custom;
  const bodyTokens = estimateTextTokens(message.content || '', provider, options);
  const nameTokens = message.name ? estimateTextTokens(message.name, provider, options) : 0;
  return profile.messageOverhead + bodyTokens + nameTokens;
}

export function estimateMessagesTokens(
  messages: Array<{ role: string; content: string; name?: string }>,
  provider: LlmProviderId = 'gemini',
  options?: { safetyMargin?: number; applyCalibration?: boolean },
): number {
  let total = 0;
  for (const m of messages) {
    total += estimateMessageTokens(m, provider, options);
  }
  return total;
}

export function clampTokenBudgetRatio(raw?: number | null): number {
  if (raw === undefined || raw === null || !Number.isFinite(raw)) {
    return DEFAULT_TOKEN_BUDGET_RATIO;
  }
  return Math.max(0.45, Math.min(0.9, raw));
}

export interface ContextBudgetLayerBreakdown {
  systemTokens: number;
  pinnedTokens: number;
  summaryTokens: number;
  recentTokens: number;
  recalledTokens: number;
  artifactTokens: number;
}

export interface ContextBudgetSnapshot {
  model: string;
  provider: LlmProviderId;
  inputTokenLimit: number;
  outputTokenLimit: number;
  contextWindowSource: 'live_api' | 'models_dev' | 'fallback';
  outputReserve: number;
  safetyReserve: number;
  usableInputBudget: number;
  tokenBudgetRatio: number;
  triggerThreshold: number;
  usedInputTokens: number;
  remainingInputTokens: number;
  utilization: number;
  utilizationPercent: number;
  shouldCompact: boolean;
  overBudget: boolean;
  calibrationFactor: number;
  layers: ContextBudgetLayerBreakdown;
}

export function computeContextBudget(params: {
  model: string;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  contextWindowSource?: 'live_api' | 'models_dev' | 'fallback';
  requestedMaxOutputTokens?: number;
  tokenBudgetRatio?: number | null;
  systemTokens?: number;
  pinnedTokens?: number;
  summaryTokens?: number;
  recentTokens?: number;
  recalledTokens?: number;
  artifactTokens?: number;
  safetyReserveFraction?: number;
}): ContextBudgetSnapshot {
  const provider = getProviderFromModelId(params.model);
  const resolved =
    params.inputTokenLimit && params.outputTokenLimit && params.contextWindowSource
      ? {
          inputTokenLimit: params.inputTokenLimit,
          outputTokenLimit: params.outputTokenLimit,
          source: params.contextWindowSource,
        }
      : resolveModelWindowAndPricing(params.model);

  const inputTokenLimit = Math.max(1024, Math.floor(params.inputTokenLimit ?? resolved.inputTokenLimit));
  const outputTokenLimit = Math.max(256, Math.floor(params.outputTokenLimit ?? resolved.outputTokenLimit));
  const contextWindowSource = params.contextWindowSource ?? resolved.source;

  const requestedMaxOutput = Math.max(
    256,
    Math.floor(params.requestedMaxOutputTokens ?? Math.min(8_192, outputTokenLimit)),
  );
  const outputReserve = Math.min(requestedMaxOutput, outputTokenLimit);
  const reserveFraction =
    params.safetyReserveFraction !== undefined && Number.isFinite(params.safetyReserveFraction)
      ? Math.max(0.02, Math.min(0.25, params.safetyReserveFraction))
      : 0.05;
  const safetyReserve = Math.max(512, Math.floor(inputTokenLimit * reserveFraction));
  const usableInputBudget = Math.max(1024, inputTokenLimit - outputReserve - safetyReserve);
  const tokenBudgetRatio = clampTokenBudgetRatio(params.tokenBudgetRatio);
  const triggerThreshold = Math.floor(usableInputBudget * tokenBudgetRatio + 1e-6);

  const nonNegInt = (v?: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.ceil(v) : 0);
  const layers: ContextBudgetLayerBreakdown = {
    systemTokens: nonNegInt(params.systemTokens),
    pinnedTokens: nonNegInt(params.pinnedTokens),
    summaryTokens: nonNegInt(params.summaryTokens),
    recentTokens: nonNegInt(params.recentTokens),
    recalledTokens: nonNegInt(params.recalledTokens),
    artifactTokens: nonNegInt(params.artifactTokens),
  };

  const usedInputTokens =
    layers.systemTokens +
    layers.pinnedTokens +
    layers.summaryTokens +
    layers.recentTokens +
    layers.recalledTokens +
    layers.artifactTokens;
  const remainingInputTokens = Math.max(0, usableInputBudget - usedInputTokens);
  const utilization = usableInputBudget > 0 ? usedInputTokens / usableInputBudget : 1;

  return {
    model: params.model,
    provider,
    inputTokenLimit,
    outputTokenLimit,
    contextWindowSource,
    outputReserve,
    safetyReserve,
    usableInputBudget,
    tokenBudgetRatio,
    triggerThreshold,
    usedInputTokens,
    remainingInputTokens,
    utilization: Math.round(utilization * 10_000) / 10_000,
    utilizationPercent: Math.round(utilization * 1000) / 10,
    shouldCompact: usedInputTokens >= triggerThreshold,
    overBudget: usedInputTokens > usableInputBudget,
    calibrationFactor: getProviderCalibrationFactor(provider),
    layers,
  };
}
