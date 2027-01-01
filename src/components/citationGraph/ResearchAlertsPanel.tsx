import { memo, useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  ExternalLink,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { councilClient } from '../../council/client';
import type {
  ResearchAlertHitRecord,
  ResearchAlertRecord,
  ResearchAlertsSnapshotResponse,
} from '../../council/types';

export interface ResearchAlertsPanelProps {
  councilId: string | null;
  onNotice?: (msg: string) => void;
  onUnreadCountChange?: (count: number) => void;
}

export const ResearchAlertsPanel = memo(function ResearchAlertsPanel({
  councilId,
  onNotice,
  onUnreadCountChange,
}: ResearchAlertsPanelProps) {
  const [snapshot, setSnapshot] = useState<ResearchAlertsSnapshotResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [queryInput, setQueryInput] = useState('');
  const [intervalHours, setIntervalHours] = useState(24);
  const [useOpenAlex, setUseOpenAlex] = useState(true);
  const [useCrossref, setUseCrossref] = useState(true);
  const [creating, setCreating] = useState(false);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [ackingId, setAckingId] = useState<string | null>(null);
  const [hitFilter, setHitFilter] = useState<'all' | 'unread' | 'saved' | 'dismissed'>('all');

  const refresh = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await councilClient.listResearchAlerts(councilId ?? undefined);
      setSnapshot(data);
      onUnreadCountChange?.(data.unreadCount);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load research alerts.');
    } finally {
      setLoading(false);
    }
  }, [councilId, onUnreadCountChange]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const q = queryInput.trim();
    if (!q || creating) return;
    const providerScope = [
      ...(useOpenAlex ? ['openalex'] : []),
      ...(useCrossref ? ['crossref'] : []),
    ];
    if (providerScope.length === 0) {
      setErrorMsg('Select at least one literature provider (OpenAlex or Crossref).');
      return;
    }
    setCreating(true);
    setErrorMsg(null);
    try {
      await councilClient.createResearchAlert({
        councilId,
        query: q,
        providerScope,
        intervalHours,
        enabled: true,
      });
      setQueryInput('');
      const msg = `Created local watch alert for "${q}".`;
      setStatusMsg(msg);
      onNotice?.(msg);
      await refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create alert.');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleAlert = async (alert: ResearchAlertRecord) => {
    setErrorMsg(null);
    try {
      await councilClient.updateResearchAlert(alert.id, { enabled: !alert.enabled });
      await refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update alert.');
    }
  };

  const handleDeleteAlert = async (alertId: string) => {
    setErrorMsg(null);
    try {
      await councilClient.deleteResearchAlert(alertId);
      setStatusMsg('Alert deleted.');
      await refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete alert.');
    }
  };

  const handleCheckNow = async (alertId: string) => {
    setCheckingId(alertId);
    setErrorMsg(null);
    try {
      const res = await councilClient.checkResearchAlert(alertId);
      if (res.blockedByAirGap) {
        setErrorMsg(res.error || 'Blocked by Air-Gap mode.');
      } else {
        const msg = `Check complete: ${res.newHits.length} new paper${res.newHits.length === 1 ? '' : 's'} found.`;
        setStatusMsg(msg);
        onNotice?.(msg);
      }
      await refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Alert check failed.');
    } finally {
      setCheckingId(null);
    }
  };

  const alerts = snapshot?.alerts ?? [];
  const hits = snapshot?.hits ?? [];
  const hitCounts = useMemo(() => {
    let unread = 0;
    let saved = 0;
    let dismissed = 0;
    for (const h of hits) {
      if (!h.seen) unread += 1;
      if (h.importedToPrisma) saved += 1;
      else if (h.seen) dismissed += 1;
    }
    return { all: hits.length, unread, saved, dismissed };
  }, [hits]);

  const filteredHits = useMemo(() => {
    if (hitFilter === 'unread') return hits.filter((h) => !h.seen);
    if (hitFilter === 'saved') return hits.filter((h) => h.importedToPrisma);
    if (hitFilter === 'dismissed') return hits.filter((h) => h.seen && !h.importedToPrisma);
    return hits;
  }, [hits, hitFilter]);
  const alertById = useMemo(
    () => new Map(alerts.map((a) => [a.id, a])),
    [alerts],
  );

  const handleAckHit = async (hit: ResearchAlertHitRecord, sendToPrisma: boolean) => {
    setAckingId(hit.id);
    setErrorMsg(null);
    try {
      const targetCouncilId = councilId || alertById.get(hit.alertId)?.councilId || undefined;
      const res = await councilClient.ackResearchAlertHit(hit.id, {
        seen: true,
        sendToPrisma,
        councilId: targetCouncilId,
      });
      const msg = sendToPrisma
        ? res.skippedDuplicate
          ? `"${hit.title}" is already in the PRISMA queue.`
          : `Sent "${hit.title}" to PRISMA 2020 screening queue.`
        : 'Marked alert hit as seen.';
      setStatusMsg(msg);
      onNotice?.(msg);
      await refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update alert hit.');
    } finally {
      setAckingId(null);
    }
  };

  const airGap = Boolean(snapshot?.airGapEnabled);

  return (
    <div data-testid="research-alerts-panel" className="flex-1 min-h-0 overflow-y-auto p-5 space-y-5 bg-desk">
      <div className="max-w-4xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-accent" />
              <h3 className="font-editorial text-[18px] font-semibold text-ink">
                Local Research Alerts
              </h3>
              <span className="font-mono tabular-nums text-[11px] px-2 py-0.5 rounded-full bg-paper border border-hairline text-ink-secondary">
                {snapshot?.unreadCount ?? 0} unread
              </span>
            </div>
            <p className="text-[12px] text-ink-secondary">
              Opt-in local topic watches stored inside <span className="font-mono">library.db</span>. Polling runs locally only when enabled and automatically pauses during Air-Gap mode.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'council-spinner-step' : ''}`} />
            Refresh
          </button>
        </div>

        {airGap && (
          <div
            role="status"
            className="flex items-start gap-2.5 p-3.5 rounded-xl bg-warn-tint border border-warn-border text-[12px] text-signal-warn"
          >
            <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0" />
            <div>
              <div className="font-semibold">Alerts paused — Air-Gap mode is active</div>
              <p className="text-ink-secondary mt-0.5">
                All outbound OpenAlex and Crossref alert checks are blocked while offline isolation is enabled. Existing alert hits remain readable and can still be sent to PRISMA.
              </p>
            </div>
          </div>
        )}

        {statusMsg && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-done-tint border border-done-border text-[12px] text-signal-done"
          >
            <span>{statusMsg}</span>
            <button type="button" onClick={() => setStatusMsg(null)} aria-label="Dismiss notice">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-error-tint border border-error-border text-[12px] text-signal-error"
          >
            <span className="inline-flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              {errorMsg}
            </span>
            <button type="button" onClick={() => setErrorMsg(null)} aria-label="Dismiss error">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <form
          onSubmit={handleCreate}
          className="rounded-2xl border border-hairline bg-paper p-4 space-y-3"
        >
          <div className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-ink-muted">
            Add Watch Query (Opt-In)
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder="e.g., solid-state sulfide electrolyte dendrite suppression"
              className="flex-1 min-w-[240px] px-3 py-2 rounded-xl bg-desk border border-hairline text-[12.5px] text-ink placeholder:text-ink-muted focus:outline-none focus:border-accent"
            />
            <label className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-secondary">
              <span>Every</span>
              <input
                type="number"
                min={1}
                max={168}
                value={intervalHours}
                onChange={(e) => setIntervalHours(Math.max(1, Math.min(168, Number(e.target.value) || 24)))}
                className="w-16 px-2 py-1.5 rounded-lg bg-desk border border-hairline font-mono tabular-nums text-[12px] text-ink"
              />
              <span>h</span>
            </label>
            <button
              type="submit"
              disabled={creating || !queryInput.trim()}
              className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-[12px] font-medium disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Watch
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-[11.5px] text-ink-secondary">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={useOpenAlex}
                onChange={(e) => setUseOpenAlex(e.target.checked)}
              />
              OpenAlex
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={useCrossref}
                onChange={(e) => setUseCrossref(e.target.checked)}
              />
              Crossref
            </label>
          </div>
        </form>

        <section className="space-y-2.5">
          <h4 className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-ink-muted">
            Watched Topics ({alerts.length})
          </h4>
          {loading ? (
            <div className="space-y-2" aria-busy="true">
              <div className="h-16 rounded-xl bg-paper border border-hairline" />
              <div className="h-16 rounded-xl bg-paper border border-hairline" />
            </div>
          ) : alerts.length === 0 ? (
            <div className="paper-sheet rounded-2xl p-6 text-center space-y-1.5 border border-hairline">
              <Bell className="w-5 h-5 mx-auto text-ink-muted" />
              <p className="text-[12.5px] text-ink-secondary">
                No research alerts configured yet. Alerts remain off by default until you add a watch query above.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {alerts.map((alert) => (
                <div
                  key={alert.id}
                  className="rounded-xl border border-hairline bg-paper p-3.5 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold text-ink truncate">
                        {alert.query}
                      </span>
                      <span className="font-mono text-[10px] uppercase px-1.5 py-0.5 rounded bg-desk border border-hairline text-ink-muted">
                        {alert.providerScope.join(', ')}
                      </span>
                      <span className="font-mono tabular-nums text-[10.5px] text-ink-muted">
                        every {alert.intervalHours}h
                      </span>
                      {alert.unreadCount > 0 && (
                        <span className="font-mono tabular-nums text-[10.5px] px-1.5 py-0.5 rounded-full bg-accent-tint text-accent">
                          {alert.unreadCount} new
                        </span>
                      )}
                    </div>
                    <div className="font-mono tabular-nums text-[10.5px] text-ink-muted">
                      Last checked: {alert.lastCheckedAt ? new Date(alert.lastCheckedAt).toLocaleString() : 'Never'}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleToggleAlert(alert)}
                      className={`px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors ${
                        alert.enabled
                          ? 'bg-done-tint border-done-border text-signal-done'
                          : 'bg-desk border-hairline text-ink-muted hover:text-ink'
                      }`}
                    >
                      {alert.enabled ? 'Enabled' : 'Paused'}
                    </button>
                    <button
                      type="button"
                      disabled={airGap || checkingId === alert.id}
                      onClick={() => void handleCheckNow(alert.id)}
                      className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${checkingId === alert.id ? 'council-spinner-step' : ''}`} />
                      Check Now
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteAlert(alert.id)}
                      aria-label={`Delete alert ${alert.query}`}
                      className="p-1.5 rounded-md text-ink-muted hover:text-signal-error transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-ink-muted">
              New Paper Hits ({hits.length})
            </h4>
            {hits.length > 0 && (
              <div
                role="tablist"
                aria-label="Filter alert hits"
                className="inline-flex items-center gap-0.5 rounded-lg border border-hairline bg-paper p-0.5"
              >
                {(
                  [
                    ['all', 'All', hitCounts.all],
                    ['unread', 'Unread', hitCounts.unread],
                    ['saved', 'Saved', hitCounts.saved],
                    ['dismissed', 'Dismissed', hitCounts.dismissed],
                  ] as const
                ).map(([key, label, count]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={hitFilter === key}
                    data-testid={`alerts-hit-filter-${key}`}
                    onClick={() => setHitFilter(key)}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      hitFilter === key
                        ? 'bg-accent-tint text-accent'
                        : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    <span>{label}</span>
                    <span className="font-mono tabular-nums text-[10px] opacity-80">{count}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {hits.length === 0 ? (
            <div className="rounded-xl border border-hairline bg-paper p-5 text-[12px] text-ink-muted">
              No alert hits recorded yet. Run Check Now on an enabled watch query when online to detect newly published papers.
            </div>
          ) : filteredHits.length === 0 ? (
            <div className="rounded-xl border border-hairline bg-paper p-5 text-[12px] text-ink-muted flex items-center justify-between gap-2">
              <span>No alert hits match the &ldquo;{hitFilter}&rdquo; filter.</span>
              <button
                type="button"
                onClick={() => setHitFilter('all')}
                className="text-accent hover:underline font-medium"
              >
                Show all
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {filteredHits.map((hit) => (
                <div
                  key={hit.id}
                  className={`rounded-xl border p-3.5 space-y-1.5 ${
                    hit.seen
                      ? 'border-hairline bg-paper'
                      : 'border-accent/45 bg-elevated'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {!hit.seen && (
                          <span className="w-2 h-2 rounded-full bg-accent shrink-0" aria-label="Unread" />
                        )}
                        <span className="text-[13px] font-semibold text-ink">{hit.title}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums text-[10.5px] text-ink-muted">
                        <span>{hit.year ?? 'n.d.'}</span>
                        {hit.venue && <span>· {hit.venue}</span>}
                        {(() => {
                          const rawDoi = hit.doi?.trim().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i, '');
                          if (!rawDoi || !/^10\.\d{4,9}\/\S+$/i.test(rawDoi)) return null;
                          const safeDoiHref = `https://doi.org/${rawDoi.split('/').map(encodeURIComponent).join('/')}`;
                          return (
                            <a
                              href={safeDoiHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-accent hover:underline"
                            >
                              DOI:{rawDoi}
                              <ExternalLink className="w-2.5 h-2.5" />
                            </a>
                          );
                        })()}
                      </div>
                      {hit.summary && (
                        <p className="text-[11.5px] text-ink-secondary line-clamp-2">{hit.summary}</p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {!hit.seen && (
                        <button
                          type="button"
                          disabled={ackingId === hit.id}
                          onClick={() => void handleAckHit(hit, false)}
                          className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium"
                        >
                          <Check className="w-3 h-3" />
                          Mark Seen
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={
                          ackingId === hit.id ||
                          hit.importedToPrisma ||
                          !(councilId || alertById.get(hit.alertId)?.councilId)
                        }
                        onClick={() => void handleAckHit(hit, true)}
                        className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium disabled:opacity-50"
                      >
                        <Plus className="w-3 h-3" />
                        {hit.importedToPrisma ? 'In PRISMA' : 'Send to PRISMA'}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
});

export default ResearchAlertsPanel;
