import { memo, useMemo, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUpRight, Search } from 'lucide-react';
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
import { Button, Input, OptionSelect, Switch, type SelectOption } from '../ui';
import { SiteLogo } from '../SiteLogo';

export interface SearchMeshPanelProps {
  providers: ResearchProviderStatus[];
  policy: ProviderRoutingPolicy;
  configuredSearchCount: number;
  onUpdatePolicy: (policy: ProviderRoutingPolicy) => Promise<void>;
}

function formatEndpointSummary(raw: string): string {
  const parts = raw
    .split(/\s*·\s*|\s*,\s*/)
    .map((segment) => {
      const trimmed = segment.trim();
      if (!trimmed) return '';
      try {
        const u = new URL(trimmed);
        return u.host.replace(/^www\./, '');
      } catch {
        return trimmed;
      }
    })
    .filter(Boolean);
  return parts.join(' · ') || raw;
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

  const handleToggleFallback = async (checked: boolean) => {
    setPolicySaving(true);
    try {
      await onUpdatePolicy({
        ...policy,
        fallbackToGoogleSearch: checked,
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
    <div className="space-y-5">
      {/* Compact Routing Policy & Retrieval Engine List */}
      <section
        aria-labelledby="providers-table-heading"
        className="rounded-xl border border-border bg-surface overflow-hidden"
      >
        {/* Top bar: Title + status */}
        <div className="px-4 py-3 border-b border-border flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 id="providers-table-heading" className="text-[13.5px] font-semibold text-foreground">
              Retrieval Engines
            </h2>
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {configuredSearchCount} / {providers.length} active
            </span>
          </div>
          <div className="flex items-center gap-3 text-[11.5px] text-muted-foreground">
            {policySaving && <span className="font-mono text-accent">Saving…</span>}
            <span className="inline-flex items-center gap-1">
              <SealCheckIcon className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
              <span>Server secrets only</span>
            </span>
          </div>
        </div>

        {/* Inline Routing Controls (replaces separate floating card & raw checkbox) */}
        <div className="px-4 py-3 border-b border-border bg-desk/35 flex flex-wrap items-center justify-between gap-3">
          <OptionSelect
            id="routing-mode-select"
            ariaLabel="Routing mode"
            prefix="Routing:"
            value={policy.mode}
            options={routingOptions}
            size="sm"
            minMenuWidth="w-72"
            onChange={handleModeChange}
          />

          <div className="inline-flex items-center gap-2.5">
            <span className="text-[12px] text-muted-foreground">
              Auto-fallback to Google Search
            </span>
            <Switch
              checked={policy.fallbackToGoogleSearch}
              onCheckedChange={(checked) => void handleToggleFallback(checked)}
              aria-label="Auto-fallback to Google Search grounding when unset or rate-limited"
            />
          </div>
        </div>

        {/* Clean Hairline Engine Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[12.5px]">
            <thead>
              <tr className="border-b border-border bg-desk/25 text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
                <th className="py-2 pl-4 pr-2 font-medium w-14">On</th>
                <th className="py-2 px-3 font-medium">Engine</th>
                <th className="py-2 px-3 font-medium whitespace-nowrap">Status</th>
                <th className="py-2 px-3 font-medium whitespace-nowrap">Quota</th>
                <th className="py-2 pl-3 pr-4 font-medium">Specialty</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70">
              {providers.map((p) => {
                const enabled = enabledProviderSet.has(p.id);
                const cooldownSecs = p.cooldownUntil
                  ? Math.max(0, Math.ceil((Date.parse(p.cooldownUntil) - Date.now()) / 1000))
                  : 0;
                const endpointSummary = formatEndpointSummary(p.endpoint);

                return (
                  <tr
                    key={p.id}
                    data-provider-id={p.id}
                    className="hover:bg-desk/40 transition-colors align-middle"
                  >
                    <td className="py-2.5 pl-4 pr-2">
                      <Switch
                        checked={enabled}
                        disabled={p.id === 'google_search'}
                        onCheckedChange={() => void handleToggleProvider(p.id)}
                        aria-label={`Enable ${p.name}`}
                        className="scale-[0.85] origin-left"
                      />
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div className="font-medium text-foreground">{p.name}</div>
                      <div className="font-mono text-[10.5px] text-muted-foreground">
                        {p.envVar === 'FREE_OPEN_API' ? 'Keyless' : p.envVar}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11.5px] whitespace-nowrap">
                      {cooldownSecs > 0 ? (
                        <span className="inline-flex items-center gap-1.5 text-signal-warn">
                          <span className="size-1.5 rounded-full bg-signal-warn" aria-hidden="true" />
                          Cooldown {cooldownSecs}s
                        </span>
                      ) : p.configured ? (
                        <span className="inline-flex items-center gap-1.5 text-signal-done">
                          <span className="size-1.5 rounded-full bg-signal-done" aria-hidden="true" />
                          Active
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                          <span className="size-1.5 rounded-full bg-border-strong" aria-hidden="true" />
                          Fallback
                        </span>
                      )}
                      {p.lastLatencyMs !== undefined && (
                        <div className="text-[10.5px] text-muted-foreground/80 tabular-nums pl-3">
                          {p.lastLatencyMs}ms
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11.5px] text-muted-foreground whitespace-nowrap tabular-nums">
                      <div className="text-foreground/90">
                        {p.rpmUsed}/{p.rpmLimit} <span className="text-muted-foreground">rpm</span>
                      </div>
                      <div className="text-[10.5px]">{p.concurrencyLimit}× parallel</div>
                    </td>
                    <td className="py-2.5 pl-3 pr-4 min-w-[220px]">
                      <div className="text-[12px] text-foreground/85 leading-snug">
                        {p.specialty}
                      </div>
                      <div
                        title={p.endpoint}
                        className="font-mono text-[10.5px] text-muted-foreground/80 mt-0.5 truncate max-w-[340px]"
                      >
                        {endpointSummary}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Clean Query Sandbox */}
      <section className="rounded-xl border border-border bg-surface p-4 space-y-3.5">
        <div>
          <h2 className="text-[13.5px] font-semibold text-foreground">Query Sandbox</h2>
          <p className="text-[12px] text-muted-foreground mt-0.5">
            Test any of the {providers.length} engines live and verify provenance, latency, and failover.
          </p>
        </div>

        <form onSubmit={handleRunTest} className="flex flex-col sm:flex-row gap-2">
          <OptionSelect
            id="sandbox-provider-select"
            ariaLabel="Provider to test"
            value={testProvider}
            options={sandboxOptions}
            size="sm"
            minMenuWidth="w-52"
            onChange={setTestProvider}
          />

          <label htmlFor="sandbox-query-input" className="sr-only">
            Test search query
          </label>
          <Input
            id="sandbox-query-input"
            data-search-input="true"
            type="text"
            value={testQuery}
            onChange={(e) => setTestQuery(e.target.value)}
            placeholder="Enter a live research query…"
            className="flex-1 h-8 text-[12.5px]"
          />

          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={testLoading}
            className="shrink-0"
          >
            <Search className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{testLoading ? 'Searching…' : 'Run Query'}</span>
          </Button>
        </form>

        {testError && (
          <div className="text-[12px] text-signal-error" role="alert">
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
              className="border-t border-border pt-3.5 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono tabular-nums text-[11.5px] text-muted-foreground">
                <span>
                  Used: <strong className="text-foreground">{testResult.usedProvider}</strong>
                  {testResult.fallbackUsed && ` (Fallback: ${testResult.fallbackReason})`}
                </span>
                <span>
                  {testResult.results.length} results · {testResult.latencyMs}ms
                </span>
              </div>

              <div className="divide-y divide-border border border-border rounded-lg overflow-hidden">
                {testResult.results.map((r, i) => (
                  <div
                    key={i}
                    className="p-3.5 bg-desk/35 hover:bg-desk/60 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2 min-w-0">
                        <SiteLogo url={r.url} label={r.title} size="sm" className="mt-0.5" />
                        <h3 className="text-[13px] font-medium text-foreground">{r.title}</h3>
                      </div>
                      {r.url && (
                        <a
                          href={r.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 text-[11.5px] font-medium text-accent hover:underline shrink-0"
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
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 pl-6 mt-1 text-[11px] text-muted-foreground font-mono tabular-nums">
                        {r.authors && r.authors.length > 0 && (
                          <span className="font-sans text-foreground/80">
                            {r.authors.slice(0, 3).join(', ')}
                            {r.authors.length > 3 ? ' et al.' : ''}
                            {r.publicationYear ? ` (${r.publicationYear})` : ''}
                          </span>
                        )}
                        {r.venue && (
                          <span className="font-sans italic text-foreground/80">{r.venue}</span>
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
                    <p className="text-[12px] text-muted-foreground mt-1 leading-relaxed pl-6">
                      {r.snippet}
                    </p>
                  </div>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </section>
    </div>
  );
});
