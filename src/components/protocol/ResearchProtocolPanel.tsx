import { memo, useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Calendar,
  Check,
  Download,
  Edit3,
  FileCode2,
  GitCompare,
  Hash,
  Loader2,
  Play,
  RefreshCw,
  ScrollText,
  Search,
  Upload,
  X,
} from 'lucide-react';
import { DatabaseExportIcon, SealCheckIcon } from '../icons';
import { OptionSelect } from '../ui';
import type {
  CouncilProtocolResponse,
  ProtocolRunDiff,
  ProtocolRunRecord,
  ResearchProtocolRecord,
} from '../../council/types';
import { councilClient } from '../../council/client';
import { downloadFromUrl } from '../../council/downloadHelper';

export interface ResearchProtocolPanelProps {
  councilId: string;
  onSessionUpdated?: () => Promise<void> | void;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatDelta(value: number, suffix = ''): string {
  if (value === 0) return `0${suffix}`;
  return `${value > 0 ? '+' : ''}${value}${suffix}`;
}

function formatUsdDelta(value: number): string {
  if (value === 0) return '$0.0000';
  const abs = Math.abs(value).toFixed(4);
  return `${value > 0 ? '+' : '-'}$${abs}`;
}

function parseLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export const ResearchProtocolPanel = memo(function ResearchProtocolPanel({
  councilId,
  onSessionUpdated,
}: ResearchProtocolPanelProps) {
  const [data, setData] = useState<CouncilProtocolResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<'capture' | 'save' | 'rerun' | 'diff' | 'export' | null>(null);

  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftFromDate, setDraftFromDate] = useState('');
  const [draftToDate, setDraftToDate] = useState('');
  const [draftSearchStrings, setDraftSearchStrings] = useState('');
  const [draftInclusion, setDraftInclusion] = useState('');
  const [draftExclusion, setDraftExclusion] = useState('');

  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [selectedBaselineId, setSelectedBaselineId] = useState<string | null>(null);
  const [activeDiff, setActiveDiff] = useState<ProtocolRunDiff | null>(null);

  const loadProtocol = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await councilClient.getCouncilProtocol(councilId);
      setData(resp);
      const nextLatest = resp.latest;
      setSelectedVersionId((prev) =>
        prev && resp.versions.some((v) => v.id === prev) ? prev : nextLatest?.id ?? null,
      );
      if (resp.runs.length > 0) {
        const newest = resp.runs[0];
        setSelectedRunId((prev) =>
          prev && resp.runs.some((r) => r.id === prev) ? prev : newest.id,
        );
        setSelectedBaselineId((prev) => {
          if (prev && resp.runs.some((r) => r.id === prev)) return prev;
          const explicitBase = newest.baselineRunId
            ? resp.runs.find((r) => r.id === newest.baselineRunId || r.runId === newest.baselineRunId)
            : null;
          return explicitBase?.id ?? resp.runs[1]?.id ?? null;
        });
        setActiveDiff((prev) => prev ?? newest.diff ?? null);
      } else {
        setSelectedRunId(null);
        setSelectedBaselineId(null);
        setActiveDiff(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load research protocol.');
    } finally {
      setLoading(false);
    }
  }, [councilId]);

  useEffect(() => {
    void loadProtocol();
  }, [loadProtocol]);

  const activeProtocol: ResearchProtocolRecord | null = useMemo(() => {
    if (!data) return null;
    if (selectedVersionId) {
      const match = data.versions.find((v) => v.id === selectedVersionId);
      if (match) return match;
    }
    return data.latest;
  }, [data, selectedVersionId]);

  const startEdit = useCallback((record: ResearchProtocolRecord) => {
    setDraftTitle(record.title);
    setDraftFromDate(record.protocol.dateWindow.fromDate ?? '');
    setDraftToDate(record.protocol.dateWindow.toDate ?? '');
    setDraftSearchStrings(record.protocol.searchStrings.join('\n'));
    setDraftInclusion(record.protocol.inclusionCriteria.join('\n'));
    setDraftExclusion(record.protocol.exclusionCriteria.join('\n'));
    setEditing(true);
    setNotice(null);
  }, []);

  const handleCapture = useCallback(async () => {
    setBusyAction('capture');
    setError(null);
    setNotice(null);
    try {
      const res = await councilClient.captureCouncilProtocol(councilId, {
        captureBaselineRun: true,
      });
      setNotice(`Captured protocol v${res.protocol.version} (${res.protocol.protocolSha256.slice(0, 12)}…).`);
      setSelectedVersionId(res.protocol.id);
      await loadProtocol();
      if (onSessionUpdated) await onSessionUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to capture research protocol.');
    } finally {
      setBusyAction(null);
    }
  }, [councilId, loadProtocol, onSessionUpdated]);

  const handleSaveEdit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      setBusyAction('save');
      setError(null);
      setNotice(null);
      try {
        const res = await councilClient.updateCouncilProtocol(councilId, {
          title: draftTitle.trim() || undefined,
          searchStrings: parseLines(draftSearchStrings),
          inclusionCriteria: parseLines(draftInclusion),
          exclusionCriteria: parseLines(draftExclusion),
          dateWindow: {
            fromDate: draftFromDate.trim() || null,
            toDate: draftToDate.trim() || null,
          },
        });
        setEditing(false);
        setSelectedVersionId(res.protocol.id);
        setNotice(`Saved protocol v${res.protocol.version} (${res.protocol.protocolSha256.slice(0, 12)}…).`);
        await loadProtocol();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to save protocol changes.');
      } finally {
        setBusyAction(null);
      }
    },
    [
      councilId,
      draftTitle,
      draftSearchStrings,
      draftInclusion,
      draftExclusion,
      draftFromDate,
      draftToDate,
      loadProtocol,
    ],
  );

  const handleRerun = useCallback(async () => {
    if (!activeProtocol) return;
    setBusyAction('rerun');
    setError(null);
    setNotice(null);
    try {
      const res = await councilClient.rerunCouncilProtocol(councilId, activeProtocol.id, {
        baselineRunId: selectedBaselineId ?? undefined,
        mode: 'deterministic',
      });
      setSelectedRunId(res.protocolRun.id);
      setActiveDiff(res.diff ?? null);
      setNotice(
        `Re-ran protocol v${activeProtocol.version} as ${res.protocolRun.id} (${res.protocolRun.status}).`,
      );
      await loadProtocol();
      if (onSessionUpdated) await onSessionUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to re-run protocol.');
    } finally {
      setBusyAction(null);
    }
  }, [activeProtocol, councilId, loadProtocol, onSessionUpdated, selectedBaselineId]);

  const handleCompareDiff = useCallback(async () => {
    if (!selectedRunId) return;
    setBusyAction('diff');
    setError(null);
    try {
      const res = await councilClient.getProtocolRunDiff(
        councilId,
        selectedRunId,
        selectedBaselineId,
      );
      setActiveDiff(res.diff);
      setNotice('Updated drift comparison against selected baseline run.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to compute run diff.');
    } finally {
      setBusyAction(null);
    }
  }, [councilId, selectedBaselineId, selectedRunId]);

  const runs: ProtocolRunRecord[] = data?.runs ?? [];

  if (loading) {
    return (
      <div
        data-testid="protocol-panel-loading"
        className="flex-1 min-h-0 overflow-y-auto bg-desk p-6"
      >
        <div className="max-w-5xl mx-auto space-y-4">
          <div className="h-8 w-64 rounded-lg bg-recessed border border-hairline" />
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="h-24 rounded-xl bg-paper border border-hairline" />
            <div className="h-24 rounded-xl bg-paper border border-hairline" />
            <div className="h-24 rounded-xl bg-paper border border-hairline" />
          </div>
          <div className="h-48 rounded-xl bg-paper border border-hairline" />
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="research-protocol-panel"
      className="flex-1 min-h-0 overflow-y-auto bg-desk p-4 md:p-6"
    >
      <div className="max-w-5xl mx-auto space-y-4">
        {/* Header bar */}
        <header className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-hairline">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.06em] text-accent">
              <ScrollText className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Reproducibility &amp; Research Protocol</span>
            </div>
            <h2 className="font-serif text-[22px] font-medium tracking-[-0.02em] text-ink">
              {activeProtocol ? activeProtocol.title : 'Protocol Snapshot'}
            </h2>
            <p className="text-[12.5px] text-ink-muted">
              Immutable SHA-256 record of queries, databases, screening criteria, model versions, and settings.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[12px] font-medium cursor-pointer">
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Import YAML</span>
              <input
                type="file"
                accept=".yaml,.yml,.council.yaml"
                className="sr-only"
                data-testid="protocol-import-yaml-input"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  setBusyAction('save');
                  setError(null);
                  setNotice(null);
                  file
                    .text()
                    .then((yamlText) => councilClient.importProtocolYaml(councilId, yamlText))
                    .then(async (res) => {
                      setNotice(`Imported protocol v${res.protocol.version} from ${file.name}.`);
                      await loadProtocol();
                      await onSessionUpdated?.();
                    })
                    .catch((err) => {
                      setError(err instanceof Error ? err.message : 'Failed to import .council.yaml.');
                    })
                    .finally(() => setBusyAction(null));
                }}
              />
            </label>
            <button
              type="button"
              onClick={() => void loadProtocol()}
              disabled={busyAction !== null}
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[12px] font-medium disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Refresh</span>
            </button>
            {activeProtocol && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setBusyAction('export');
                    setError(null);
                    void downloadFromUrl(
                      `/api/councils/${encodeURIComponent(councilId)}/protocol?format=yaml`,
                      `protocol-${councilId.slice(0, 12)}.council.yaml`,
                    )
                      .catch((err) => {
                        setError(err instanceof Error ? err.message : 'Unable to export protocol YAML.');
                      })
                      .finally(() => setBusyAction(null));
                  }}
                  disabled={busyAction !== null}
                  className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[12px] font-medium disabled:opacity-50"
                >
                  {busyAction === 'export' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>.council.yaml</span>
                </button>
                <button
                  type="button"
                  onClick={() => startEdit(activeProtocol)}
                  disabled={busyAction !== null}
                  data-testid="protocol-edit-btn"
                  className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[12px] font-medium disabled:opacity-50"
                >
                  <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Edit Criteria</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleRerun()}
                  disabled={busyAction !== null}
                  data-testid="protocol-rerun-btn"
                  className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[12px] font-medium disabled:opacity-50"
                >
                  {busyAction === 'rerun' ? (
                    <Loader2 className="w-3.5 h-3.5 council-spinner-step" aria-hidden="true" />
                  ) : (
                    <Play className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                  )}
                  <span>Re-run this protocol</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => void handleCapture()}
              disabled={busyAction !== null}
              data-testid="protocol-capture-btn"
              className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium disabled:opacity-50"
            >
              {busyAction === 'capture' ? (
                <Loader2 className="w-3.5 h-3.5 council-spinner-step" aria-hidden="true" />
              ) : (
                <SealCheckIcon className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>Capture Protocol</span>
            </button>
          </div>
        </header>

        {/* Feedback / Error banners */}
        {error && (
          <div
            role="alert"
            data-testid="protocol-panel-error"
            className="rounded-xl border border-signal-error/40 bg-paper px-4 py-3 flex items-start justify-between gap-3"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-signal-error shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <div className="text-[12.5px] font-semibold text-ink">Protocol action failed</div>
                <div className="text-[12px] text-ink-secondary">{error}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadProtocol()}
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-2.5 py-1 rounded-lg text-[11.5px] font-medium shrink-0"
            >
              Retry
            </button>
          </div>
        )}

        {notice && (
          <div
            role="status"
            aria-live="polite"
            data-testid="protocol-panel-success"
            className="rounded-xl border border-signal-done/40 bg-paper px-3.5 py-2 flex items-center justify-between gap-2 text-[12px] text-ink"
          >
            <div className="inline-flex items-center gap-2">
              <Check className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
              <span>{notice}</span>
            </div>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Dismiss notice"
              className="text-ink-muted hover:text-ink p-0.5"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Empty State */}
        {!activeProtocol ? (
          <section
            data-testid="protocol-panel-empty"
            className="rounded-2xl border border-hairline bg-paper p-10 text-center space-y-3"
          >
            <div className="w-10 h-10 rounded-xl bg-accent-tint border border-hairline mx-auto flex items-center justify-center">
              <ScrollText className="w-5 h-5 text-accent" aria-hidden="true" />
            </div>
            <h3 className="font-serif text-[19px] font-medium text-ink">
              No Research Protocol Recorded Yet
            </h3>
            <p className="text-[13px] text-ink-muted max-w-md mx-auto leading-relaxed">
              Capture the exact search strings, enabled databases, PRISMA screening rules, model versions, and prompt SHA-256 hashes used in this session so runs can be audited and re-run for drift.
            </p>
            <div className="pt-1">
              <button
                type="button"
                onClick={() => void handleCapture()}
                disabled={busyAction !== null}
                className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-[12.5px] font-medium"
              >
                <SealCheckIcon className="w-4 h-4" aria-hidden="true" />
                <span>Capture First Protocol</span>
              </button>
            </div>
          </section>
        ) : (
          <>
            {/* Version switcher + SHA-256 */}
            <section className="rounded-xl border border-hairline bg-paper p-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="protocol-version-select"
                  className="text-[11px] font-mono uppercase tracking-[0.05em] text-ink-muted"
                >
                  Version
                </label>
                <OptionSelect
                  id="protocol-version-select"
                  ariaLabel="Protocol version"
                  value={activeProtocol.id}
                  onChange={(val) => {
                    setSelectedVersionId(val);
                    setEditing(false);
                  }}
                  size="sm"
                  minMenuWidth="w-60"
                  options={(data?.versions ?? []).map((ver) => ({
                    value: ver.id,
                    label: `v${ver.version}`,
                    meta: formatDateTime(ver.createdAt),
                  }))}
                />
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-hairline bg-desk font-mono tabular-nums text-[11px] text-ink-secondary">
                  <Hash className="w-3 h-3 text-accent" aria-hidden="true" />
                  SHA-256 {activeProtocol.protocolSha256.slice(0, 16)}…
                </span>
              </div>
              <div className="text-[11.5px] font-mono tabular-nums text-ink-muted">
                Captured {formatDateTime(activeProtocol.createdAt)} · Council v{activeProtocol.protocol.softwareVersion}
              </div>
            </section>

            {/* Edit Criteria Form */}
            {editing && (
              <form
                onSubmit={(e) => void handleSaveEdit(e)}
                data-testid="protocol-edit-form"
                className="rounded-xl border border-accent/40 bg-paper p-4 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-[13.5px] font-semibold text-ink">
                    Save Revised Protocol Version (creates v{(data?.versions[0]?.version ?? 0) + 1})
                  </h3>
                  <button
                    type="button"
                    onClick={() => setEditing(false)}
                    className="text-ink-muted hover:text-ink p-1"
                    aria-label="Cancel edit"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <label className="space-y-1 md:col-span-1">
                    <span className="text-[11px] font-mono uppercase tracking-[0.04em] text-ink-muted">
                      Protocol Title
                    </span>
                    <input
                      type="text"
                      value={draftTitle}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      className="w-full rounded-lg border border-hairline bg-desk px-2.5 py-1.5 text-[12.5px] text-ink focus:outline-none focus:border-accent"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] font-mono uppercase tracking-[0.04em] text-ink-muted">
                      From Date
                    </span>
                    <input
                      type="date"
                      value={draftFromDate}
                      onChange={(e) => setDraftFromDate(e.target.value)}
                      className="w-full rounded-lg border border-hairline bg-desk px-2.5 py-1.5 text-[12px] font-mono tabular-nums text-ink focus:outline-none focus:border-accent"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] font-mono uppercase tracking-[0.04em] text-ink-muted">
                      To Date
                    </span>
                    <input
                      type="date"
                      value={draftToDate}
                      onChange={(e) => setDraftToDate(e.target.value)}
                      className="w-full rounded-lg border border-hairline bg-desk px-2.5 py-1.5 text-[12px] font-mono tabular-nums text-ink focus:outline-none focus:border-accent"
                    />
                  </label>
                </div>
                <label className="block space-y-1">
                  <span className="text-[11px] font-mono uppercase tracking-[0.04em] text-ink-muted">
                    Search Strings (one per line)
                  </span>
                  <textarea
                    rows={3}
                    value={draftSearchStrings}
                    onChange={(e) => setDraftSearchStrings(e.target.value)}
                    className="w-full rounded-lg border border-hairline bg-desk px-2.5 py-1.5 text-[12px] font-mono text-ink focus:outline-none focus:border-accent"
                  />
                </label>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="text-[11px] font-mono uppercase tracking-[0.04em] text-ink-muted">
                      Inclusion Criteria (one per line)
                    </span>
                    <textarea
                      rows={3}
                      value={draftInclusion}
                      onChange={(e) => setDraftInclusion(e.target.value)}
                      className="w-full rounded-lg border border-hairline bg-desk px-2.5 py-1.5 text-[12.5px] text-ink focus:outline-none focus:border-accent"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-mono uppercase tracking-[0.04em] text-ink-muted">
                      Exclusion Criteria (one per line)
                    </span>
                    <textarea
                      rows={3}
                      value={draftExclusion}
                      onChange={(e) => setDraftExclusion(e.target.value)}
                      className="w-full rounded-lg border border-hairline bg-desk px-2.5 py-1.5 text-[12.5px] text-ink focus:outline-none focus:border-accent"
                    />
                  </label>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditing(false)}
                    className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-3 py-1.5 rounded-lg text-[12px] font-medium"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busyAction === 'save'}
                    className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium disabled:opacity-50"
                  >
                    {busyAction === 'save' && <Loader2 className="w-3.5 h-3.5 council-spinner-step" />}
                    <span>Save Version</span>
                  </button>
                </div>
              </form>
            )}

            {/* Metadata Cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="rounded-xl border border-hairline bg-paper p-3.5 space-y-1.5">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                  <DatabaseExportIcon className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                  <span>Databases ({activeProtocol.protocol.databases.length})</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {activeProtocol.protocol.databases.length > 0 ? (
                    activeProtocol.protocol.databases.map((db) => (
                      <span
                        key={db}
                        className="px-2 py-0.5 rounded-md border border-hairline bg-desk font-mono text-[11px] text-ink-secondary"
                      >
                        {db}
                      </span>
                    ))
                  ) : (
                    <span className="text-[12px] text-ink-muted">None recorded</span>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-hairline bg-paper p-3.5 space-y-1.5">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                  <Calendar className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                  <span>Date Window</span>
                </div>
                <div className="font-mono tabular-nums text-[12.5px] text-ink">
                  {activeProtocol.protocol.dateWindow.fromDate || 'Unbounded'} →{' '}
                  {activeProtocol.protocol.dateWindow.toDate || 'Present'}
                </div>
                <div className="text-[11px] font-mono tabular-nums text-ink-muted">
                  Executed: {formatDateTime(activeProtocol.protocol.dateWindow.executedAt)}
                </div>
              </div>

              <div className="rounded-xl border border-hairline bg-paper p-3.5 space-y-1.5">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                  <FileCode2 className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                  <span>Settings</span>
                </div>
                <div className="text-[11.5px] font-mono tabular-nums text-ink-secondary space-y-0.5">
                  <div>
                    mode={activeProtocol.protocol.settings.researchMode} · thinking={activeProtocol.protocol.settings.thinkingLevel}
                  </div>
                  <div>
                    hops={activeProtocol.protocol.settings.maxHops} · temp={activeProtocol.protocol.settings.temperature ?? 'default'} · tier4={activeProtocol.protocol.settings.blockTier4Sources ? 'blocked' : 'allowed'}
                  </div>
                  <div>
                    airGap={activeProtocol.protocol.settings.airGapEnabled ? 'on' : 'off'} · preset={activeProtocol.protocol.settings.routingPreset ?? 'balanced'}
                  </div>
                </div>
              </div>
            </div>

            {/* Search Strings */}
            <section className="rounded-xl border border-hairline bg-paper p-4 space-y-2">
              <div className="inline-flex items-center gap-1.5 text-[11.5px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                <Search className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                <span>Search Strings ({activeProtocol.protocol.searchStrings.length})</span>
              </div>
              {activeProtocol.protocol.searchStrings.length > 0 ? (
                <ul className="space-y-1.5">
                  {activeProtocol.protocol.searchStrings.map((q, idx) => (
                    <li
                      key={`${idx}-${q.slice(0, 20)}`}
                      className="rounded-lg border border-hairline bg-desk px-3 py-1.5 font-mono text-[12px] text-ink"
                    >
                      {q}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[12.5px] text-ink-muted">No search queries recorded yet.</p>
              )}
            </section>

            {/* Criteria */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <section className="rounded-xl border border-hairline bg-paper p-4 space-y-2">
                <h3 className="text-[11.5px] font-mono uppercase tracking-[0.05em] text-signal-done">
                  Inclusion Criteria ({activeProtocol.protocol.inclusionCriteria.length})
                </h3>
                {activeProtocol.protocol.inclusionCriteria.length > 0 ? (
                  <ul className="list-disc pl-4 space-y-1 text-[12.5px] text-ink-secondary">
                    {activeProtocol.protocol.inclusionCriteria.map((c, idx) => (
                      <li key={idx}>{c}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[12px] text-ink-muted">None specified.</p>
                )}
              </section>
              <section className="rounded-xl border border-hairline bg-paper p-4 space-y-2">
                <h3 className="text-[11.5px] font-mono uppercase tracking-[0.05em] text-signal-warn">
                  Exclusion Criteria ({activeProtocol.protocol.exclusionCriteria.length})
                </h3>
                {activeProtocol.protocol.exclusionCriteria.length > 0 ? (
                  <ul className="list-disc pl-4 space-y-1 text-[12.5px] text-ink-secondary">
                    {activeProtocol.protocol.exclusionCriteria.map((c, idx) => (
                      <li key={idx}>{c}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[12px] text-ink-muted">None specified.</p>
                )}
              </section>
            </div>

            {/* Models & Prompt Hashes */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <section className="rounded-xl border border-hairline bg-paper p-4 space-y-2">
                <h3 className="text-[11.5px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                  Models &amp; Assignments ({activeProtocol.protocol.models.length})
                </h3>
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {activeProtocol.protocol.models.map((m, idx) => (
                    <div
                      key={`${m.role}-${m.modelId}-${idx}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-hairline bg-desk px-2.5 py-1.5 text-[11.5px]"
                    >
                      <span className="text-ink-secondary font-medium truncate">
                        {m.role}
                        {m.agentName ? ` · ${m.agentName}` : ''}
                      </span>
                      <span className="font-mono text-ink shrink-0">
                        {m.provider}/{m.modelId}
                      </span>
                    </div>
                  ))}
                </div>
              </section>

              <section className="rounded-xl border border-hairline bg-paper p-4 space-y-2">
                <h3 className="text-[11.5px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                  Prompt SHA-256 Fingerprints
                </h3>
                <div className="space-y-1.5 font-mono tabular-nums text-[11.5px] text-ink-secondary">
                  <div className="rounded-lg border border-hairline bg-desk px-2.5 py-1.5 break-all">
                    <span className="text-ink-muted">System: </span>
                    {activeProtocol.protocol.prompts.systemPromptSha256}
                  </div>
                  <div className="rounded-lg border border-hairline bg-desk px-2.5 py-1.5 break-all">
                    <span className="text-ink-muted">Research: </span>
                    {activeProtocol.protocol.prompts.researchPromptSha256}
                  </div>
                  <div className="text-[11px] text-ink-muted pt-1">
                    Redacted templates stored:{' '}
                    {activeProtocol.protocol.prompts.includeRedactedPrompts
                      ? 'Yes (opt-in redacted)'
                      : 'No (hashes only)'}
                  </div>
                </div>
              </section>
            </div>

            {/* Honesty Note */}
            <div className="rounded-xl border border-hairline bg-recessed/60 px-4 py-2.5 text-[12px] text-ink-secondary leading-relaxed">
              <strong className="text-ink">Reproducibility note:</strong>{' '}
              {activeProtocol.protocol.honestyNote}
            </div>

            {/* Compare Runs Diff */}
            <section
              data-testid="protocol-runs-diff-section"
              className="rounded-xl border border-hairline bg-paper p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-[12px] font-mono uppercase tracking-[0.05em] text-ink">
                  <GitCompare className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                  <span>Compare Runs Diff ({runs.length} recorded)</span>
                </div>
                {runs.length >= 1 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <OptionSelect
                      ariaLabel="Baseline protocol run"
                      value={selectedBaselineId ?? ''}
                      onChange={(val) => setSelectedBaselineId(val || null)}
                      size="xs"
                      minMenuWidth="w-56"
                      options={[
                        { value: '', label: 'Baseline (auto)', description: 'Compare against automatic baseline' },
                        ...runs.map((r) => ({
                          value: r.id,
                          label: r.id,
                          badges: [{ label: r.status, tone: 'muted' as const }],
                        })),
                      ]}
                    />
                    <ArrowRightLeft className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                    <OptionSelect
                      ariaLabel="Target protocol run"
                      value={selectedRunId ?? ''}
                      onChange={(val) => setSelectedRunId(val || null)}
                      size="xs"
                      minMenuWidth="w-56"
                      options={runs.map((r) => ({
                        value: r.id,
                        label: r.id,
                        badges: [{ label: r.status, tone: 'muted' as const }],
                      }))}
                    />
                    <button
                      type="button"
                      onClick={() => void handleCompareDiff()}
                      disabled={!selectedRunId || busyAction === 'diff'}
                      data-testid="protocol-compare-diff-btn"
                      className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-2.5 py-1 rounded-lg text-[11.5px] font-medium disabled:opacity-50"
                    >
                      {busyAction === 'diff' ? 'Comparing…' : 'Compare'}
                    </button>
                  </div>
                )}
              </div>

              {activeDiff ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
                    <div className="rounded-lg border border-hairline bg-desk p-2.5">
                      <div className="text-[10.5px] font-mono uppercase text-ink-muted">
                        Sources Δ
                      </div>
                      <div className="font-mono tabular-nums text-[15px] font-semibold text-ink">
                        +{activeDiff.evidence.added.length} / -{activeDiff.evidence.removed.length}
                      </div>
                      <div className="text-[11px] text-ink-muted">
                        {activeDiff.evidence.unchangedCount} unchanged
                      </div>
                    </div>
                    <div className="rounded-lg border border-hairline bg-desk p-2.5">
                      <div className="text-[10.5px] font-mono uppercase text-ink-muted">
                        Verdict Shifts
                      </div>
                      <div className="font-mono tabular-nums text-[15px] font-semibold text-ink">
                        {activeDiff.verdictShifts.length}
                      </div>
                      <div className="text-[11px] text-ink-muted">
                        {activeDiff.claimChanges.verdictChanged} claim verdict changes
                      </div>
                    </div>
                    <div className="rounded-lg border border-hairline bg-desk p-2.5">
                      <div className="text-[10.5px] font-mono uppercase text-ink-muted">
                        Tier Mix Δ
                      </div>
                      <div className="font-mono tabular-nums text-[12px] text-ink">
                        T1:{formatDelta(activeDiff.tierMixDelta['1'])} · T2:{formatDelta(activeDiff.tierMixDelta['2'])}
                      </div>
                      <div className="font-mono tabular-nums text-[12px] text-ink-muted">
                        T3:{formatDelta(activeDiff.tierMixDelta['3'])} · T4:{formatDelta(activeDiff.tierMixDelta['4'])}
                      </div>
                    </div>
                    <div className="rounded-lg border border-hairline bg-desk p-2.5">
                      <div className="text-[10.5px] font-mono uppercase text-ink-muted">
                        Cost / Latency Δ
                      </div>
                      <div className="font-mono tabular-nums text-[13px] font-semibold text-ink">
                        {formatUsdDelta(activeDiff.costDeltaUsd)}
                      </div>
                      <div className="font-mono tabular-nums text-[11px] text-ink-muted">
                        {formatDelta(activeDiff.latencyDeltaMs, 'ms')}
                      </div>
                    </div>
                  </div>

                  {activeDiff.verdictShifts.length > 0 && (
                    <div className="rounded-lg border border-hairline bg-desk p-3 space-y-1.5">
                      <div className="text-[11px] font-mono uppercase text-ink-muted">
                        Citation Verdict Shifts
                      </div>
                      {activeDiff.verdictShifts.map((shift, idx) => (
                        <div
                          key={`${shift.claimKey}-${idx}`}
                          className="flex flex-wrap items-center justify-between gap-2 text-[12px] font-mono tabular-nums"
                        >
                          <span className="text-ink-secondary">{shift.claimKey}</span>
                          <span className="text-ink">
                            {shift.before} → <strong className="text-accent">{shift.after}</strong>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {(activeDiff.evidence.added.length > 0 || activeDiff.evidence.removed.length > 0) && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      <div className="rounded-lg border border-hairline bg-desk p-3 space-y-1">
                        <div className="text-[11px] font-mono uppercase text-signal-done">
                          Added Sources ({activeDiff.evidence.added.length})
                        </div>
                        {activeDiff.evidence.added.length > 0 ? (
                          <ul className="space-y-1 text-[12px] text-ink-secondary">
                            {activeDiff.evidence.added.slice(0, 8).map((item) => (
                              <li key={item.id} className="truncate">
                                + {item.title} {item.doi ? `(${item.doi})` : ''}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <div className="text-[11.5px] text-ink-muted">None</div>
                        )}
                      </div>
                      <div className="rounded-lg border border-hairline bg-desk p-3 space-y-1">
                        <div className="text-[11px] font-mono uppercase text-signal-error">
                          Removed Sources ({activeDiff.evidence.removed.length})
                        </div>
                        {activeDiff.evidence.removed.length > 0 ? (
                          <ul className="space-y-1 text-[12px] text-ink-secondary">
                            {activeDiff.evidence.removed.slice(0, 8).map((item) => (
                              <li key={item.id} className="truncate">
                                - {item.title} {item.doi ? `(${item.doi})` : ''}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <div className="text-[11.5px] text-ink-muted">None</div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-[12.5px] text-ink-muted">
                  Run <strong className="text-ink">Re-run this protocol</strong> to record a new snapshot and inspect drift versus the baseline run.
                </p>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
});

export default ResearchProtocolPanel;
