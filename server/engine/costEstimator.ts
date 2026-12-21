import type {
  CostEstimateResult,
  CostEstimateStageBreakdown,
  LlmProviderId,
  ModelCatalogEntry,
  ResearchMode,
  RoutingPresetId,
  RoutingSettings,
  RoutingTaskKind,
} from '../../src/council/types';
import { getResearchModeProfile, normalizeResearchMode } from '../../src/council/researchMode';
import { estimateCallCostUsd, estimateTokensFromChars, normalizeBudgetCapUsd } from '../costLedger';
import {
  getAllProviderConfiguredMap,
  getRoutingSettings,
  getUnhealthyProviderIds,
  normalizeRoutingPreset,
  resolveTaskModel,
} from './costQualityRouter';

function roundUsd(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 1_000_000) / 1_000_000;
}

export interface EstimateResearchRunCostParams {
  prompt: string;
  preset?: RoutingPresetId;
  researchMode?: ResearchMode;
  requestedModel?: string;
  corpusTokens?: number;
  corpusDocCount?: number;
  budgetCapUsd?: number | null;
  currentSpendUsd?: number;
  catalog: ModelCatalogEntry[];
  providerConfigured?: Partial<Record<LlmProviderId, boolean>>;
  unhealthyProviders?: Iterable<LlmProviderId>;
  airGapEnabled?: boolean;
  settings?: RoutingSettings;
}

export function estimateResearchRunCost(
  params: EstimateResearchRunCostParams,
): CostEstimateResult {
  const settings = params.settings ?? getRoutingSettings();
  const preset = params.preset ? normalizeRoutingPreset(params.preset) : settings.preset;
  const researchMode: ResearchMode = params.researchMode
    ? normalizeResearchMode(params.researchMode)
    : preset === 'fast'
      ? 'fast'
      : 'deep';
  const modeProfile = getResearchModeProfile(researchMode);
  const requestedModel = params.requestedModel?.trim() || 'gemini-4-hydrogen';
  const providerConfigured = params.providerConfigured ?? getAllProviderConfiguredMap();
  const unhealthyProviders = params.unhealthyProviders ?? getUnhealthyProviderIds();

  const promptTokens = estimateTokensFromChars(params.prompt?.trim().length ?? 0);
  const extraCorpusTokens = Math.max(0, Math.round(params.corpusTokens ?? 0));
  const corpusDocCount = Math.max(0, Math.round(params.corpusDocCount ?? 0));
  const corpusBonus = extraCorpusTokens > 0 ? Math.min(48_000, extraCorpusTokens) : corpusDocCount * 2_200;

  // Rigor multiplier scales iterative critique/synthesis depth for max_rigor vs fast
  const depthFactor = preset === 'max_rigor' ? 1.25 : preset === 'fast' ? 0.78 : 1.0;

  const routedModels: Partial<Record<RoutingTaskKind, string>> = {};
  const resolveFor = (task: RoutingTaskKind, preferDistinctFromModel?: string) => {
    const res = resolveTaskModel({
      task,
      requestedModel,
      preset,
      settings,
      catalog: params.catalog,
      providerConfigured,
      unhealthyProviders,
      airGapEnabled: params.airGapEnabled,
      preferDistinctFromModel,
    });
    routedModels[task] = res.model;
    return res;
  };

  const planRoute = resolveFor(preset === 'max_rigor' ? 'authoring' : 'scouting');
  const scoutRoute = resolveFor('scouting');
  const extractRoute = resolveFor('extraction');
  const synthRoute = resolveFor('synthesis');
  const auditRoute = resolveFor('audit', synthRoute.model);

  const trackCount = modeProfile.maxTracks;
  const scoutCalls = Math.max(2, Math.round(trackCount * modeProfile.scoutRounds * depthFactor));
  const extractCalls = Math.max(1, Math.round((modeProfile.runScoutSynthesis ? 1 : 0) + Math.min(12, Math.max(2, corpusDocCount || trackCount))));
  const synthCalls = modeProfile.useParallelChapterAuthors ? Math.max(2, trackCount + 1) : 1;
  const auditCalls = modeProfile.runAdversarialRemediation ? 2 : 1;

  const targetWordsAvg = (modeProfile.targetWordsMin + modeProfile.targetWordsMax) / 2;
  const synthOutTokens = Math.round(targetWordsAvg * 1.45 * depthFactor);

  const stageSpecs: Array<{
    stage: string;
    task: RoutingTaskKind;
    route: { model: string; provider: LlmProviderId };
    calls: number;
    inputTokens: number;
    outputTokens: number;
  }> = [
    {
      stage: 'planning',
      task: preset === 'max_rigor' ? 'authoring' : 'scouting',
      route: planRoute,
      calls: 1,
      inputTokens: Math.round(1_800 + promptTokens + Math.min(6_000, corpusBonus * 0.15)),
      outputTokens: Math.round((researchMode === 'fast' ? 750 : 1_400) * depthFactor),
    },
    {
      stage: 'scouting',
      task: 'scouting',
      route: scoutRoute,
      calls: scoutCalls,
      inputTokens: Math.round(scoutCalls * (2_200 + promptTokens * 0.3)),
      outputTokens: Math.round(scoutCalls * 550 * depthFactor),
    },
    {
      stage: 'extraction',
      task: 'extraction',
      route: extractRoute,
      calls: extractCalls,
      inputTokens: Math.round(extractCalls * 2_400 + corpusBonus * 0.6),
      outputTokens: Math.round(extractCalls * 480),
    },
    {
      stage: 'synthesis',
      task: 'synthesis',
      route: synthRoute,
      calls: synthCalls,
      inputTokens: Math.round(synthCalls * 4_500 + corpusBonus * 0.5 + promptTokens),
      outputTokens: synthOutTokens,
    },
    {
      stage: 'audit',
      task: 'audit',
      route: auditRoute,
      calls: auditCalls,
      inputTokens: Math.round(auditCalls * (synthOutTokens + 3_200)),
      outputTokens: Math.round(auditCalls * (researchMode === 'fast' ? 650 : 1_250) * depthFactor),
    },
  ];

  const stageBreakdown: CostEstimateStageBreakdown[] = [];
  let totalInput = 0;
  let totalOutput = 0;
  let expectedUsd = 0;

  for (const spec of stageSpecs) {
    const cost = estimateCallCostUsd({
      provider: spec.route.provider,
      model: spec.route.model,
      promptTokens: spec.inputTokens,
      completionTokens: spec.outputTokens,
    });
    const stageExpected = roundUsd(cost.estimatedCostUsd);
    const stageLow = roundUsd(stageExpected * 0.7);
    const stageHigh = roundUsd(stageExpected * 1.5);
    totalInput += spec.inputTokens;
    totalOutput += spec.outputTokens;
    expectedUsd = roundUsd(expectedUsd + stageExpected);
    stageBreakdown.push({
      stage: spec.stage,
      task: spec.task,
      model: spec.route.model,
      provider: spec.route.provider,
      calls: spec.calls,
      estimatedInputTokens: spec.inputTokens,
      estimatedOutputTokens: spec.outputTokens,
      lowUsd: stageLow,
      expectedUsd: stageExpected,
      highUsd: stageHigh,
      pricingSource: cost.pricingSource,
    });
  }

  const lowUsd = roundUsd(expectedUsd * 0.7);
  const highUsd = roundUsd(expectedUsd * 1.5);

  const budgetCapUsd = normalizeBudgetCapUsd(params.budgetCapUsd);
  const currentSpendUsd = Math.max(0, roundUsd(params.currentSpendUsd ?? 0));
  const remainingCapUsd =
    budgetCapUsd !== null ? roundUsd(Math.max(0, budgetCapUsd - currentSpendUsd)) : null;
  const exceedsCap = remainingCapUsd !== null && expectedUsd > remainingCapUsd;

  const durationLow =
    researchMode === 'fast'
      ? Math.round(25 * depthFactor)
      : Math.round(110 * depthFactor);
  const durationHigh =
    researchMode === 'fast'
      ? Math.round(70 * depthFactor)
      : Math.round(300 * depthFactor);

  return {
    lowUsd,
    expectedUsd,
    highUsd,
    estimatedInputTokens: totalInput,
    estimatedOutputTokens: totalOutput,
    estimatedDurationSec: { low: durationLow, high: durationHigh },
    stageBreakdown,
    routedModels,
    preset,
    researchMode,
    exceedsCap,
    budgetCapUsd,
    remainingCapUsd,
    disclaimer:
      'Range estimate based on preset, research mode, and corpus size; actual spend may vary with search depth and continuations. Hard cap remains authoritative.',
  };
}
