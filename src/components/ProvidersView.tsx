import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowUpRight, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import type {
  CouncilSession,
  ModelCatalogEntry,
  ModelCatalogMeta,
  ProviderRoutingMode,
  ProviderRoutingPolicy,
  ResearchProviderId,
  ResearchProviderStatus,
  SearchQueryResult,
  ThinkingLevelOption,
} from '../council/types';
import { councilClient } from '../council/client';
import { CustomSelect, type SelectOption } from './CustomSelect';
import { SiteLogo } from './SiteLogo';

interface ProvidersViewProps {
  session: CouncilSession;
  providers: ResearchProviderStatus[];
  models: ModelCatalogEntry[];
  catalogMeta: ModelCatalogMeta | null;
  catalogRefreshing: boolean;
  onRefreshCatalog: (force?: boolean) => Promise<void>;
  onUpdateVisibleModels: (visibleModelIds: string[]) => Promise<void>;
  onUpdatePolicy: (policy: ProviderRoutingPolicy) => Promise<void>;
}

const SHORT_THINKING: Record<ThinkingLevelOption, string> = {
  MINIMAL: 'Min',
  LOW: 'Low',
  MEDIUM: 'Med',
  HIGH: 'High',
  XHIGH: 'XHigh',
};

function formatSyncTime(iso?: string): string {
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

export function ProvidersView({
  session,
  providers,
  models,
  catalogMeta,
  catalogRefreshing,
  onRefreshCatalog,
  onUpdateVisibleModels,
  onUpdatePolicy,
}: ProvidersViewProps) {
  const [policySaving, setPolicySaving] = useState(false);
  const [modelPrefsSaving, setModelPrefsSaving] = useState(false);
  const [modelPrefsError, setModelPrefsError] = useState<string | null>(null);
  const [testQuery, setTestQuery] = useState('Perplexity Sonar Tavily xAI search API 2026 benchmarks');
  const [testProvider, setTestProvider] = useState<ProviderRoutingMode>('auto');
  const [testLoading, setTestLoading] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<SearchQueryResult | null>(null);

  // Auto-refresh live Gemini models and provider readiness whenever the user opens Sources
  useEffect(() => {
    void onRefreshCatalog(true);
  }, [onRefreshCatalog]);

  const policy = session.providerPolicy;
  const maxVisible = catalogMeta?.maxVisibleModels ?? 6;
  const visibleModelIds = useMemo(() => {
    const flagged = models.filter((m) => m.visibleInChat).map((m) => m.id);
    return flagged.length > 0 ? flagged : models.slice(0, maxVisible).map((m) => m.id);
  }, [models, maxVisible]);

  const routingOptions = useMemo<Array<SelectOption<ProviderRoutingMode>>>(
    () => [
      { value: 'auto', label: 'Auto-Route (Intent-Aware)', description: 'Picks best engine per query intent' },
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
    const exists = policy.enabledProviders.includes(id);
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

  const handleToggleVisibleModel = async (modelId: string) => {
    setModelPrefsError(null);
    const currentlyVisible = visibleModelIds.includes(modelId);
    let next: string[];
    if (currentlyVisible) {
      if (visibleModelIds.length <= 1) {
        setModelPrefsError('Keep at least 1 model visible in the Chat selector.');
        return;
      }
      next = visibleModelIds.filter((id) => id !== modelId);
    } else {
      if (visibleModelIds.length >= maxVisible) {
        setModelPrefsError(`Maximum ${maxVisible} models can appear in Chat. Uncheck another model first.`);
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

  return (
    <div className="max-w-5xl mx-auto px-5 sm:px-8 py-7 space-y-6">
      {/* Header & Active Policy */}
      <section className="paper-sheet rounded-2xl p-6 sm:p-8 space-y-5">
        <div className="space-y-1.5 max-w-3xl">
          <div className="text-[11.5px] font-mono text-[#6C7486]">
            Research Mesh · {providers.length} Retrieval Engines
          </div>
          <h1 className="font-editorial text-[26px] font-medium tracking-[-0.025em] text-[#111317]">
            Sources &amp; Model Catalog
          </h1>
          <p className="text-[13.5px] text-[#525A6A] leading-relaxed">
            Scouts combine built-in Gemini Google Search grounding and four zero-key open academic databases (<strong>OpenAlex</strong>, <strong>arXiv</strong>, <strong>PubMed</strong>, and <strong>Crossref</strong>) with optional external web engines (Tavily, Perplexity, xAI Live Search, TinyFish, Brave, Exa, and Firecrawl). Configure <code className="bg-[#F2F4F7] text-[#111317] px-1.5 py-0.5 rounded">GEMINI_API_KEY</code> and optionally <code className="bg-[#F2F4F7] text-[#111317] px-1.5 py-0.5 rounded">COARENA_API_KEY</code> in <strong>Settings &gt; Secrets</strong>—keys stay strictly server-side.
          </p>
        </div>

        <div className="pt-4 border-t border-[#EEF0F3] flex flex-wrap items-center justify-between gap-4">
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

            <label className="inline-flex items-center gap-2 text-[12.5px] text-[#343A46] cursor-pointer">
              <input
                type="checkbox"
                checked={policy.fallbackToGoogleSearch}
                onChange={handleToggleFallback}
                className="rounded border-[#D0D5DD] accent-[#111317]"
              />
              Auto-fallback to Google Search grounding when unset or rate-limited
            </label>
          </div>
          {policySaving && <span className="font-mono text-[11.5px] text-[#1D4ED8]">Saving…</span>}
        </div>
      </section>

      {/* Customizable Model Catalog (Gemini AI Studio + Coarena.ai + Top-6 Chat Selector) */}
      <section aria-labelledby="models-heading" className="paper-sheet rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#EEF0F3] flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 id="models-heading" className="text-[14px] font-semibold text-[#111317]">
              Council Model Catalog (Gemini AI Studio &amp; Coarena.ai)
            </h2>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-[#6C7486] font-mono tabular-nums">
              <span>
                Gemini:{' '}
                <strong className={catalogMeta?.geminiConfigured ? 'text-[#15803D]' : 'text-[#6C7486]'}>
                  {catalogMeta?.geminiConfigured ? 'Connected' : 'Unset'}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Coarena.ai:{' '}
                <strong className={catalogMeta?.coarenaConfigured ? 'text-[#15803D]' : 'text-[#6C7486]'}>
                  {catalogMeta?.coarenaConfigured
                    ? `Connected (${catalogMeta.coarenaCount ?? 0} models)`
                    : 'Set COARENA_API_KEY'}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>Synced {formatSyncTime(catalogMeta?.lastRefreshedAt)}</span>
              <span aria-hidden="true">·</span>
              <span className="text-[#111317] font-medium">
                Showing {visibleModelIds.length} / {maxVisible} in Chat
              </span>
              {modelPrefsSaving && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#1D4ED8]">Saving…</span>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            disabled={catalogRefreshing}
            onClick={() => void onRefreshCatalog(true)}
            aria-label="Refresh model catalog"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium text-[#525A6A] hover:text-[#111317] hover:bg-[#F2F4F7] rounded-lg transition-colors disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${catalogRefreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Refresh</span>
          </button>
        </div>

        {modelPrefsError && (
          <div
            role="alert"
            className="px-6 py-2.5 border-b border-[#EEF0F3] bg-[#FEF2F2] text-[12px] text-[#B91C1C]"
          >
            {modelPrefsError}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-[#EEF0F3] bg-[#F8F9FB] text-[11.5px] text-[#6C7486]">
                <th className="py-2.5 px-6 font-medium whitespace-nowrap">Show in Chat</th>
                <th className="py-2.5 px-4 font-medium">Model</th>
                <th className="py-2.5 px-4 font-medium whitespace-nowrap">Provider</th>
                <th className="py-2.5 px-4 font-medium whitespace-nowrap">Thinking Levels</th>
                <th className="py-2.5 px-4 font-medium whitespace-nowrap">Catalog Source</th>
                <th className="py-2.5 px-6 font-medium">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F2F4F7]">
              {models.map((m) => {
                const isVisible = visibleModelIds.includes(m.id);
                const atLimit = !isVisible && visibleModelIds.length >= maxVisible;
                const isCoarena = m.provider === 'coarena';
                return (
                  <tr
                    key={m.id}
                    className={`transition-colors ${
                      isVisible ? 'bg-white hover:bg-[#F8F9FB]' : 'bg-[#FAFBFD] hover:bg-[#F4F6F9]'
                    }`}
                  >
                    <td className="py-3.5 px-6">
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={isVisible}
                          disabled={modelPrefsSaving || atLimit}
                          onChange={() => void handleToggleVisibleModel(m.id)}
                          aria-label={`Show ${m.shortLabel} in chat model dropdown`}
                          title={
                            atLimit
                              ? `Maximum ${maxVisible} models shown in Chat — uncheck another to enable`
                              : isVisible
                                ? 'Visible in Chat dropdown'
                                : 'Hidden from Chat dropdown'
                          }
                          className="rounded border-[#D0D5DD] accent-[#111317] disabled:opacity-40"
                        />
                        <span
                          className={`text-[11.5px] font-mono ${
                            isVisible ? 'text-[#111317] font-medium' : 'text-[#8A92A4]'
                          }`}
                        >
                          {isVisible ? 'Shown' : 'Hidden'}
                        </span>
                      </label>
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="font-medium text-[#111317]">{m.shortLabel}</div>
                      <div className="font-mono text-[11.5px] text-[#6C7486]">
                        {isCoarena ? m.id.replace(/^coarena:/, '') : m.id}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-[11.5px] whitespace-nowrap">
                      <span className={isCoarena ? 'text-[#1D4ED8] font-medium' : 'text-[#343A46]'}>
                        {isCoarena ? 'Coarena.ai' : 'Gemini'}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-[11.5px] text-[#343A46] whitespace-nowrap">
                      {m.supportedThinkingLevels.map((lvl) => SHORT_THINKING[lvl]).join(' · ')}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-[11.5px] whitespace-nowrap">
                      {m.discoveredLive ? (
                        <span className="text-[#15803D]">Live API</span>
                      ) : (
                        <span className="text-[#6C7486]">Curated</span>
                      )}
                    </td>
                    <td className="py-3.5 px-6 text-[12px] text-[#6C7486]">
                      {m.quotaNote || m.description || m.label}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* 8-Engine Provider Matrix */}
      <section aria-labelledby="providers-table-heading" className="paper-sheet rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#EEF0F3] flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="providers-table-heading" className="text-[14px] font-semibold text-[#111317]">
            Configured Retrieval Engines ({providers.length})
          </h2>
          <div className="flex items-center gap-3 text-[11.5px] text-[#6C7486]">
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-[#15803D]" aria-hidden="true" />
              Server Secrets Only
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {providers.filter((p) => p.configured).length} of {providers.length} active
            </span>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[12.5px]">
            <thead>
              <tr className="border-b border-[#EEF0F3] bg-[#F8F9FB] text-[11px] text-[#6C7486]">
                <th className="py-2.5 pl-5 pr-2 font-medium w-14">Use</th>
                <th className="py-2.5 px-3 font-medium">Provider &amp; Secret</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Status</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Rate Pool</th>
                <th className="py-2.5 pl-3 pr-5 font-medium">Specialty &amp; Endpoint</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F2F4F7]">
              {providers.map((p) => {
                const enabled = policy.enabledProviders.includes(p.id);
                const cooldownSecs = p.cooldownUntil
                  ? Math.max(0, Math.ceil((Date.parse(p.cooldownUntil) - Date.now()) / 1000))
                  : 0;
                return (
                  <tr key={p.id} className="hover:bg-[#F8F9FB] transition-colors align-top">
                    <td className="py-3.5 pl-5 pr-2">
                      <input
                        type="checkbox"
                        checked={enabled}
                        disabled={p.id === 'google_search'}
                        onChange={() => handleToggleProvider(p.id)}
                        aria-label={`Enable ${p.name}`}
                        className="mt-0.5 rounded border-[#D0D5DD] accent-[#111317]"
                      />
                    </td>
                    <td className="py-3.5 px-3 whitespace-nowrap">
                      <div className="font-medium text-[#111317]">{p.name}</div>
                      <div className="font-mono text-[11px] text-[#6C7486] mt-0.5">
                        {p.envVar}
                      </div>
                    </td>
                    <td className="py-3.5 px-3 font-mono text-[11.5px] whitespace-nowrap">
                      {cooldownSecs > 0 ? (
                        <span className="text-[#B45309]">Cooldown {cooldownSecs}s</span>
                      ) : p.configured ? (
                        <span className="text-[#15803D]">Active</span>
                      ) : (
                        <span className="text-[#6C7486]">Fallback Ready</span>
                      )}
                      {p.lastLatencyMs !== undefined && (
                        <div className="text-[10.5px] text-[#8A92A4] mt-0.5 tabular-nums">
                          {p.lastLatencyMs}ms
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-3 font-mono text-[11.5px] text-[#343A46] whitespace-nowrap tabular-nums">
                      <div>
                        {p.rpmUsed}/{p.rpmLimit} req/min
                      </div>
                      <div className="text-[10.5px] text-[#8A92A4] mt-0.5">
                        {p.concurrencyLimit}x parallel
                      </div>
                    </td>
                    <td className="py-3.5 pl-3 pr-5 min-w-[200px]">
                      <div className="text-[12.5px] text-[#262B35] leading-snug">{p.specialty}</div>
                      <div className="font-mono text-[10.5px] text-[#8A92A4] mt-0.5 break-all">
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

      {/* Live Test Query Sandbox */}
      <section className="paper-sheet rounded-2xl p-6 space-y-4">
        <div>
          <h2 className="text-[14px] font-semibold text-[#111317]">
            Live Research Query Sandbox
          </h2>
          <p className="text-[12.5px] text-[#6C7486] mt-0.5">
            Run a live server-side search query through any of the {providers.length} engines and verify provenance, latency, and automatic grounding fallback.
          </p>
        </div>

        <form onSubmit={handleRunTest} className="flex flex-col sm:flex-row gap-2">
          <CustomSelect
            id="sandbox-provider-select"
            ariaLabel="Provider to test"
            value={testProvider}
            options={sandboxOptions}
            size="md"
            minMenuWidth="w-52"
            onChange={setTestProvider}
          />

          <label htmlFor="sandbox-query-input" className="sr-only">
            Test search query
          </label>
          <input
            id="sandbox-query-input"
            type="text"
            value={testQuery}
            onChange={(e) => setTestQuery(e.target.value)}
            placeholder="Enter a live research query…"
            className="flex-1 bg-[#F8F9FB] focus:bg-white border border-[#E4E7EC] focus:border-[#111317]/40 rounded-xl px-3.5 py-2 text-[13px] text-[#111317] focus:outline-none transition-colors"
          />

          <button
            type="submit"
            disabled={testLoading}
            className="btn-ink inline-flex items-center justify-center gap-1.5 px-4 py-2 text-[12.5px] font-medium rounded-xl disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Search className="w-3.5 h-3.5" aria-hidden="true" />
            {testLoading ? 'Searching…' : 'Run Query'}
          </button>
        </form>

        {testError && (
          <div className="text-[12.5px] text-[#B91C1C]" role="alert">
            {testError}
          </div>
        )}

        {testResult && (
          <div className="border-t border-[#EEF0F3] pt-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono tabular-nums text-[12px] text-[#6C7486]">
              <span>
                Used: <strong className="text-[#111317]">{testResult.usedProvider}</strong>
                {testResult.fallbackUsed && ` (Fallback: ${testResult.fallbackReason})`}
              </span>
              <span>
                {testResult.results.length} results · {testResult.latencyMs}ms
              </span>
            </div>

            <div className="divide-y divide-[#EEF0F3] border border-[#EEF0F3] rounded-xl overflow-hidden">
              {testResult.results.map((r, i) => (
                <div key={i} className="p-4 bg-[#F8F9FB]/60 hover:bg-[#F8F9FB] transition-colors">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <SiteLogo url={r.url} label={r.title} size="sm" className="mt-0.5" />
                      <h3 className="text-[13.5px] font-semibold text-[#111317]">{r.title}</h3>
                    </div>
                    {r.url && (
                      <a
                        href={r.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 text-[11.5px] font-medium text-[#1D4ED8] hover:underline shrink-0"
                      >
                        Source
                        <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                  {(r.authors?.length || r.venue || typeof r.citationCount === 'number' || r.doi) && (
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 pl-7 mt-1 text-[11.5px] text-[#6C7486] font-mono tabular-nums">
                      {r.authors && r.authors.length > 0 && (
                        <span className="font-sans text-[#343A46]">
                          {r.authors.slice(0, 3).join(', ')}
                          {r.authors.length > 3 ? ' et al.' : ''}
                          {r.publicationYear ? ` (${r.publicationYear})` : ''}
                        </span>
                      )}
                      {r.venue && <span className="font-sans italic text-[#525A6A]">{r.venue}</span>}
                      {typeof r.citationCount === 'number' && (
                        <span>{r.citationCount.toLocaleString()} cites</span>
                      )}
                      {r.doi && (
                        <a
                          href={`https://doi.org/${encodeURIComponent(r.doi)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[#1D4ED8] hover:underline"
                        >
                          doi:{r.doi}
                        </a>
                      )}
                    </div>
                  )}
                  <p className="text-[12.5px] text-[#525A6A] mt-1 leading-relaxed pl-7">{r.snippet}</p>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
