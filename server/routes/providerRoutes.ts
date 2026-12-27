import { Router, type Request, type Response } from 'express';
import {
  getCouncilSession,
  getCouncilUsage,
  getSessionStreamSeq,
  performCouncilBudgetAction,
  renameCouncilSession,
  updateCouncilBudgetCap,
  updateCouncilRoutingPreset,
} from '../councilEngine';
import {
  discoverOllamaModels,
  getLlmProviderStatuses,
  llmRateScheduler,
  syncLlmRatePoliciesFromStore,
  testApiKeyConnection,
  testCustomOpenAiEndpoint,
} from '../llmProviderClient';
import {
  buildProviderHealthReport,
  getReliabilitySettings,
  probeProvidersHealth,
  updateReliabilitySettings,
} from '../engine/providerReliability';
import {
  getRoutingSettings,
  normalizeRoutingPreset,
  ROUTING_PRESET_DESCRIPTORS,
  ROUTING_PRESET_IDS,
  updateRoutingSettings,
} from '../engine/costQualityRouter';
import { estimateResearchRunCost } from '../engine/costEstimator';
import { getSessionUsageSummary } from '../costLedger';
import {
  getCachedModelCatalog,
  invalidateModelCatalogCache,
  refreshLiveModelCatalog,
} from '../modelCatalog';
import {
  isApiKeyProviderId,
  listProviderKeySummaries,
  LLM_PROVIDER_IDS,
  setProviderKey,
} from '../providerKeyStore';
import { getResearchProviderStatuses } from '../researchMesh';
import type {
  LlmProviderId,
  ResearchMode,
  RoutingPresetId,
  SessionUsageSummary,
} from '../../src/council/types';

function formatUsageResponse(summary: SessionUsageSummary) {
  return {
    ...summary,
    // Convenience aliases agreed for frontend telemetry consumers
    costUsd: summary.totalCostUsd,
    budgetUsd: summary.budgetCapUsd,
  };
}

export function createProviderRouter(): Router {
  const router = Router();

  function wantsFullSession(req: Request): boolean {
    return (
      req.query.includeSession === '1' ||
      req.query.includeSession === 'true' ||
      req.query.full === '1'
    );
  }

  function attachStreamSeq(res: Response, councilId: string): number {
    const seq = getSessionStreamSeq(councilId);
    res.setHeader('X-Council-Stream-Seq', String(seq));
    return seq;
  }

  // Live Ollama model auto-discovery (GET /api/tags)
  router.get('/api/providers/ollama/models', async (req, res) => {
    try {
      const baseUrl =
        typeof req.query.baseUrl === 'string' && req.query.baseUrl.trim()
          ? req.query.baseUrl.trim()
          : undefined;
      const result = await discoverOllamaModels(baseUrl);
      res.json(result);
    } catch (err) {
      res.status(500).json({
        reachable: false,
        baseUrl: typeof req.query.baseUrl === 'string' ? req.query.baseUrl : 'http://127.0.0.1:11434',
        models: [],
        error: err instanceof Error ? err.message : 'Unable to query Ollama models.',
      });
    }
  });

  // Test any custom OpenAI-compatible endpoint (+ optional key + optional model ping)
  router.post('/api/providers/custom/test', async (req, res) => {
    try {
      const baseUrl = typeof req.body?.baseUrl === 'string' ? req.body.baseUrl.trim() : '';
      if (!baseUrl) {
        res.status(400).json({
          ok: false,
          baseUrl: '',
          latencyMs: 0,
          models: [],
          message: 'baseUrl is required.',
        });
        return;
      }
      const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : undefined;
      const model = typeof req.body?.model === 'string' ? req.body.model.trim() : undefined;
      const result = await testCustomOpenAiEndpoint({ baseUrl, apiKey, model });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        baseUrl: typeof req.body?.baseUrl === 'string' ? req.body.baseUrl : '',
        latencyMs: 0,
        models: [],
        message: err instanceof Error ? err.message : 'Custom endpoint test failed.',
      });
    }
  });

  // Live provider health telemetry (circuit breaker state, p50/p95 latency, success rate)
  router.get('/api/providers/health', (_req, res) => {
    try {
      syncLlmRatePoliciesFromStore();
      const models = getCachedModelCatalog().models;
      const report = buildProviderHealthReport(models, {
        getSchedulerSnapshot: (id, nowMs) => llmRateScheduler.getSnapshot(id, nowMs),
      });
      res.json(report);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to compute provider health report.',
      });
    }
  });

  // Opt-in active health probe (respects air-gap mode)
  router.post('/api/providers/health/probe', async (req, res) => {
    try {
      syncLlmRatePoliciesFromStore();
      const rawIds = Array.isArray(req.body?.providerIds)
        ? req.body.providerIds.map((v: unknown) => String(v).trim()).filter(Boolean)
        : undefined;
      const providerIds = rawIds?.filter((id: string): id is LlmProviderId =>
        (LLM_PROVIDER_IDS as readonly string[]).includes(id),
      );
      const results = await probeProvidersHealth({
        providerIds: providerIds && providerIds.length > 0 ? providerIds : undefined,
        testConnection: (providerId) => testApiKeyConnection(providerId),
      });
      const models = getCachedModelCatalog().models;
      const report = buildProviderHealthReport(models, {
        getSchedulerSnapshot: (id, nowMs) => llmRateScheduler.getSnapshot(id, nowMs),
      });
      res.json({ results, report });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Provider health probe failed.',
      });
    }
  });

  // Persisted reliability settings (fallback chains, timeouts, stall detection, JSON repair retries)
  router.get('/api/settings/reliability', (_req, res) => {
    try {
      res.json({ settings: getReliabilitySettings() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to read reliability settings.',
      });
    }
  });

  router.put('/api/settings/reliability', (req, res) => {
    try {
      const settings = updateReliabilitySettings(req.body ?? {});
      const models = getCachedModelCatalog().models;
      const report = buildProviderHealthReport(models, {
        getSchedulerSnapshot: (id, nowMs) => llmRateScheduler.getSnapshot(id, nowMs),
        settings,
      });
      res.json({ settings, report });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid reliability settings.',
      });
    }
  });

  // WS4: Persisted Cost & Quality Routing settings + cache controls
  router.get('/api/settings/routing', (_req, res) => {
    try {
      res.json({
        settings: getRoutingSettings(),
        presets: ROUTING_PRESET_DESCRIPTORS,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to read routing settings.',
      });
    }
  });

  router.put('/api/settings/routing', (req, res) => {
    try {
      const settings = updateRoutingSettings(req.body ?? {});
      res.json({
        settings,
        presets: ROUTING_PRESET_DESCRIPTORS,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid routing settings.',
      });
    }
  });

  // WS4: Deterministic pre-run cost estimate (supports both /api/councils/estimate-cost and /api/chat/estimate)
  const handleEstimateCost = (req: Request, res: Response) => {
    try {
      const body = req.body ?? {};
      const prompt = typeof body.prompt === 'string' ? body.prompt : '';
      const councilId = typeof body.councilId === 'string' ? body.councilId.trim() : '';
      const session = councilId ? getCouncilSession(councilId) : null;
      const rawPreset = typeof body.preset === 'string' ? body.preset.trim() : undefined;
      const preset: RoutingPresetId | undefined = rawPreset
        ? normalizeRoutingPreset(rawPreset)
        : session?.routingPreset;
      const researchMode: ResearchMode | undefined =
        body.researchMode === 'fast' || body.researchMode === 'deep'
          ? body.researchMode
          : session?.researchMode;
      const requestedModel =
        typeof body.model === 'string' && body.model.trim()
          ? body.model.trim()
          : session?.defaultModel;
      const corpusTokens =
        typeof body.corpusTokens === 'number' && Number.isFinite(body.corpusTokens)
          ? Math.max(0, body.corpusTokens)
          : undefined;
      const corpusDocCount =
        typeof body.corpusDocCount === 'number' && Number.isFinite(body.corpusDocCount)
          ? Math.max(0, body.corpusDocCount)
          : undefined;

      const sessionUsage = session
        ? getSessionUsageSummary(session.id, session.budgetCapUsd)
        : null;
      const budgetCapUsd = (() => {
        if (body.budgetCapUsd !== undefined) {
          if (body.budgetCapUsd === null || body.budgetCapUsd === '') return null;
          const parsed = Number(body.budgetCapUsd);
          return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
        }
        return sessionUsage?.budgetCapUsd ?? session?.budgetCapUsd ?? null;
      })();
      const currentSpendUsd =
        typeof body.currentSpendUsd === 'number' && Number.isFinite(body.currentSpendUsd)
          ? Math.max(0, body.currentSpendUsd)
          : (sessionUsage?.totalCostUsd ?? 0);

      const catalog = getCachedModelCatalog();
      const estimate = estimateResearchRunCost({
        prompt,
        preset,
        researchMode,
        requestedModel,
        corpusTokens,
        corpusDocCount,
        budgetCapUsd,
        currentSpendUsd,
        catalog: catalog.models,
      });
      res.json(estimate);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to estimate run cost.',
      });
    }
  };
  router.post('/api/councils/estimate-cost', handleEstimateCost);
  router.post('/api/chat/estimate', handleEstimateCost);

  // WS4: Per-session routing preset override
  router.post('/api/councils/:id/routing-preset', (req, res) => {
    const councilId = String(req.params.id ?? '');
    const rawPreset = req.body?.preset;
    let preset: RoutingPresetId | null;
    if (rawPreset === null || rawPreset === undefined || rawPreset === '') {
      preset = null;
    } else if (
      typeof rawPreset === 'string' &&
      (ROUTING_PRESET_IDS as readonly string[]).includes(rawPreset.trim())
    ) {
      preset = rawPreset.trim() as RoutingPresetId;
    } else {
      res.status(400).json({
        error: `preset must be one of: ${ROUTING_PRESET_IDS.join(', ')}, or null.`,
      });
      return;
    }
    const updated = updateCouncilRoutingPreset(councilId, preset);
    if (!updated) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const streamSeq = attachStreamSeq(res, updated.id);
    res.json({
      ok: true,
      routingPreset: updated.routingPreset ?? null,
      streamSeq,
      ...(wantsFullSession(req) ? { session: updated } : {}),
    });
  });

  // WS4: Live burn-down action (downgrade_fast | raise_cap | stop)
  router.post('/api/councils/:id/budget-action', (req, res) => {
    const councilId = String(req.params.id ?? '');
    const action = typeof req.body?.action === 'string' ? req.body.action.trim() : '';
    if (action !== 'downgrade_fast' && action !== 'raise_cap' && action !== 'stop') {
      res.status(400).json({
        error: "action must be one of 'downgrade_fast', 'raise_cap', or 'stop'.",
      });
      return;
    }
    const newCapUsd =
      req.body?.newCapUsd === null
        ? null
        : typeof req.body?.newCapUsd === 'number' && Number.isFinite(req.body.newCapUsd)
          ? req.body.newCapUsd
          : undefined;
    const raiseByPct =
      typeof req.body?.raiseByPct === 'number' && Number.isFinite(req.body.raiseByPct)
        ? req.body.raiseByPct
        : undefined;
    const result = performCouncilBudgetAction(councilId, {
      action,
      newCapUsd,
      raiseByPct,
    });
    if (!result) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const formattedUsage = formatUsageResponse(result.usage);
    const streamSeq = attachStreamSeq(res, result.session.id);
    res.json({
      ok: true,
      action: result.action,
      message: result.message,
      routingPreset: result.session.routingPreset ?? null,
      usage: formattedUsage,
      streamSeq,
      ...(wantsFullSession(req) ? { session: result.session } : {}),
    });
  });

  // Configure universal provider baseUrl + optional apiKey + rate limits
  router.put('/api/providers/:providerId/config', async (req, res) => {
    try {
      const providerId = String(req.params.providerId ?? '').trim();
      if (!isApiKeyProviderId(providerId)) {
        res.status(400).json({ error: `Unsupported provider ID: ${providerId}` });
        return;
      }
      const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : undefined;
      const baseUrl =
        req.body?.baseUrl === null
          ? null
          : typeof req.body?.baseUrl === 'string'
            ? req.body.baseUrl
            : undefined;
      const rawRpm = req.body?.rpmLimit !== undefined ? Number(req.body.rpmLimit) : undefined;
      const rawConc =
        req.body?.concurrencyLimit !== undefined ? Number(req.body.concurrencyLimit) : undefined;

      const key = setProviderKey(providerId, {
        ...(apiKey !== undefined ? { apiKey } : {}),
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(rawRpm !== undefined && Number.isFinite(rawRpm) ? { rpmLimit: rawRpm } : {}),
        ...(rawConc !== undefined && Number.isFinite(rawConc) ? { concurrencyLimit: rawConc } : {}),
      });

      syncLlmRatePoliciesFromStore();
      invalidateModelCatalogCache();
      const catalog = await refreshLiveModelCatalog(true);
      const { models, ...catalogMeta } = catalog;
      res.json({
        key,
        providers: getResearchProviderStatuses(),
        apiKeys: listProviderKeySummaries(),
        llmProviders: getLlmProviderStatuses(models),
        models,
        catalogMeta,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to save provider configuration.',
      });
    }
  });

  // Session token & USD cost telemetry
  router.get('/api/councils/:id/usage', (req, res) => {
    const summary = getCouncilUsage(String(req.params.id ?? ''));
    if (!summary) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    res.json(formatUsageResponse(summary));
  });

  // Set or clear hard USD budget cap (accepts both PATCH and PUT, budgetCapUsd or budgetUsd)
  const handleBudgetUpdate = (req: Request, res: Response) => {
    const councilId = String(req.params.id ?? '');
    const rawValue =
      req.body?.budgetCapUsd !== undefined ? req.body.budgetCapUsd : req.body?.budgetUsd;
    let parsedCap: number | null;
    if (rawValue === null || rawValue === undefined || rawValue === '') {
      parsedCap = null;
    } else {
      const num = Number(rawValue);
      if (!Number.isFinite(num) || num < 0) {
        res.status(400).json({ error: 'budgetCapUsd must be a positive number or null.' });
        return;
      }
      parsedCap = num === 0 ? null : num;
    }

    const summary = updateCouncilBudgetCap(councilId, parsedCap);
    if (!summary) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const formatted = formatUsageResponse(summary);
    res.json({
      ...formatted,
      usage: formatted,
    });
  };

  router.patch('/api/councils/:id/budget', handleBudgetUpdate);
  router.put('/api/councils/:id/budget', handleBudgetUpdate);

  // Rename council session title
  router.patch('/api/councils/:id', (req, res) => {
    try {
      const councilId = String(req.params.id ?? '');
      const title = typeof req.body?.title === 'string' ? req.body.title : '';
      if (!title.trim()) {
        res.status(400).json({ error: 'A non-empty title is required.' });
        return;
      }
      const updated = renameCouncilSession(councilId, title);
      if (!updated) {
        res.status(404).json({ error: 'Council session not found.' });
        return;
      }
      const streamSeq = attachStreamSeq(res, updated.session.id);
      res.json({
        ok: true,
        id: updated.session.id,
        title: updated.session.title,
        summary: updated.summary,
        streamSeq,
        ...(wantsFullSession(req) ? { session: updated.session } : {}),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to rename council session.',
      });
    }
  });

  return router;
}
