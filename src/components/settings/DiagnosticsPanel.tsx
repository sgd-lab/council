import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  RefreshCw,
  Search,
  Terminal,
  Trash2,
} from 'lucide-react';
import { DatabaseExportIcon, FingerprintLockIcon, HardDrivesIcon, HeartbeatIcon } from '../icons';
import type {
  StructuredLogLevel,
  SystemDiagnosticsResponse,
} from '../../council/types';
import { councilClient } from '../../council/client';
import { Button, Input, OptionSelect } from '../ui';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1_073_741_824) return `${(bytes / 1_073_741_824).toFixed(2)} GB`;
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  if (bytes >= 1_024) return `${(bytes / 1_024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

function formatUptime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0s';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function logLevelTone(level: StructuredLogLevel): string {
  switch (level) {
    case 'error':
      return 'text-signal-error';
    case 'warn':
      return 'text-signal-warn';
    case 'debug':
      return 'text-muted-foreground';
    case 'info':
    default:
      return 'text-accent';
  }
}

export const DiagnosticsPanel = memo(function DiagnosticsPanel() {
  const [data, setData] = useState<SystemDiagnosticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [logLevel, setLogLevel] = useState<StructuredLogLevel | 'all'>('all');
  const [logSearch, setLogSearch] = useState('');
  const [copied, setCopied] = useState(false);
  const [pruningCache, setPruningCache] = useState(false);
  const [pruneMessage, setPruneMessage] = useState<string | null>(null);
  const [pruneError, setPruneError] = useState<string | null>(null);

  const loadReqIdRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const loadDiagnostics = useCallback(async () => {
    const reqId = ++loadReqIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const next = await councilClient.getSystemDiagnostics({
        logLevel,
        logLimit: 150,
        logSearch: logSearch.trim() || undefined,
      });
      if (loadReqIdRef.current !== reqId) return;
      setData(next);
    } catch (err) {
      if (loadReqIdRef.current !== reqId) return;
      setError(err instanceof Error ? err.message : 'Unable to fetch system diagnostics.');
    } finally {
      if (loadReqIdRef.current === reqId) {
        setLoading(false);
      }
    }
  }, [logLevel, logSearch]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadDiagnostics();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadDiagnostics]);

  const handleCopyJson = async () => {
    if (!data) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(data, null, 2));
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
    } catch (err) {
      setCopied(false);
      setError(err instanceof Error ? `Clipboard copy failed: ${err.message}` : 'Clipboard copy failed — browser denied clipboard access.');
    }
  };

  const handlePruneFeatureCache = async () => {
    setPruningCache(true);
    setPruneError(null);
    setPruneMessage(null);
    try {
      const result = await councilClient.pruneDiagnosticsFeatureCache({ maxBytes: 0, clearL1: true });
      setData((prev) =>
        prev
          ? {
              ...prev,
              scholarlyFeatures: result.scholarlyFeatures,
            }
          : prev,
      );
      const freedBytes = result.clearedL1Bytes + result.l2EvictedBytes;
      const totalEvicted = result.clearedL1Entries + result.l2EvictedCount;
      setPruneMessage(
        totalEvicted > 0
          ? `Pruned ${result.clearedL1Entries} L1 + ${result.l2EvictedCount} L2 cached entries (${formatBytes(freedBytes)} freed).`
          : 'Feature cache is already clean (0 cached entries evicted).',
      );
      void loadDiagnostics();
    } catch (err) {
      setPruneError(err instanceof Error ? err.message : 'Unable to prune feature cache.');
    } finally {
      setPruningCache(false);
    }
  };

  if (loading && !data) {
    return (
      <div data-testid="diagnostics-loading" className="space-y-4">
        <div className="h-20 rounded-xl border border-border bg-recessed/50" />
        <div className="h-44 rounded-xl border border-border bg-recessed/40" />
        <div className="h-52 rounded-xl border border-border bg-recessed/35" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div
        data-testid="diagnostics-error"
        className="rounded-xl border border-border bg-surface p-5 space-y-3"
      >
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-signal-error shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1">
            <div className="text-[13.5px] font-semibold text-foreground">Diagnostics unavailable</div>
            <p className="text-[12.5px] text-muted-foreground">{error}</p>
          </div>
        </div>
        <Button variant="outline" size="xs" onClick={() => void loadDiagnostics()}>
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Retry</span>
        </Button>
      </div>
    );
  }

  if (!data) {
    return (
      <div
        data-testid="diagnostics-empty"
        className="rounded-xl border border-border bg-surface p-6 text-center space-y-2"
      >
        <HeartbeatIcon className="w-5 h-5 text-muted-foreground mx-auto" aria-hidden="true" />
        <div className="text-[13px] font-medium text-foreground">No diagnostics snapshot loaded</div>
        <Button variant="outline" size="xs" onClick={() => void loadDiagnostics()}>
          Load Diagnostics
        </Button>
      </div>
    );
  }

  const healthyProviders = data.providers.providers.filter(
    (p) => p.status === 'healthy',
  ).length;
  const openBreakers = data.providers.providers.filter(
    (p) => p.status === 'circuit_open' || p.status === 'cooldown',
  ).length;
  const llmTotal = data.cache.llmHits + data.cache.llmMisses;
  const llmHitPct = llmTotal > 0 ? Math.round((data.cache.llmHits / llmTotal) * 100) : 0;
  const embTotal = data.cache.embeddingHits + data.cache.embeddingMisses;
  const embHitPct = embTotal > 0 ? Math.round((data.cache.embeddingHits / embTotal) * 100) : 0;
  const sf = data.scholarlyFeatures;
  const featureHitPct = sf ? Math.round(sf.cache.hitRate * 100) : 0;
  const l1MaxMb = sf ? (sf.cache.l1MaxBytes / (1024 * 1024)).toFixed(0) : '32';
  const l2MaxMb = sf ? (sf.cache.l2MaxBytes / (1024 * 1024)).toFixed(0) : '150';

  return (
    <div data-testid="diagnostics-panel" className="space-y-5">
      {/* Compact status bar + actions */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <span
            className={`text-[12px] font-medium inline-flex items-center gap-1.5 ${
              data.health.ok ? 'text-signal-done' : 'text-signal-error'
            }`}
          >
            <span
              aria-hidden="true"
              className={`size-2 rounded-full ${data.health.ok ? 'bg-signal-done' : 'bg-signal-error'}`}
            />
            <span>{data.health.ok ? 'Health OK' : 'Degraded'}</span>
          </span>
          <span className="text-[11.5px] font-mono text-muted-foreground tabular-nums">
            v{data.health.version} · {data.health.nodeVersion} · up {formatUptime(data.process.uptimeSec)}
          </span>
          {data.airGap.enabled && (
            <span className="text-[11.5px] font-medium text-signal-warn inline-flex items-center gap-1">
              <FingerprintLockIcon className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Air-Gap</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <Button variant="ghost" size="xs" onClick={() => void handleCopyJson()}>
            {copied ? (
              <Check className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
            ) : (
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>{copied ? 'Copied' : 'Copy JSON'}</span>
          </Button>
          <Button variant="outline" size="xs" onClick={() => void loadDiagnostics()} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'council-spinner-step' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        </div>
      </div>

      {/* Unified hairline telemetry strip (replaces 4 heavy boxy KPI cards) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border rounded-xl border border-border bg-surface">
        <div className="px-4 py-3">
          <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
            Memory (RSS)
          </div>
          <div className="mt-0.5 text-[16px] font-mono font-semibold text-foreground tabular-nums">
            {formatBytes(data.process.memory.rssBytes)}
          </div>
          <div className="text-[11px] font-mono text-muted-foreground tabular-nums">
            Heap {formatBytes(data.process.memory.heapUsedBytes)} / {formatBytes(data.process.memory.heapTotalBytes)}
          </div>
        </div>

        <div className="px-4 py-3">
          <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
            Runs (Active / Int)
          </div>
          <div className="mt-0.5 text-[16px] font-mono font-semibold text-foreground tabular-nums">
            {data.runs.activeInMemory.length} / {data.runs.interruptedCheckpoints.length}
          </div>
          <div className="text-[11px] font-mono text-muted-foreground tabular-nums">
            {data.runs.runningCheckpoints.length} running checkpoint(s)
          </div>
        </div>

        <div className="px-4 py-3">
          <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
            Providers
          </div>
          <div className="mt-0.5 text-[16px] font-mono font-semibold text-foreground tabular-nums">
            {healthyProviders} healthy
          </div>
          <div className="text-[11px] font-mono text-muted-foreground tabular-nums">
            {openBreakers > 0 ? `${openBreakers} breaker/cooldown` : 'No open breakers'}
          </div>
        </div>

        <div className="px-4 py-3">
          <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
            Cache Hit Rate
          </div>
          <div className="mt-0.5 text-[16px] font-mono font-semibold text-foreground tabular-nums">
            {llmHitPct}% <span className="text-[12px] font-normal text-muted-foreground">/ {embHitPct}%</span>
          </div>
          <div className="text-[11px] font-mono text-muted-foreground tabular-nums">
            Saved ${data.cache.llmSavedUsd.toFixed(4)} · {formatBytes(data.cache.diskBytes)}
          </div>
        </div>
      </div>

      {/* SQLite Databases */}
      <section className="rounded-xl border border-border bg-surface overflow-hidden">
        <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <DatabaseExportIcon className="w-4 h-4 text-accent" aria-hidden="true" />
            <h2 className="text-[13.5px] font-semibold text-foreground">SQLite Databases</h2>
          </div>
          <span className="text-[11px] font-mono tabular-nums text-muted-foreground">
            {data.databases.length} databases
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-border bg-desk/35 text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
                <th className="px-4 py-2 font-medium">Database</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2 font-medium">Schema</th>
                <th className="px-4 py-2 font-medium">Journal</th>
                <th className="px-4 py-2 font-medium text-right">DB Size</th>
                <th className="px-4 py-2 font-medium text-right">WAL</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70 text-[12px] font-mono tabular-nums">
              {data.databases.map((db) => (
                <tr key={db.name} className="hover:bg-desk/35 transition-colors">
                  <td className="px-4 py-2.5 text-foreground font-medium">{db.name}</td>
                  <td className="px-4 py-2.5">
                    <span
                      className={`inline-flex items-center gap-1.5 text-[11px] uppercase ${
                        db.status === 'ok'
                          ? 'text-signal-done'
                          : db.status === 'missing'
                            ? 'text-muted-foreground'
                            : 'text-signal-error'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`size-1.5 rounded-full ${
                          db.status === 'ok'
                            ? 'bg-signal-done'
                            : db.status === 'missing'
                              ? 'bg-border-strong'
                              : 'bg-signal-error'
                        }`}
                      />
                      {db.status}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-muted-foreground">
                    v{db.userVersion}
                    {db.migrationCount > 0 ? ` (${db.migrationCount})` : ''}
                  </td>
                  <td className="px-4 py-2.5 text-muted-foreground">{db.journalMode}</td>
                  <td className="px-4 py-2.5 text-right text-foreground">{formatBytes(db.sizeBytes)}</td>
                  <td className="px-4 py-2.5 text-right text-muted-foreground">{formatBytes(db.walBytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Cache Telemetry (flat hairline strip, zero nested cards) */}
      <section className="rounded-xl border border-border bg-surface overflow-hidden">
        <div className="px-4 py-3 border-b border-border flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <HardDrivesIcon className="w-4 h-4 text-accent" aria-hidden="true" />
            <h2 className="text-[13.5px] font-semibold text-foreground">Cache Telemetry</h2>
          </div>
          <span className="text-[11px] font-mono text-muted-foreground">
            {data.cache.cachePolicy} · {data.cache.cacheLlmEnabled ? 'LLM cache on' : 'LLM cache off'}
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border text-[12px] font-mono tabular-nums">
          <div className="px-4 py-3">
            <div className="text-[10.5px] text-muted-foreground uppercase">LLM Hits / Misses</div>
            <div className="text-foreground mt-0.5 font-medium">
              {data.cache.llmHits} / {data.cache.llmMisses}{' '}
              <span className="text-muted-foreground font-normal">({llmHitPct}%)</span>
            </div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[10.5px] text-muted-foreground uppercase">Embeddings</div>
            <div className="text-foreground mt-0.5 font-medium">
              {data.cache.embeddingHits} / {data.cache.embeddingMisses}{' '}
              <span className="text-muted-foreground font-normal">({embHitPct}%)</span>
            </div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[10.5px] text-muted-foreground uppercase">Entries</div>
            <div className="text-foreground mt-0.5 font-medium">
              {data.cache.entryCount} mem / {data.cache.diskEntryCount} disk
            </div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[10.5px] text-muted-foreground uppercase">Estimated Saved</div>
            <div className="text-signal-done mt-0.5 font-medium">${data.cache.llmSavedUsd.toFixed(4)}</div>
          </div>
        </div>
      </section>

      {/* Scholarly Feature Cache & projects.db Storage */}
      {sf && (
        <section
          data-testid="scholarly-feature-cache-section"
          className="rounded-xl border border-border bg-surface overflow-hidden"
        >
          <div className="px-4 py-3 border-b border-border flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <HardDrivesIcon className="w-4 h-4 text-accent" aria-hidden="true" />
              <h2 className="text-[13.5px] font-semibold text-foreground">
                Scholarly Feature Cache
              </h2>
              <span
                className={`inline-flex items-center gap-1.5 text-[11px] font-mono ${
                  sf.projectsDb.status === 'ok'
                    ? 'text-signal-done'
                    : sf.projectsDb.status === 'missing'
                      ? 'text-muted-foreground'
                      : 'text-signal-error'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`size-1.5 rounded-full ${
                    sf.projectsDb.status === 'ok'
                      ? 'bg-signal-done'
                      : sf.projectsDb.status === 'missing'
                        ? 'bg-border-strong'
                        : 'bg-signal-error'
                  }`}
                />
                projects.db v{sf.projectsDb.userVersion}
              </span>
            </div>
            <Button
              variant="outline"
              size="xs"
              data-testid="prune-feature-cache-btn"
              onClick={() => void handlePruneFeatureCache()}
              disabled={pruningCache}
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{pruningCache ? 'Pruning…' : 'Prune Cache'}</span>
            </Button>
          </div>

          {pruneMessage && (
            <div
              data-testid="prune-feature-cache-status"
              className="border-b border-done-border bg-done-tint/60 px-4 py-2 text-[12px] text-signal-done font-medium"
            >
              {pruneMessage}
            </div>
          )}
          {pruneError && (
            <div className="border-b border-error-border bg-error-tint/60 px-4 py-2 text-[12px] text-signal-error font-medium">
              {pruneError}
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border border-b border-border text-[12px] font-mono tabular-nums">
            <div className="px-4 py-3">
              <div className="text-[10.5px] text-muted-foreground uppercase">Hit Rate</div>
              <div className="text-foreground mt-0.5 font-medium">
                {featureHitPct}%{' '}
                <span className="text-muted-foreground font-normal">
                  ({sf.cache.l1Hits + sf.cache.l2Hits}/{sf.cache.misses})
                </span>
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[10.5px] text-muted-foreground uppercase">L1 (RAM)</div>
              <div className="text-foreground mt-0.5 font-medium">
                {sf.cache.l1RamMb.toFixed(2)} / {l1MaxMb} MB
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[10.5px] text-muted-foreground uppercase">L2 (SQLite)</div>
              <div className="text-foreground mt-0.5 font-medium">
                {sf.cache.l2SqliteMb.toFixed(2)} / {l2MaxMb} MB
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[10.5px] text-muted-foreground uppercase">Footprint</div>
              <div className="text-foreground mt-0.5 font-medium">
                {formatBytes(sf.projectsDb.sizeBytes + sf.projectsDb.walBytes)} · {sf.totalRows} rows
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-border bg-desk/35 text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
                  <th className="px-4 py-2 font-medium">Feature</th>
                  <th className="px-4 py-2 font-medium">SQLite Table</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 font-medium text-right">Rows</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70 text-[12px] font-mono tabular-nums">
                {sf.featureTables.map((tbl) => (
                  <tr key={tbl.table} className="hover:bg-desk/35 transition-colors">
                    <td className="px-4 py-2 text-foreground font-sans text-[12px]">{tbl.feature}</td>
                    <td className="px-4 py-2 text-muted-foreground">{tbl.table}</td>
                    <td className="px-4 py-2 text-muted-foreground">
                      {tbl.present ? 'active' : 'uninitialized'}
                    </td>
                    <td className="px-4 py-2 text-right text-foreground">{tbl.rowCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Redacted Structured Logs */}
      <section className="rounded-xl border border-border bg-surface overflow-hidden">
        <div className="px-4 py-3 border-b border-border flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-accent" aria-hidden="true" />
            <h2 className="text-[13.5px] font-semibold text-foreground">Structured Logs</h2>
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {data.logs.entries.length} / {data.logs.stats.bufferedCount}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none z-10"
                aria-hidden="true"
              />
              <Input
                type="search"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="Filter logs…"
                aria-label="Search structured logs"
                className="h-8 pl-8 pr-2.5 w-48 text-[12px]"
              />
            </div>
            <OptionSelect<StructuredLogLevel | 'all'>
              ariaLabel="Filter log level"
              value={logLevel}
              onChange={setLogLevel}
              size="sm"
              align="right"
              minMenuWidth="w-36"
              searchable={false}
              options={[
                { value: 'all', label: 'All levels' },
                { value: 'debug', label: 'Debug' },
                { value: 'info', label: 'Info' },
                { value: 'warn', label: 'Warn' },
                { value: 'error', label: 'Error' },
              ]}
            />
          </div>
        </div>

        {data.logs.entries.length === 0 ? (
          <div className="py-8 text-center text-[12.5px] text-muted-foreground">
            No structured logs match the active filter.
          </div>
        ) : (
          <div className="max-h-96 overflow-y-auto divide-y divide-border/70">
            {data.logs.entries.map((entry) => (
              <div key={entry.seq} className="px-4 py-2.5 hover:bg-desk/35 space-y-0.5 transition-colors">
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums">
                  <span className="text-muted-foreground/70">#{entry.seq}</span>
                  <span className="text-muted-foreground">
                    {new Date(entry.ts).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </span>
                  <span className={`uppercase font-semibold text-[10px] ${logLevelTone(entry.level)}`}>
                    {entry.level}
                  </span>
                  <span className="text-accent">[{entry.scope}]</span>
                  {entry.runId && <span className="text-muted-foreground">run={entry.runId}</span>}
                  {entry.stage && <span className="text-muted-foreground">stage={entry.stage}</span>}
                </div>
                <div className="text-[12px] font-mono text-foreground/85 break-words">
                  {entry.message}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
});

export default DiagnosticsPanel;
