import { memo, useEffect, useMemo, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  Gauge,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  ApiKeyProviderId,
  CouncilSession,
  KeyTestResult,
  LlmProviderId,
  LlmProviderStatus,
  ModelCatalogEntry,
  ModelCatalogMeta,
  ProviderKeySummary,
  ProviderRoutingMode,
  ProviderRoutingPolicy,
  ReasoningOverrideMode,
  ReasoningSource,
  ResearchProviderId,
  ResearchProviderStatus,
  SearchQueryResult,
} from '../council/types';
import { councilClient, type ProvidersSnapshotResponse } from '../council/client';
import { formatEffortLabel } from '../council/reasoningSupport';
import { COUNCIL_MOTION } from '../design/motion';
import { AnimatedCounter } from './AnimatedCounter';
import { CustomSelect, type SelectOption } from './CustomSelect';
import { SiteLogo } from './SiteLogo';

interface ProvidersViewProps {
  session: CouncilSession;
  providers: ResearchProviderStatus[];
  llmProviders?: LlmProviderStatus[];
  apiKeys?: ProviderKeySummary[];
  models: ModelCatalogEntry[];
  catalogMeta: ModelCatalogMeta | null;
  catalogRefreshing: boolean;
  onRefreshCatalog: (force?: boolean) => Promise<void>;
  onSnapshotUpdated?: (snapshot: ProvidersSnapshotResponse) => void;
  onModelsUpdated?: (models: ModelCatalogEntry[], meta: ModelCatalogMeta) => void;
  onUpdateVisibleModels: (visibleModelIds: string[]) => Promise<void>;
  onUpdatePolicy: (policy: ProviderRoutingPolicy) => Promise<void>;
}

type SourcesSubTab = 'vault' | 'models' | 'limits' | 'search';
type ProviderFilter = 'all' | LlmProviderId;

const SUB_TABS: Array<{ id: SourcesSubTab; label: string; icon: typeof KeyRound }> = [
  { id: 'vault', label: 'API Vault & Providers', icon: KeyRound },
  { id: 'models', label: 'Model Registry & Reasoning', icon: Cpu },
  { id: 'limits', label: 'Rate Limits & Pool', icon: Gauge },
  { id: 'search', label: 'Search Mesh & Sandbox', icon: Search },
];

const LLM_PROVIDER_LABELS: Record<LlmProviderId, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  openrouter: 'OpenRouter',
  ollama: 'Ollama (Local)',
  lmstudio: 'LM Studio (Local)',
  custom: 'Custom Endpoint',
  subq: 'SubQ.AI',
  coarena: 'Coarena.ai',
  crowllm: 'CrowLLM',
};

const LLM_PROVIDER_TIER_HINT: Record<LlmProviderId, string> = {
  openai: 'OpenAI API · GPT-4o, o3, o4-mini',
  anthropic: 'Anthropic Messages API · Claude 3.7 / 4',
  gemini: 'Google AI Studio · Native SDK',
  openrouter: 'OpenRouter · 300+ frontier & open models',
  ollama: 'Local Runtime · Zero-cost private models (no key required)',
  lmstudio: 'Local OpenAI-Compatible Server · Private on-device',
  custom: 'Any OpenAI-Compatible Endpoint (vLLM, Groq, DeepSeek, Azure)',
  subq: 'SubQ Credits · Savant & Snap',
  coarena: 'Free Tier + Multi-Model Mesh',
  crowllm: 'Free + Aggregator Endpoint',
};

const REASONING_OVERRIDE_OPTIONS: Array<SelectOption<ReasoningOverrideMode>> = [
  { value: 'auto', label: 'Auto-detect', description: 'Use live API / models.dev metadata' },
  { value: 'effort', label: 'Effort', description: 'Expose effort levels (low / med / high)' },
  { value: 'toggle', label: 'Toggle', description: 'Expose On / Off thinking switch' },
  { value: 'fixed', label: 'Fixed', description: 'Always-on internal thinking badge' },
  { value: 'none', label: 'Off', description: 'Hide thinking controls for this model' },
];

const REASONING_SOURCE_LABEL: Record<ReasoningSource, string> = {
  user_override: 'override',
  provider_api: 'provider api',
  models_dev: 'models.dev',
  snapshot: 'snapshot',
  unknown: 'unknown',
};

function formatSyncTime(iso?: string | null): string {
  if (!iso) return 'Not synced yet';
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatContextWindow(tokens?: number): string | null {
  if (!tokens || !Number.isFinite(tokens) || tokens <= 0) return null;
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M ctx`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}k ctx`;
  }
  return `${tokens} ctx`;
}

function stripProviderPrefix(modelId: string): string {
  return modelId.replace(/^(subq|coarena|crowllm):/i, '');
}

function formatReasoningSummary(model: ModelCatalogEntry): {
  label: string;
  toneClass: string;
} {
  const rs = model.reasoningSupport;
  if (!rs || !rs.supported || rs.mode === 'none') {
    return { label: 'None', toneClass: 'text-ink-faint' };
  }
  if (rs.mode === 'fixed') {
    return { label: 'Fixed', toneClass: 'text-ink-secondary' };
  }
  if (rs.mode === 'toggle') {
    return { label: 'Toggle: Off · On', toneClass: 'text-accent' };
  }
  const levels = rs.levels.length > 0 ? rs.levels.map(formatEffortLabel).join(' · ') : 'Auto';
  return { label: `Effort: ${levels}`, toneClass: 'text-ink' };
}

export const ProvidersView = memo(function ProvidersView({
  session,
  providers,
  llmProviders = [],
  apiKeys = [],
  models,
  catalogMeta,
  catalogRefreshing,
  onRefreshCatalog,
  onSnapshotUpdated,
  onModelsUpdated,
  onUpdateVisibleModels,
  onUpdatePolicy,
}: ProvidersViewProps) {
  const [activeSubTab, setActiveSubTab] = useState<SourcesSubTab>('vault');

  const [expandedKeyId, setExpandedKeyId] = useState<ApiKeyProviderId | null>(null);
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [baseUrlDrafts, setBaseUrlDrafts] = useState<Record<string, string>>({});
  const [ollamaDiscovery, setOllamaDiscovery] = useState<{
    loading: boolean;
    reachable?: boolean;
    models: Array<{ id: string; name?: string; sizeBytes?: number; parameterSize?: string }>;
    error?: string;
  }>({ loading: false, models: [] });
  const [keyVisible, setKeyVisible] = useState<Record<string, boolean>>({});
  const [keyBusyId, setKeyBusyId] = useState<string | null>(null);
  const [keyTestingId, setKeyTestingId] = useState<string | null>(null);
  const [keyTestResults, setKeyTestResults] = useState<Record<string, KeyTestResult>>({});
  const [vaultBanner, setVaultBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [modelQuery, setModelQuery] = useState('');
  const [providerFilter, setProviderFilter] = useState<ProviderFilter>('all');
  const [freeOnly, setFreeOnly] = useState(false);
  const [reasoningOnly, setReasoningOnly] = useState(false);
  const [chatVisibleOnly, setChatVisibleOnly] = useState(false);
  const [modelPrefsSaving, setModelPrefsSaving] = useState(false);
  const [modelPrefsError, setModelPrefsError] = useState<string | null>(null);
  const [overrideBusyModelId, setOverrideBusyModelId] = useState<string | null>(null);

  const [limitDrafts, setLimitDrafts] = useState<
    Record<string, { rpmLimit: string; concurrencyLimit: string }>
  >({});
  const [limitSavingId, setLimitSavingId] = useState<string | null>(null);
  const [limitBanner, setLimitBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [policySaving, setPolicySaving] = useState(false);
  const [testQuery, setTestQuery] = useState(
    'Perplexity Sonar Tavily xAI Context.dev search API 2026 benchmarks',
  );
  const [testProvider, setTestProvider] = useState<ProviderRoutingMode>('auto');
  const [testLoading, setTestLoading] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<SearchQueryResult | null>(null);

  useEffect(() => {
    void onRefreshCatalog(true);
  }, [onRefreshCatalog]);

  useEffect(() => {
    setLimitDrafts((prev) => {
      const next = { ...prev };
      for (const lp of llmProviders) {
        if (!next[lp.id]) {
          next[lp.id] = {
            rpmLimit: String(lp.rpmLimit),
            concurrencyLimit: String(lp.concurrencyLimit),
          };
        }
      }
      return next;
    });
  }, [llmProviders]);

  const policy = session.providerPolicy;
  const maxVisible = catalogMeta?.maxVisibleModels ?? 6;
  const visibleModelIds = useMemo(() => {
    const flagged = models.filter((m) => m.visibleInChat).map((m) => m.id);
    return flagged.length > 0 ? flagged : models.slice(0, maxVisible).map((m) => m.id);
  }, [models, maxVisible]);

  const visibleModelSet = useMemo(() => new Set(visibleModelIds), [visibleModelIds]);
  const enabledProviderSet = useMemo(() => new Set(policy.enabledProviders), [policy.enabledProviders]);

  const configuredSearchCount = useMemo(
    () => providers.reduce((count, p) => count + (p.configured ? 1 : 0), 0),
    [providers],
  );
  const configuredLlmCount = useMemo(
    () => llmProviders.reduce((count, p) => count + (p.configured ? 1 : 0), 0),
    [llmProviders],
  );
  const freeModelsCount = useMemo(
    () => models.reduce((count, m) => count + (m.isFree ? 1 : 0), 0),
    [models],
  );

  const llmKeySummaries = useMemo(
    () => apiKeys.filter((k) => k.category === 'llm'),
    [apiKeys],
  );
  const searchKeySummaries = useMemo(
    () => apiKeys.filter((k) => k.category === 'search'),
    [apiKeys],
  );
  const llmProviderById = useMemo(() => {
    const map = new Map<LlmProviderId, LlmProviderStatus>();
    for (const lp of llmProviders) map.set(lp.id, lp);
    return map;
  }, [llmProviders]);

  const filteredModels = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    return models.filter((m) => {
      const prov: LlmProviderId = m.provider ?? 'gemini';
      if (providerFilter !== 'all' && prov !== providerFilter) return false;
      if (freeOnly && !m.isFree) return false;
      if (reasoningOnly && (!m.reasoningSupport?.supported || m.reasoningSupport.mode === 'none')) {
        return false;
      }
      if (chatVisibleOnly && !visibleModelSet.has(m.id)) return false;
      if (q) {
        const hay = `${m.shortLabel} ${m.label} ${m.id} ${prov} ${m.description ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [models, providerFilter, freeOnly, reasoningOnly, chatVisibleOnly, visibleModelSet, modelQuery]);

  const routingOptions = useMemo<Array<SelectOption<ProviderRoutingMode>>>(
    () => [
      {
        value: 'auto',
        label: 'Auto-Route (Intent-Aware)',
        description: 'Picks best engine per query intent',
      },
      ...providers.map((p) => ({
        value: p.id as ProviderRoutingMode,
        label: `Pin: ${p.name}`,
        description: p.specialty,
      })),
    ],
    [providers],
  );

  const sandboxOptions = useMemo<Array<SelectOption<ProviderRoutingMode>>>(
    () => [
      { value: 'auto', label: 'Auto-Route' },
      ...providers.map((p) => ({ value: p.id as ProviderRoutingMode, label: p.name })),
    ],
    [providers],
  );

  const handleSaveKey = async (providerId: ApiKeyProviderId, entry?: ProviderKeySummary) => {
    const draft = (keyDrafts[providerId] ?? '').trim();
    const baseUrl = (baseUrlDrafts[providerId] ?? entry?.customBaseUrl ?? '').trim();
    const needsKey = entry?.requiresKey !== false;
    if (!draft && needsKey && !baseUrl) {
      setVaultBanner({ kind: 'err', text: 'Paste an API key before saving.' });
      return;
    }
    setVaultBanner(null);
    setKeyBusyId(providerId);
    try {
      const payload: { apiKey?: string; customBaseUrl?: string } = {};
      if (draft) payload.apiKey = draft;
      if (entry?.supportsCustomBaseUrl && baseUrl) payload.customBaseUrl = baseUrl;
      const res = await councilClient.saveProviderKey(providerId, payload);
      onSnapshotUpdated?.(res);
      setKeyDrafts((prev) => ({ ...prev, [providerId]: '' }));
      setVaultBanner({
        kind: 'ok',
        text: `Saved ${res.key.name} configuration (${res.key.maskedKey ?? (baseUrl || 'configured')}). Live catalog refreshed.`,
      });
      setExpandedKeyId(null);
    } catch (err) {
      setVaultBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Unable to save provider configuration.',
      });
    } finally {
      setKeyBusyId(null);
    }
  };

  const handleDiscoverOllama = async (baseUrl?: string) => {
    setOllamaDiscovery((prev) => ({ ...prev, loading: true, error: undefined }));
    try {
      const res = await councilClient.getOllamaModels(baseUrl);
      setOllamaDiscovery({
        loading: false,
        reachable: res.reachable,
        models: res.models ?? [],
        error: res.error,
      });
      if (res.reachable) {
        await onRefreshCatalog(true).catch(() => {});
      }
    } catch (err) {
      setOllamaDiscovery({
        loading: false,
        reachable: false,
        models: [],
        error: err instanceof Error ? err.message : 'Unable to reach Ollama daemon.',
      });
    }
  };

  const handleDeleteKey = async (providerId: ApiKeyProviderId, providerName: string) => {
    setVaultBanner(null);
    setKeyBusyId(providerId);
    try {
      const res = await councilClient.deleteProviderKey(providerId);
      onSnapshotUpdated?.(res);
      setKeyDrafts((prev) => ({ ...prev, [providerId]: '' }));
      setKeyTestResults((prev) => {
        const next = { ...prev };
        delete next[providerId];
        return next;
      });
      setVaultBanner({
        kind: 'ok',
        text: `Removed ${providerName} vault key. Falling back to environment if configured.`,
      });
    } catch (err) {
      setVaultBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Unable to remove API key.',
      });
    } finally {
      setKeyBusyId(null);
    }
  };

  const handleTestKey = async (providerId: ApiKeyProviderId, entry?: ProviderKeySummary) => {
    setVaultBanner(null);
    setKeyTestingId(providerId);
    try {
      const draft = (keyDrafts[providerId] ?? '').trim();
      const baseUrl = (baseUrlDrafts[providerId] ?? entry?.customBaseUrl ?? entry?.defaultBaseUrl ?? '').trim();
      if (providerId === 'custom' && baseUrl) {
        const res = await councilClient.testCustomProvider({
          baseUrl,
          apiKey: draft || undefined,
        });
        setKeyTestResults((prev) => ({
          ...prev,
          [providerId]: {
            ok: res.ok,
            providerId,
            latencyMs: res.latencyMs,
            message: res.message,
            discoveredModels: res.models?.length,
            sampleModels: res.models?.slice(0, 5),
          },
        }));
      } else {
        const result = await councilClient.testProviderKey(
          providerId,
          draft ? { apiKey: draft } : {},
        );
        setKeyTestResults((prev) => ({ ...prev, [providerId]: result }));
      }
    } catch (err) {
      setKeyTestResults((prev) => ({
        ...prev,
        [providerId]: {
          ok: false,
          providerId,
          latencyMs: 0,
          message: err instanceof Error ? err.message : 'Connection test failed.',
        },
      }));
    } finally {
      setKeyTestingId(null);
    }
  };

  const handleToggleVisibleModel = async (modelId: string) => {
    setModelPrefsError(null);
    const currentlyVisible = visibleModelSet.has(modelId);
    let next: string[];
    if (currentlyVisible) {
      if (visibleModelIds.length <= 1) {
        setModelPrefsError('Keep at least 1 model visible in the Chat selector.');
        return;
      }
      next = visibleModelIds.filter((id) => id !== modelId);
    } else {
      if (visibleModelIds.length >= maxVisible) {
        setModelPrefsError(
          `Maximum ${maxVisible} models can appear in Chat. Uncheck another model first.`,
        );
        return;
      }
      next = [...visibleModelIds, modelId];
    }

    setModelPrefsSaving(true);
    try {
      await onUpdateVisibleModels(next);
    } catch (err) {
      setModelPrefsError(err instanceof Error ? err.message : 'Unable to save visible models.');
    } finally {
      setModelPrefsSaving(false);
    }
  };

  const handleReasoningOverrideChange = async (
    modelId: string,
    mode: ReasoningOverrideMode,
  ) => {
    setModelPrefsError(null);
    setOverrideBusyModelId(modelId);
    try {
      const res = await councilClient.updateModelReasoningOverride({
        modelId,
        mode,
        ...(mode === 'effort' ? { levels: ['low', 'medium', 'high'] } : {}),
      });
      onModelsUpdated?.(res.models, res.catalogMeta);
    } catch (err) {
      setModelPrefsError(
        err instanceof Error ? err.message : 'Unable to update reasoning override.',
      );
    } finally {
      setOverrideBusyModelId(null);
    }
  };

  const handleSaveProviderLimits = async (providerId: LlmProviderId, providerName: string) => {
    const draft = limitDrafts[providerId];
    if (!draft) return;
    const rpmLimit = Number(draft.rpmLimit);
    const concurrencyLimit = Number(draft.concurrencyLimit);
    if (!Number.isFinite(rpmLimit) || rpmLimit < 1 || !Number.isFinite(concurrencyLimit) || concurrencyLimit < 1) {
      setLimitBanner({ kind: 'err', text: 'RPM and max concurrency must be positive numbers.' });
      return;
    }
    setLimitBanner(null);
    setLimitSavingId(providerId);
    try {
      const snapshot = await councilClient.updateProviderLimits(providerId, {
        rpmLimit: Math.round(rpmLimit),
        concurrencyLimit: Math.round(concurrencyLimit),
      });
      onSnapshotUpdated?.(snapshot);
      setLimitBanner({
        kind: 'ok',
        text: `Updated ${providerName} pool caps (${Math.round(rpmLimit)} req/min · ${Math.round(concurrencyLimit)}x parallel).`,
      });
    } catch (err) {
      setLimitBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Unable to update provider limits.',
      });
    } finally {
      setLimitSavingId(null);
    }
  };

  const handleModeChange = async (mode: ProviderRoutingMode) => {
    setPolicySaving(true);
    try {
      await onUpdatePolicy({ ...policy, mode });
    } finally {
      setPolicySaving(false);
    }
  };

  const handleToggleProvider = async (id: ResearchProviderId) => {
    if (id === 'google_search') return;
    const exists = enabledProviderSet.has(id);
    const next = exists
      ? policy.enabledProviders.filter((p) => p !== id)
      : [...policy.enabledProviders, id];
    setPolicySaving(true);
    try {
      await onUpdatePolicy({ ...policy, enabledProviders: next });
    } finally {
      setPolicySaving(false);
    }
  };

  const handleToggleFallback = async () => {
    setPolicySaving(true);
    try {
      await onUpdatePolicy({
        ...policy,
        fallbackToGoogleSearch: !policy.fallbackToGoogleSearch,
      });
    } finally {
      setPolicySaving(false);
    }
  };

  const handleRunTest = async (e: FormEvent) => {
    e.preventDefault();
    if (!testQuery.trim()) {
      setTestError('Enter a search query to test the research mesh.');
      return;
    }
    setTestError(null);
    setTestLoading(true);
    try {
      const res = await councilClient.testProviderSearch({
        query: testQuery.trim(),
        provider: testProvider,
        maxResults: 4,
      });
      setTestResult(res);
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Test query failed.');
    } finally {
      setTestLoading(false);
    }
  };

  const renderKeyRow = (entry: ProviderKeySummary) => {
    const isExpanded = expandedKeyId === entry.id;
    const isLlm = entry.category === 'llm';
    const llmStatus = isLlm ? llmProviderById.get(entry.id as LlmProviderId) : undefined;
    const testRes = keyTestResults[entry.id];
    const isTesting = keyTestingId === entry.id;
    const isBusy = keyBusyId === entry.id;
    const draft = keyDrafts[entry.id] ?? '';
    const baseUrlDraft = baseUrlDrafts[entry.id] ?? entry.customBaseUrl ?? entry.defaultBaseUrl ?? '';
    const isShowingSecret = Boolean(keyVisible[entry.id]);

    const sourceBadge =
      entry.isLocal
        ? { label: 'Local', cls: 'bg-done-tint text-signal-done border-done-border' }
        : entry.source === 'vault'
          ? { label: 'Vault', cls: 'bg-done-tint text-signal-done border-done-border' }
          : entry.source === 'env'
            ? { label: '.env', cls: 'bg-accent-tint text-accent border-hairline' }
            : { label: 'Not set', cls: 'bg-recessed text-ink-muted border-hairline' };

    return (
      <div
        key={entry.id}
        data-key-provider={entry.id}
        className="border-b border-hairline last:border-b-0 transition-colors"
      >
        <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3 hover:bg-desk/50 transition-colors">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13.5px] font-semibold text-ink">{entry.name}</span>
              <span
                className={`inline-flex items-center px-1.5 py-0.5 rounded border font-mono text-[10.5px] font-medium ${sourceBadge.cls}`}
              >
                {sourceBadge.label}
              </span>
              {isLlm && llmStatus && llmStatus.modelCount > 0 && (
                <span className="font-mono tabular-nums text-[11px] text-ink-muted">
                  {llmStatus.modelCount} models
                  {llmStatus.freeModelCount > 0 ? ` (${llmStatus.freeModelCount} free)` : ''}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] text-ink-secondary">
              <span>
                {isLlm
                  ? LLM_PROVIDER_TIER_HINT[entry.id as LlmProviderId] || entry.description
                  : entry.description}
              </span>
              <span aria-hidden="true" className="text-ink-faint">·</span>
              <code className="font-mono text-[11px] text-ink-muted">{entry.envVar}</code>
              {entry.maskedKey && (
                <>
                  <span aria-hidden="true" className="text-ink-faint">·</span>
                  <span className="font-mono tabular-nums text-[11px] text-ink">
                    {entry.maskedKey}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <a
              href={entry.consoleUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium text-ink-muted hover:text-accent hover:bg-desk transition-colors"
            >
              <span>Console</span>
              <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
            </a>

            <motion.button
              type="button"
              whileTap={COUNCIL_MOTION.tactileTap}
              onClick={() => setExpandedKeyId(isExpanded ? null : entry.id)}
              aria-expanded={isExpanded}
              data-testid={`configure-key-${entry.id}`}
              className={`px-3 py-1.5 rounded-lg text-[12px] font-medium transition-colors ${
                isExpanded ? 'btn-ink' : 'btn-subtle'
              }`}
            >
              {isExpanded ? 'Close' : entry.configured ? 'Manage Key' : 'Add Key'}
            </motion.button>
          </div>
        </div>

        <AnimatePresence initial={false}>
          {isExpanded && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={COUNCIL_MOTION.springDrawer}
              className="overflow-hidden bg-desk border-t border-hairline"
            >
              <div className="px-5 py-4 space-y-3">
                {entry.supportsCustomBaseUrl && (
                  <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
                    <div className="flex-1">
                      <label htmlFor={`baseurl-input-${entry.id}`} className="block text-[10.5px] font-mono uppercase tracking-wider text-ink-muted mb-1">
                        Endpoint Base URL {entry.isLocal ? '(Local Server)' : '(Optional Override)'}
                      </label>
                      <input
                        id={`baseurl-input-${entry.id}`}
                        type="url"
                        spellCheck={false}
                        value={baseUrlDraft}
                        onChange={(e) =>
                          setBaseUrlDrafts((prev) => ({ ...prev, [entry.id]: e.target.value }))
                        }
                        placeholder={entry.defaultBaseUrl || 'http://localhost:11434/v1'}
                        className="w-full bg-paper border border-hairline-strong focus:border-accent rounded-xl px-3.5 py-2 font-mono text-[12px] text-ink placeholder:text-ink-faint focus:outline-none transition-colors"
                      />
                    </div>
                    {entry.id === 'ollama' && (
                      <button
                        type="button"
                        disabled={ollamaDiscovery.loading}
                        onClick={() => void handleDiscoverOllama(baseUrlDraft || undefined)}
                        className="btn-subtle sm:mt-5 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-[12px] font-medium shrink-0 disabled:opacity-50"
                      >
                        {ollamaDiscovery.loading ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5 text-ink-muted" />
                        )}
                        <span>Discover Local Models</span>
                      </button>
                    )}
                  </div>
                )}

                {entry.id === 'ollama' && (ollamaDiscovery.models.length > 0 || ollamaDiscovery.error) && (
                  <div className="rounded-xl border border-hairline bg-paper p-3 space-y-2">
                    {ollamaDiscovery.error ? (
                      <p className="text-[11.5px] text-signal-error">{ollamaDiscovery.error}</p>
                    ) : (
                      <>
                        <div className="text-[11px] font-mono text-ink-muted">
                          Discovered {ollamaDiscovery.models.length} local Ollama model{ollamaDiscovery.models.length === 1 ? '' : 's'}:
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {ollamaDiscovery.models.map((m) => (
                            <span
                              key={m.id}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-desk border border-hairline font-mono text-[11px] text-ink"
                            >
                              <span>{m.name || m.id}</span>
                              {m.parameterSize && (
                                <span className="text-ink-muted text-[10px]">{m.parameterSize}</span>
                              )}
                            </span>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                )}

                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="relative flex-1">
                    <label htmlFor={`key-input-${entry.id}`} className="sr-only">
                      {entry.name} API Key
                    </label>
                    <input
                      id={`key-input-${entry.id}`}
                      type={isShowingSecret ? 'text' : 'password'}
                      autoComplete="off"
                      spellCheck={false}
                      value={draft}
                      onChange={(e) =>
                        setKeyDrafts((prev) => ({ ...prev, [entry.id]: e.target.value }))
                      }
                      placeholder={
                        entry.requiresKey === false
                          ? 'API key optional for local / custom server…'
                          : entry.configured
                            ? `Paste new ${entry.envVar} to rotate vault key…`
                            : `Paste ${entry.envVar}…`
                      }
                      className="w-full bg-paper border border-hairline-strong focus:border-accent rounded-xl pl-3.5 pr-10 py-2 font-mono text-[12.5px] text-ink placeholder:text-ink-faint focus:outline-none transition-colors"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setKeyVisible((prev) => ({ ...prev, [entry.id]: !prev[entry.id] }))
                      }
                      aria-label={isShowingSecret ? 'Hide API key' : 'Show API key'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-ink-muted hover:text-ink transition-colors"
                    >
                      {isShowingSecret ? (
                        <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <motion.button
                      type="button"
                      whileTap={COUNCIL_MOTION.tactileTap}
                      disabled={isTesting || (!draft.trim() && !entry.configured && entry.requiresKey !== false && !baseUrlDraft.trim())}
                      onClick={() => void handleTestKey(entry.id, entry)}
                      className="btn-subtle inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-[12px] font-medium disabled:opacity-45"
                    >
                      {isTesting ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" aria-hidden="true" />
                      ) : (
                        <Activity className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                      )}
                      <span>Test Connection</span>
                    </motion.button>

                    <motion.button
                      type="button"
                      whileTap={COUNCIL_MOTION.tactileTap}
                      disabled={isBusy || (!draft.trim() && !(entry.supportsCustomBaseUrl && baseUrlDraft.trim()))}
                      onClick={() => void handleSaveKey(entry.id, entry)}
                      className="btn-ink inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-[12px] font-medium disabled:opacity-45"
                    >
                      {isBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Check className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>{entry.requiresKey === false ? 'Save Endpoint' : 'Save Key'}</span>
                    </motion.button>

                    {entry.source === 'vault' && (
                      <motion.button
                        type="button"
                        whileTap={COUNCIL_MOTION.tactileTap}
                        disabled={isBusy}
                        onClick={() => void handleDeleteKey(entry.id, entry.name)}
                        title="Remove vault key"
                        aria-label={`Remove ${entry.name} vault key`}
                        className="p-2 rounded-xl border border-error-border bg-error-tint text-signal-error hover:opacity-85 transition-opacity disabled:opacity-45"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </motion.button>
                    )}
                  </div>
                </div>

                {testRes && (
                  <div
                    role="status"
                    className={`rounded-xl border px-3.5 py-2.5 text-[12px] space-y-1 ${
                      testRes.ok
                        ? 'bg-done-tint border-done-border text-ink'
                        : 'bg-error-tint border-error-border text-signal-error'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        {testRes.ok ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-signal-done shrink-0" aria-hidden="true" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 text-signal-error shrink-0" aria-hidden="true" />
                        )}
                        {testRes.message}
                      </span>
                      <span className="font-mono tabular-nums text-[11px] text-ink-muted">
                        {testRes.latencyMs}ms
                        {typeof testRes.discoveredModels === 'number'
                          ? ` · ${testRes.discoveredModels} models`
                          : ''}
                        {typeof testRes.detectedRpmLimit === 'number'
                          ? ` · ${testRes.detectedRpmLimit} RPM`
                          : ''}
                      </span>
                    </div>
                    {testRes.sampleModels && testRes.sampleModels.length > 0 && (
                      <div className="font-mono text-[11px] text-ink-secondary truncate">
                        Sample: {testRes.sampleModels.slice(0, 5).join(', ')}
                      </div>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-ink-muted">
                  <span>
                    Stored server-side in <code className="text-ink">.council-workspaces/provider_keys.json</code> (gitignored)
                  </span>
                  {entry.baseUrl && <span className="truncate">{entry.baseUrl}</span>}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  const modelsDevBadge =
    catalogMeta?.modelsDevSource === 'live_cache'
      ? 'models.dev · Live Cache'
      : catalogMeta?.modelsDevSource === 'snapshot'
        ? 'models.dev · Bundled Snapshot'
        : 'models.dev · Offline';

  return (
    <div className="max-w-5xl mx-auto px-5 sm:px-8 py-7 space-y-6" data-testid="providers-view">

      <section className="paper-sheet rounded-2xl p-6 sm:p-7 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5 max-w-2xl">
            <div className="inline-flex items-center gap-2 text-[11px] font-mono uppercase tracking-[0.07em] text-ink-muted">
              <ShieldCheck className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
              <span>Local Server Vault · Live Reasoning Registry</span>
            </div>
            <h1 className="font-editorial text-[26px] sm:text-[28px] font-medium tracking-[-0.025em] text-ink leading-tight">
              Sources &amp; Model Catalog
            </h1>
            <p className="text-[13px] text-ink-secondary leading-relaxed">
              Manage API keys for <strong className="text-ink font-semibold">SubQ.AI</strong>,{' '}
              <strong className="text-ink font-semibold">Coarena.ai</strong>,{' '}
              <strong className="text-ink font-semibold">CrowLLM</strong>, and{' '}
              <strong className="text-ink font-semibold">Gemini</strong> alongside retrieval engines,
              backend-verified reasoning capabilities, and live parallel rate limits.
            </p>
          </div>

          <motion.button
            type="button"
            whileTap={COUNCIL_MOTION.tactileTap}
            disabled={catalogRefreshing}
            onClick={() => void onRefreshCatalog(true)}
            aria-label="Sync live model catalog"
            data-testid="sync-live-catalog-btn"
            className="btn-subtle inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-[12.5px] font-medium shrink-0 disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-ink-muted ${catalogRefreshing ? 'animate-spin text-accent' : ''}`}
              aria-hidden="true"
            />
            <span>{catalogRefreshing ? 'Syncing…' : 'Sync Live Catalog'}</span>
          </motion.button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-4 border-t border-hairline">
          <div className="rounded-xl border border-hairline bg-desk px-3.5 py-2.5">
            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
              LLM Providers
            </div>
            <div className="mt-1 flex items-baseline gap-1 font-mono text-[18px] font-semibold text-ink tabular-nums">
              <AnimatedCounter value={configuredLlmCount} />
              <span className="text-[12px] font-normal text-ink-muted">
                / {llmProviders.length || 4} ready
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-hairline bg-desk px-3.5 py-2.5">
            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
              Discovered Models
            </div>
            <div className="mt-1 flex items-baseline gap-1.5 font-mono text-[18px] font-semibold text-ink tabular-nums">
              <AnimatedCounter value={models.length} />
              <span className="text-[11.5px] font-normal text-ink-muted">
                ({freeModelsCount} free)
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-hairline bg-desk px-3.5 py-2.5">
            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
              Search Engines
            </div>
            <div className="mt-1 flex items-baseline gap-1 font-mono text-[18px] font-semibold text-ink tabular-nums">
              <AnimatedCounter value={configuredSearchCount} />
              <span className="text-[12px] font-normal text-ink-muted">
                / {providers.length} active
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-hairline bg-desk px-3.5 py-2.5">
            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
              Reasoning Metadata
            </div>
            <div className="mt-1.5 text-[12px] font-mono font-medium text-ink truncate">
              {modelsDevBadge}
            </div>
            <div className="text-[10.5px] font-mono tabular-nums text-ink-faint mt-0.5 truncate">
              Synced {formatSyncTime(catalogMeta?.lastRefreshedAt)}
            </div>
          </div>
        </div>

        <div
          role="tablist"
          aria-label="Sources workspace sections"
          className="flex items-center gap-1 p-1 rounded-xl bg-desk border border-hairline overflow-x-auto"
        >
          {SUB_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeSubTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`sources-subtab-${tab.id}`}
                onClick={() => setActiveSubTab(tab.id)}
                className={`relative inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active ? 'text-ink' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="sources-subtab-pill"
                    transition={COUNCIL_MOTION.springSnappy}
                    className="absolute inset-0 rounded-lg bg-elevated border border-hairline-strong shadow-xs"
                    aria-hidden="true"
                  />
                )}
                <Icon className="w-3.5 h-3.5 relative z-10" aria-hidden="true" />
                <span className="relative z-10">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      <AnimatePresence mode="wait">
        <motion.div
          key={activeSubTab}
          initial={COUNCIL_MOTION.panelTransition.initial}
          animate={COUNCIL_MOTION.panelTransition.animate}
          exit={COUNCIL_MOTION.panelTransition.exit}
          transition={COUNCIL_MOTION.panelTransition.transition}
          className="space-y-6"
        >

          {activeSubTab === 'vault' && (
            <>
              <AnimatePresence initial={false}>
                {vaultBanner && (
                  <motion.div
                    role="status"
                    initial={{ opacity: 0, y: -6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={COUNCIL_MOTION.springSnappy}
                    className={`rounded-xl border px-4 py-3 text-[12.5px] flex items-center justify-between gap-3 ${
                      vaultBanner.kind === 'ok'
                        ? 'bg-done-tint border-done-border text-ink'
                        : 'bg-error-tint border-error-border text-signal-error'
                    }`}
                  >
                    <span>{vaultBanner.text}</span>
                    <button
                      type="button"
                      onClick={() => setVaultBanner(null)}
                      className="text-[11px] font-mono text-ink-muted hover:text-ink"
                    >
                      Dismiss
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>

              <section className="paper-sheet rounded-2xl overflow-hidden">
                <div className="px-5 py-4 border-b border-hairline flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <h2 className="text-[14.5px] font-semibold text-ink">
                      LLM Inference Providers
                    </h2>
                    <p className="text-[12px] text-ink-muted mt-0.5">
                      Keys saved here activate immediately without restarting the server and override{' '}
                      <code className="font-mono text-[11px] text-ink">.env</code>.
                    </p>
                  </div>
                  <span className="font-mono tabular-nums text-[11px] text-ink-muted">
                    {configuredLlmCount} of {llmKeySummaries.length || 4} configured
                  </span>
                </div>
                <div>{llmKeySummaries.map(renderKeyRow)}</div>
              </section>

              <section className="paper-sheet rounded-2xl overflow-hidden">
                <div className="px-5 py-4 border-b border-hairline flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <h2 className="text-[14.5px] font-semibold text-ink">
                      Search &amp; Web Extraction Keys
                    </h2>
                    <p className="text-[12px] text-ink-muted mt-0.5">
                      Optional high-throughput web search and scraping keys (OpenAlex, arXiv, PubMed, Crossref, and Context.dev require no key).
                    </p>
                  </div>
                  <span className="font-mono tabular-nums text-[11px] text-ink-muted">
                    {searchKeySummaries.filter((k) => k.configured).length} of{' '}
                    {searchKeySummaries.length} configured
                  </span>
                </div>
                <div>{searchKeySummaries.map(renderKeyRow)}</div>
              </section>
            </>
          )}

          {activeSubTab === 'models' && (
            <section
              aria-labelledby="models-heading"
              className="paper-sheet rounded-2xl overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-hairline space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 id="models-heading" className="text-[14.5px] font-semibold text-ink">
                      Model Registry &amp; Reasoning Support
                    </h2>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 mt-0.5 text-[11.5px] font-mono tabular-nums text-ink-muted">
                      <span className="text-ink font-medium">
                        {visibleModelIds.length} / {maxVisible} shown in Chat
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{filteredModels.length} matching models</span>
                      <span aria-hidden="true">·</span>
                      <span>{modelsDevBadge}</span>
                      {(modelPrefsSaving || overrideBusyModelId) && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-accent">Saving…</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search
                        className="w-3.5 h-3.5 text-ink-faint absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                        aria-hidden="true"
                      />
                      <input
                        type="text"
                        data-search-input="true"
                        value={modelQuery}
                        onChange={(e) => setModelQuery(e.target.value)}
                        placeholder="Filter models or IDs…"
                        aria-label="Filter models"
                        className="w-56 bg-desk focus:bg-paper border border-hairline focus:border-accent rounded-lg pl-8 pr-3 py-1.5 text-[12.5px] text-ink placeholder:text-ink-faint focus:outline-none transition-colors"
                      />
                    </div>

                    <div
                      role="group"
                      aria-label="Filter by provider"
                      className="inline-flex flex-wrap items-center p-0.5 rounded-lg bg-desk border border-hairline"
                    >
                      {(
                        [
                          { id: 'all', label: 'All' },
                          { id: 'openai', label: 'OpenAI' },
                          { id: 'anthropic', label: 'Anthropic' },
                          { id: 'gemini', label: 'Gemini' },
                          { id: 'openrouter', label: 'OpenRouter' },
                          { id: 'ollama', label: 'Ollama' },
                          { id: 'lmstudio', label: 'LM Studio' },
                          { id: 'custom', label: 'Custom' },
                          { id: 'subq', label: 'SubQ' },
                          { id: 'coarena', label: 'Coarena' },
                          { id: 'crowllm', label: 'CrowLLM' },
                        ] as Array<{ id: ProviderFilter; label: string }>
                      ).map((opt) => {
                        const active = providerFilter === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setProviderFilter(opt.id)}
                            className={`relative px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors ${
                              active ? 'text-ink' : 'text-ink-muted hover:text-ink'
                            }`}
                          >
                            {active && (
                              <motion.span
                                layoutId="model-provider-filter"
                                transition={COUNCIL_MOTION.springSnappy}
                                className="absolute inset-0 rounded-md bg-elevated border border-hairline-strong shadow-xs"
                                aria-hidden="true"
                              />
                            )}
                            <span className="relative z-10">{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {[
                      {
                        label: 'Free only',
                        active: freeOnly,
                        toggle: () => setFreeOnly((v) => !v),
                      },
                      {
                        label: 'Reasoning only',
                        active: reasoningOnly,
                        toggle: () => setReasoningOnly((v) => !v),
                      },
                      {
                        label: 'Chat visible',
                        active: chatVisibleOnly,
                        toggle: () => setChatVisibleOnly((v) => !v),
                      },
                    ].map((chip) => (
                      <button
                        key={chip.label}
                        type="button"
                        aria-pressed={chip.active}
                        onClick={chip.toggle}
                        className={`px-2.5 py-1 rounded-lg border text-[11.5px] font-medium transition-colors ${
                          chip.active
                            ? 'bg-ink text-paper border-ink'
                            : 'bg-desk text-ink-secondary border-hairline hover:border-hairline-strong hover:text-ink'
                        }`}
                      >
                        {chip.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <AnimatePresence initial={false}>
                {modelPrefsError && (
                  <motion.div
                    role="alert"
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={COUNCIL_MOTION.springSnappy}
                    className="overflow-hidden"
                  >
                    <div className="px-5 py-2.5 border-b border-error-border bg-error-tint text-[12px] text-signal-error">
                      {modelPrefsError}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-[12.5px]">
                  <thead>
                    <tr className="border-b border-hairline bg-desk text-[11px] font-mono uppercase tracking-[0.04em] text-ink-muted">
                      <th className="py-2.5 pl-5 pr-3 font-medium whitespace-nowrap">Chat</th>
                      <th className="py-2.5 px-3 font-medium">Model</th>
                      <th className="py-2.5 px-3 font-medium whitespace-nowrap">Provider</th>
                      <th className="py-2.5 px-3 font-medium whitespace-nowrap">Reasoning Support</th>
                      <th className="py-2.5 pl-3 pr-5 font-medium whitespace-nowrap">Override</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline">
                    {filteredModels.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-10 text-center text-[13px] text-ink-muted">
                          No models match the active filters.
                        </td>
                      </tr>
                    ) : (
                      filteredModels.map((m) => {
                        const isVisible = visibleModelSet.has(m.id);
                        const atLimit = !isVisible && visibleModelIds.length >= maxVisible;
                        const prov: LlmProviderId = m.provider ?? 'gemini';
                        const reasoningInfo = formatReasoningSummary(m);
                        const ctxLabel = formatContextWindow(m.inputTokenLimit);
                        const currentOverride: ReasoningOverrideMode =
                          m.reasoningOverride?.mode ?? 'auto';
                        const provenance = m.reasoningSupport?.source ?? 'unknown';

                        return (
                          <tr
                            key={m.id}
                            className={`transition-colors ${
                              isVisible
                                ? 'bg-paper hover:bg-desk/70'
                                : 'bg-desk/40 hover:bg-recessed/50'
                            }`}
                          >
                            <td className="py-3 pl-5 pr-3 whitespace-nowrap">
                              <label className="inline-flex items-center gap-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={isVisible}
                                  disabled={modelPrefsSaving || atLimit}
                                  onChange={() => void handleToggleVisibleModel(m.id)}
                                  aria-label={`Show ${m.shortLabel} in chat model dropdown`}
                                  title={
                                    atLimit
                                      ? `Maximum ${maxVisible} models shown in Chat — uncheck another first`
                                      : isVisible
                                        ? 'Visible in Chat dropdown'
                                        : 'Hidden from Chat dropdown'
                                  }
                                  className="rounded border-hairline-strong accent-ink disabled:opacity-40"
                                />
                                <span
                                  className={`font-mono text-[11px] ${
                                    isVisible ? 'text-ink font-medium' : 'text-ink-faint'
                                  }`}
                                >
                                  {isVisible ? 'Shown' : 'Hidden'}
                                </span>
                              </label>
                            </td>

                            <td className="py-3 px-3 min-w-[200px]">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium text-ink">{m.shortLabel}</span>
                                {m.isFree && (
                                  <span className="px-1.5 py-0.5 rounded border border-done-border bg-done-tint font-mono text-[10px] font-medium text-signal-done">
                                    Free
                                  </span>
                                )}
                                {ctxLabel && (
                                  <span className="font-mono tabular-nums text-[10.5px] text-ink-faint">
                                    {ctxLabel}
                                  </span>
                                )}
                              </div>
                              <div className="font-mono text-[11px] text-ink-muted truncate max-w-[280px]">
                                {stripProviderPrefix(m.id)}
                              </div>
                            </td>

                            <td className="py-3 px-3 font-mono text-[11.5px] whitespace-nowrap">
                              <span
                                className={
                                  prov === 'gemini' ? 'text-ink-secondary' : 'text-accent font-medium'
                                }
                              >
                                {LLM_PROVIDER_LABELS[prov]}
                              </span>
                            </td>

                            <td className="py-3 px-3 whitespace-nowrap">
                              <div className={`font-mono text-[11.5px] ${reasoningInfo.toneClass}`}>
                                {reasoningInfo.label}
                              </div>
                              <div className="font-mono text-[10px] text-ink-faint mt-0.5">
                                source: {REASONING_SOURCE_LABEL[provenance]}
                              </div>
                            </td>

                            <td className="py-3 pl-3 pr-5 whitespace-nowrap">
                              <CustomSelect
                                ariaLabel={`Reasoning override for ${m.shortLabel}`}
                                value={currentOverride}
                                options={REASONING_OVERRIDE_OPTIONS}
                                size="sm"
                                align="right"
                                minMenuWidth="w-56"
                                disabled={overrideBusyModelId === m.id}
                                onChange={(mode) => void handleReasoningOverrideChange(m.id, mode)}
                              />
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {activeSubTab === 'limits' && (
            <section className="space-y-4">
              <AnimatePresence initial={false}>
                {limitBanner && (
                  <motion.div
                    role="status"
                    initial={{ opacity: 0, y: -6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={COUNCIL_MOTION.springSnappy}
                    className={`rounded-xl border px-4 py-3 text-[12.5px] flex items-center justify-between gap-3 ${
                      limitBanner.kind === 'ok'
                        ? 'bg-done-tint border-done-border text-ink'
                        : 'bg-error-tint border-error-border text-signal-error'
                    }`}
                  >
                    <span>{limitBanner.text}</span>
                    <button
                      type="button"
                      onClick={() => setLimitBanner(null)}
                      className="text-[11px] font-mono text-ink-muted hover:text-ink"
                    >
                      Dismiss
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {llmProviders.map((lp) => {
                  const pct =
                    lp.rpmLimit > 0 ? Math.min(100, Math.round((lp.rpmUsed / lp.rpmLimit) * 100)) : 0;
                  const barColor =
                    pct >= 95
                      ? 'bg-signal-error'
                      : pct >= 75
                        ? 'bg-signal-warn'
                        : 'bg-accent';
                  const cooldownSecs = lp.cooldownUntil
                    ? Math.max(0, Math.ceil((Date.parse(lp.cooldownUntil) - Date.now()) / 1000))
                    : 0;
                  const draft = limitDrafts[lp.id] ?? {
                    rpmLimit: String(lp.rpmLimit),
                    concurrencyLimit: String(lp.concurrencyLimit),
                  };
                  const slots = Math.min(10, Math.max(1, lp.concurrencyLimit));
                  const provenanceLabel =
                    lp.limitSource === 'headers'
                      ? 'Live headers'
                      : lp.limitSource === 'custom'
                        ? 'Custom cap'
                        : 'Default';

                  const healthBadge =
                    cooldownSecs > 0 || lp.health === 'cooldown'
                      ? {
                          label: cooldownSecs > 0 ? `Cooldown ${cooldownSecs}s` : 'Cooldown',
                          cls: 'bg-warn-tint text-signal-warn border-warn-border',
                        }
                      : !lp.configured || lp.health === 'unconfigured'
                        ? {
                            label: 'Unconfigured',
                            cls: 'bg-recessed text-ink-muted border-hairline',
                          }
                        : lp.health === 'degraded'
                          ? {
                              label: 'Degraded',
                              cls: 'bg-error-tint text-signal-error border-error-border',
                            }
                          : {
                              label: 'Healthy',
                              cls: 'bg-done-tint text-signal-done border-done-border',
                            };

                  return (
                    <div
                      key={lp.id}
                      data-limit-provider={lp.id}
                      className="paper-sheet rounded-2xl p-5 flex flex-col justify-between gap-4"
                    >
                      <div className="space-y-3.5">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <div className="flex items-center gap-2">
                              <h3 className="text-[14.5px] font-semibold text-ink">{lp.name}</h3>
                              <span
                                className={`inline-flex items-center px-1.5 py-0.5 rounded border font-mono text-[10.5px] font-medium ${healthBadge.cls}`}
                              >
                                {healthBadge.label}
                              </span>
                            </div>
                            <div className="font-mono tabular-nums text-[11px] text-ink-muted mt-0.5">
                              {lp.modelCount} models · {provenanceLabel}
                              {typeof lp.lastLatencyMs === 'number' ? ` · ${lp.lastLatencyMs}ms` : ''}
                            </div>
                          </div>
                          <SlidersHorizontal
                            className="w-4 h-4 text-ink-faint shrink-0 mt-0.5"
                            aria-hidden="true"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between font-mono tabular-nums text-[11.5px]">
                            <span className="text-ink-muted">Requests / min</span>
                            <span className="text-ink font-medium">
                              {lp.rpmUsed} / {lp.rpmLimit} RPM
                            </span>
                          </div>
                          <div className="h-2 w-full rounded-full bg-recessed overflow-hidden border border-hairline">
                            <motion.div
                              initial={false}
                              animate={{ width: `${pct}%` }}
                              transition={COUNCIL_MOTION.springTactile}
                              className={`h-full rounded-full ${barColor}`}
                            />
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between font-mono tabular-nums text-[11.5px]">
                            <span className="text-ink-muted">Parallel slots</span>
                            <span className="text-ink font-medium">
                              {lp.inFlight} / {lp.concurrencyLimit} active
                            </span>
                          </div>
                          <div className="flex items-center gap-1">
                            {Array.from({ length: slots }).map((_, idx) => {
                              const occupied = idx < lp.inFlight;
                              return (
                                <span
                                  key={idx}
                                  className={`h-2 flex-1 rounded-sm border transition-colors ${
                                    occupied
                                      ? 'bg-signal-active border-signal-active'
                                      : 'bg-desk border-hairline'
                                  }`}
                                />
                              );
                            })}
                          </div>
                        </div>

                        {lp.lastError && (
                          <div className="rounded-lg border border-error-border bg-error-tint px-3 py-1.5 font-mono text-[11px] text-signal-error truncate">
                            {lp.lastError}
                          </div>
                        )}
                      </div>

                      <div className="pt-3.5 border-t border-hairline flex flex-wrap items-end gap-2.5">
                        <label className="flex-1 min-w-[92px] space-y-1">
                          <span className="block text-[10.5px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                            RPM Cap
                          </span>
                          <input
                            type="number"
                            min={1}
                            max={2000}
                            value={draft.rpmLimit}
                            onChange={(e) =>
                              setLimitDrafts((prev) => ({
                                ...prev,
                                [lp.id]: { ...draft, rpmLimit: e.target.value },
                              }))
                            }
                            className="w-full bg-desk focus:bg-paper border border-hairline focus:border-accent rounded-lg px-2.5 py-1.5 font-mono tabular-nums text-[12.5px] text-ink focus:outline-none"
                          />
                        </label>

                        <label className="flex-1 min-w-[92px] space-y-1">
                          <span className="block text-[10.5px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                            Max Parallel
                          </span>
                          <input
                            type="number"
                            min={1}
                            max={64}
                            value={draft.concurrencyLimit}
                            onChange={(e) =>
                              setLimitDrafts((prev) => ({
                                ...prev,
                                [lp.id]: { ...draft, concurrencyLimit: e.target.value },
                              }))
                            }
                            className="w-full bg-desk focus:bg-paper border border-hairline focus:border-accent rounded-lg px-2.5 py-1.5 font-mono tabular-nums text-[12.5px] text-ink focus:outline-none"
                          />
                        </label>

                        <motion.button
                          type="button"
                          whileTap={COUNCIL_MOTION.tactileTap}
                          disabled={limitSavingId === lp.id}
                          onClick={() => void handleSaveProviderLimits(lp.id, lp.name)}
                          className="btn-subtle px-3 py-1.5 rounded-lg text-[12px] font-medium h-[34px] disabled:opacity-45"
                        >
                          {limitSavingId === lp.id ? 'Saving…' : 'Save Caps'}
                        </motion.button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {activeSubTab === 'search' && (
            <>
              <section className="paper-sheet rounded-2xl p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex flex-wrap items-center gap-4">
                    <CustomSelect
                      id="routing-mode-select"
                      ariaLabel="Routing mode"
                      prefix="Routing:"
                      value={policy.mode}
                      options={routingOptions}
                      size="md"
                      minMenuWidth="w-72"
                      onChange={handleModeChange}
                    />

                    <label className="inline-flex items-center gap-2 text-[12.5px] text-ink-secondary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={policy.fallbackToGoogleSearch}
                        onChange={handleToggleFallback}
                        className="rounded border-hairline-strong accent-ink"
                      />
                      Auto-fallback to Google Search grounding when unset or rate-limited
                    </label>
                  </div>
                  {policySaving && (
                    <span className="font-mono text-[11.5px] text-accent">Saving…</span>
                  )}
                </div>
              </section>

              <section
                aria-labelledby="providers-table-heading"
                className="paper-sheet rounded-2xl overflow-hidden"
              >
                <div className="px-6 py-4 border-b border-hairline flex flex-wrap items-baseline justify-between gap-2">
                  <h2 id="providers-table-heading" className="text-[14px] font-semibold text-ink">
                    Configured Retrieval Engines ({providers.length})
                  </h2>
                  <div className="flex items-center gap-3 text-[11.5px] text-ink-muted">
                    <span className="inline-flex items-center gap-1">
                      <ShieldCheck className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
                      Server Secrets Only
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {configuredSearchCount} of {providers.length} active
                    </span>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-[12.5px]">
                    <thead>
                      <tr className="border-b border-hairline bg-desk text-[11px] text-ink-muted">
                        <th className="py-2.5 pl-5 pr-2 font-medium w-14">Use</th>
                        <th className="py-2.5 px-3 font-medium">Provider &amp; Secret</th>
                        <th className="py-2.5 px-3 font-medium whitespace-nowrap">Status</th>
                        <th className="py-2.5 px-3 font-medium whitespace-nowrap">Rate Pool</th>
                        <th className="py-2.5 pl-3 pr-5 font-medium">Specialty &amp; Endpoint</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-hairline">
                      {providers.map((p) => {
                        const enabled = enabledProviderSet.has(p.id);
                        const cooldownSecs = p.cooldownUntil
                          ? Math.max(
                              0,
                              Math.ceil((Date.parse(p.cooldownUntil) - Date.now()) / 1000),
                            )
                          : 0;
                        return (
                          <tr
                            key={p.id}
                            data-provider-id={p.id}
                            className="hover:bg-desk/70 transition-colors align-top"
                          >
                            <td className="py-3.5 pl-5 pr-2">
                              <input
                                type="checkbox"
                                checked={enabled}
                                disabled={p.id === 'google_search'}
                                onChange={() => void handleToggleProvider(p.id)}
                                aria-label={`Enable ${p.name}`}
                                className="mt-0.5 rounded border-hairline-strong accent-ink"
                              />
                            </td>
                            <td className="py-3.5 px-3 whitespace-nowrap">
                              <div className="font-medium text-ink">{p.name}</div>
                              <div className="font-mono text-[11px] text-ink-muted mt-0.5">
                                {p.envVar === 'FREE_OPEN_API' ? 'Zero-Key Open API' : p.envVar}
                              </div>
                            </td>
                            <td className="py-3.5 px-3 font-mono text-[11.5px] whitespace-nowrap">
                              {cooldownSecs > 0 ? (
                                <span className="text-signal-warn">Cooldown {cooldownSecs}s</span>
                              ) : p.configured ? (
                                <span className="text-signal-done">Active</span>
                              ) : (
                                <span className="text-ink-muted">Fallback Ready</span>
                              )}
                              {p.lastLatencyMs !== undefined && (
                                <div className="text-[10.5px] text-ink-faint mt-0.5 tabular-nums">
                                  {p.lastLatencyMs}ms
                                </div>
                              )}
                            </td>
                            <td className="py-3.5 px-3 font-mono text-[11.5px] text-ink-secondary whitespace-nowrap tabular-nums">
                              <div>
                                {p.rpmUsed}/{p.rpmLimit} req/min
                              </div>
                              <div className="text-[10.5px] text-ink-faint mt-0.5">
                                {p.concurrencyLimit}x parallel
                              </div>
                            </td>
                            <td className="py-3.5 pl-3 pr-5 min-w-[200px]">
                              <div className="text-[12.5px] text-ink-secondary leading-snug">
                                {p.specialty}
                              </div>
                              <div className="font-mono text-[10.5px] text-ink-faint mt-0.5 break-all">
                                {p.endpoint}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="paper-sheet rounded-2xl p-6 space-y-4">
                <div>
                  <h2 className="text-[14px] font-semibold text-ink">
                    Live Research Query Sandbox
                  </h2>
                  <p className="text-[12.5px] text-ink-muted mt-0.5">
                    Run a live server-side search query through any of the {providers.length}{' '}
                    engines and verify provenance, latency, and automatic rate-limit failover.
                  </p>
                </div>

                <form onSubmit={handleRunTest} className="flex flex-col sm:flex-row gap-2">
                  <CustomSelect
                    id="sandbox-provider-select"
                    ariaLabel="Provider to test"
                    value={testProvider}
                    options={sandboxOptions}
                    size="md"
                    minMenuWidth="w-56"
                    onChange={setTestProvider}
                  />

                  <label htmlFor="sandbox-query-input" className="sr-only">
                    Test search query
                  </label>
                  <input
                    id="sandbox-query-input"
                    data-search-input="true"
                    type="text"
                    value={testQuery}
                    onChange={(e) => setTestQuery(e.target.value)}
                    placeholder="Enter a live research query…"
                    className="flex-1 bg-desk focus:bg-paper border border-hairline focus:border-ink/40 rounded-xl px-3.5 py-2 text-[13px] text-ink placeholder:text-ink-faint focus:outline-none transition-colors"
                  />

                  <motion.button
                    type="submit"
                    whileTap={COUNCIL_MOTION.tactileTap}
                    disabled={testLoading}
                    className="btn-ink inline-flex items-center justify-center gap-1.5 px-4 py-2 text-[12.5px] font-medium rounded-xl disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Search className="w-3.5 h-3.5" aria-hidden="true" />
                    {testLoading ? 'Searching…' : 'Run Query'}
                  </motion.button>
                </form>

                {testError && (
                  <div className="text-[12.5px] text-signal-error" role="alert">
                    {testError}
                  </div>
                )}

                <AnimatePresence mode="wait">
                  {testResult && (
                    <motion.div
                      key={`${testResult.usedProvider}-${testResult.query}-${testResult.latencyMs}`}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={COUNCIL_MOTION.springSnappy}
                      className="border-t border-hairline pt-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono tabular-nums text-[12px] text-ink-muted">
                        <span>
                          Used: <strong className="text-ink">{testResult.usedProvider}</strong>
                          {testResult.fallbackUsed && ` (Fallback: ${testResult.fallbackReason})`}
                        </span>
                        <span>
                          {testResult.results.length} results · {testResult.latencyMs}ms
                        </span>
                      </div>

                      <div className="divide-y divide-hairline border border-hairline rounded-xl overflow-hidden">
                        {testResult.results.map((r, i) => (
                          <div
                            key={i}
                            className="p-4 bg-desk/60 hover:bg-desk transition-colors"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-start gap-2.5 min-w-0">
                                <SiteLogo url={r.url} label={r.title} size="sm" className="mt-0.5" />
                                <h3 className="text-[13.5px] font-semibold text-ink">{r.title}</h3>
                              </div>
                              {r.url && (
                                <a
                                  href={r.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-0.5 text-[11.5px] font-medium text-accent hover:text-accent-bright hover:underline shrink-0"
                                >
                                  Source
                                  <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                                </a>
                              )}
                            </div>
                            {(r.authors?.length ||
                              r.venue ||
                              typeof r.citationCount === 'number' ||
                              r.doi) && (
                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 pl-7 mt-1 text-[11.5px] text-ink-muted font-mono tabular-nums">
                                {r.authors && r.authors.length > 0 && (
                                  <span className="font-sans text-ink-secondary">
                                    {r.authors.slice(0, 3).join(', ')}
                                    {r.authors.length > 3 ? ' et al.' : ''}
                                    {r.publicationYear ? ` (${r.publicationYear})` : ''}
                                  </span>
                                )}
                                {r.venue && (
                                  <span className="font-sans italic text-ink-secondary">
                                    {r.venue}
                                  </span>
                                )}
                                {typeof r.citationCount === 'number' && (
                                  <span>{r.citationCount.toLocaleString()} cites</span>
                                )}
                                {r.doi && (
                                  <a
                                    href={`https://doi.org/${encodeURIComponent(r.doi)}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-accent hover:underline"
                                  >
                                    doi:{r.doi}
                                  </a>
                                )}
                              </div>
                            )}
                            <p className="text-[12.5px] text-ink-secondary mt-1 leading-relaxed pl-7">
                              {r.snippet}
                            </p>
                          </div>
                        ))}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </section>
            </>
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
});
