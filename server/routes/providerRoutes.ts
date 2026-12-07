import { Router, type Request, type Response } from 'express';
import {
  getCouncilUsage,
  renameCouncilSession,
  updateCouncilBudgetCap,
} from '../councilEngine';
import {
  discoverOllamaModels,
  getLlmProviderStatuses,
  syncLlmRatePoliciesFromStore,
  testCustomOpenAiEndpoint,
} from '../llmProviderClient';
import {
  invalidateModelCatalogCache,
  refreshLiveModelCatalog,
} from '../modelCatalog';
import {
  isApiKeyProviderId,
  listProviderKeySummaries,
  setProviderKey,
} from '../providerKeyStore';
import { getResearchProviderStatuses } from '../researchMesh';
import type { SessionUsageSummary } from '../../src/council/types';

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
      res.json({
        ok: true,
        id: updated.session.id,
        title: updated.session.title,
        summary: updated.summary,
        session: updated.session,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to rename council session.',
      });
    }
  });

  return router;
}
