import { memo, useMemo, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUpRight,
  Search,
} from 'lucide-react';
import { SealCheckIcon } from '../icons';
import type {
  ProviderRoutingMode,
  ProviderRoutingPolicy,
  ResearchProviderId,
  ResearchProviderStatus,
  SearchQueryResult,
} from '../../council/types';
import { councilClient } from '../../council/client';
import { COUNCIL_MOTION } from '../../design/motion';
import { OptionSelect, type SelectOption } from '../ui';
import { SiteLogo } from '../SiteLogo';

export interface SearchMeshPanelProps {
  providers: ResearchProviderStatus[];
  policy: ProviderRoutingPolicy;
  configuredSearchCount: number;
  onUpdatePolicy: (policy: ProviderRoutingPolicy) => Promise<void>;
}

export const SearchMeshPanel = memo(function SearchMeshPanel({
  providers,
  policy,
  configuredSearchCount,
  onUpdatePolicy,
}: SearchMeshPanelProps) {
  const [policySaving, setPolicySaving] = useState(false);
  const [testQuery, setTestQuery] = useState(
    'Perplexity Sonar Tavily xAI Context.dev search API 2026 benchmarks',
  );
  const [testProvider, setTestProvider] = useState<ProviderRoutingMode>('auto');
  const [testLoading, setTestLoading] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<SearchQueryResult | null>(null);

  const enabledProviderSet = useMemo(
    () => new Set(policy.enabledProviders),
    [policy.enabledProviders],
  );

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

  const handleModeChange = async (mode: ProviderRoutingMode) => {
    setPolicySaving(true);
    try {
      await onUpdatePolicy({ ...policy, mode });
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Unable to update routing mode.');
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
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Unable to update provider selection.');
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
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Unable to update fallback setting.');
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

  return (
    <>
      <section className="paper-sheet rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-4">
            <OptionSelect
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
              <SealCheckIcon className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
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
                  ? Math.max(0, Math.ceil((Date.parse(p.cooldownUntil) - Date.now()) / 1000))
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
          <h2 className="text-[14px] font-semibold text-ink">Live Research Query Sandbox</h2>
          <p className="text-[12.5px] text-ink-muted mt-0.5">
            Run a live server-side search query through any of the {providers.length} engines and
            verify provenance, latency, and automatic rate-limit failover.
          </p>
        </div>

        <form onSubmit={handleRunTest} className="flex flex-col sm:flex-row gap-2">
          <OptionSelect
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
            className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center justify-center gap-1.5 px-4 py-2 text-[12.5px] font-medium rounded-xl disabled:opacity-50 whitespace-nowrap shrink-0"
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
                          <span className="font-sans italic text-ink-secondary">{r.venue}</span>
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
  );
});
