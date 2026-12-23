import { memo, type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Download,
  Lock,
  Plus,
  RefreshCw,
  ScanSearch,
  ShieldAlert,
  ShieldOff,
  Trash2,
} from 'lucide-react';
import { DatabaseExportIcon, FingerprintLockIcon } from '../icons';
import { OptionSelect } from '../ui';
import type {
  AirGapStatus,
  CouncilSession,
  CouncilSummary,
  CustomPiiPattern,
  DataInventoryReport,
  PiiAuditEventRecord,
  PiiMode,
  PiiScanResult,
  PrivacySettings,
  ProjectWipePreview,
  WipeProjectReport,
} from '../../council/types';
import { councilClient } from '../../council/client';

export interface PrivacyPanelProps {
  session?: CouncilSession | null;
  summaries?: CouncilSummary[];
  onAirGapChanged?: (status: AirGapStatus) => void;
  onProjectWiped?: (report: WipeProjectReport) => void;
}

const CARD_CLS = 'rounded-2xl border border-hairline bg-paper shadow-[var(--shadow-paper)]';
const INPUT_CLS =
  'w-full h-9 px-3 rounded-lg bg-desk border border-hairline text-[13px] text-ink focus:outline-none focus:border-accent';
const LABEL_CLS = 'text-[11px] font-mono uppercase tracking-[0.06em] text-ink-muted';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1_073_741_824) return `${(bytes / 1_073_741_824).toFixed(2)} GB`;
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  if (bytes >= 1_024) return `${(bytes / 1_024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

function formatShortTime(iso: string): string {
  if (!iso) return '—';
  return iso.replace('T', ' ').slice(0, 19);
}

function piiActionBadgeCls(action: 'warn' | 'redact' | 'block'): string {
  switch (action) {
    case 'block':
      return 'bg-error-tint text-signal-error border-error-border';
    case 'redact':
      return 'bg-accent-tint text-accent border-hairline-strong';
    case 'warn':
    default:
      return 'bg-warn-tint text-signal-warn border-warn-border';
  }
}

const PII_MODES: Array<{ id: PiiMode; label: string; desc: string }> = [
  { id: 'off', label: 'Off', desc: 'Skip pre-egress scanning for all outbound prompts.' },
  { id: 'warn', label: 'Warn', desc: 'Log redacted counts to the audit table and proceed.' },
  { id: 'redact', label: 'Redact', desc: 'Replace matched spans with typed placeholders before egress.' },
  { id: 'block', label: 'Block', desc: 'Abort cloud LLM call with HTTP 422 before any bytes leave.' },
];

export const PrivacyPanel = memo(function PrivacyPanel({
  session,
  summaries = [],
  onAirGapChanged,
  onProjectWiped,
}: PrivacyPanelProps) {
  const [settings, setSettings] = useState<PrivacySettings | null>(null);
  const [airGapStatus, setAirGapStatus] = useState<AirGapStatus | null>(null);
  const [auditEvents, setAuditEvents] = useState<PiiAuditEventRecord[]>([]);
  const [inventory, setInventory] = useState<DataInventoryReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [togglingAirGap, setTogglingAirGap] = useState(false);
  const [endpointDraft, setEndpointDraft] = useState('');
  const [endpointSaving, setEndpointSaving] = useState(false);
  const [endpointError, setEndpointError] = useState<string | null>(null);

  const [piiSaving, setPiiSaving] = useState(false);
  const [patternLabelDraft, setPatternLabelDraft] = useState('');
  const [patternRegexDraft, setPatternRegexDraft] = useState('');
  const [patternError, setPatternError] = useState<string | null>(null);

  const [dryRunText, setDryRunText] = useState('');
  const [dryRunBusy, setDryRunBusy] = useState(false);
  const [dryRunResult, setDryRunResult] = useState<PiiScanResult | null>(null);
  const [dryRunError, setDryRunError] = useState<string | null>(null);
  const [clearingAudit, setClearingAudit] = useState(false);

  const [inventoryLoading, setInventoryLoading] = useState(false);
  const [expandedDb, setExpandedDb] = useState<string | null>('library.db');

  // Wipe project state
  const [wipeTargetId, setWipeTargetId] = useState<string>(session?.id ?? summaries[0]?.id ?? '');
  const [wipePreview, setWipePreview] = useState<ProjectWipePreview | null>(null);
  const [wipePreviewLoading, setWipePreviewLoading] = useState(false);
  const [wipePreviewError, setWipePreviewError] = useState<string | null>(null);
  const [includeExclusiveDocs, setIncludeExclusiveDocs] = useState(false);
  const [confirmWipeId, setConfirmWipeId] = useState('');
  const [wiping, setWiping] = useState(false);
  const [wipeReceipt, setWipeReceipt] = useState<WipeProjectReport | null>(null);
  const [wipeModalOpen, setWipeModalOpen] = useState(false);

  useEffect(() => {
    if (!wipeTargetId) {
      const next = session?.id ?? summaries[0]?.id ?? '';
      if (next) setWipeTargetId(next);
    }
  }, [session?.id, summaries, wipeTargetId]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [privRes, auditRes, invRes] = await Promise.all([
        councilClient.getPrivacySettings(),
        councilClient.getPiiAuditEvents({ limit: 50 }),
        councilClient.getDataInventory(),
      ]);
      setSettings({
        airGapEnabled: privRes.airGapEnabled,
        allowedLocalEndpoints: privRes.allowedLocalEndpoints,
        piiMode: privRes.piiMode,
        customPiiPatterns: privRes.customPiiPatterns,
      });
      setAirGapStatus(privRes.airGapStatus);
      onAirGapChanged?.(privRes.airGapStatus);
      setAuditEvents(auditRes.events);
      setInventory(invRes);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load Privacy & Air-Gap settings.');
    } finally {
      setLoading(false);
    }
  }, [onAirGapChanged]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const refreshInventory = useCallback(async () => {
    setInventoryLoading(true);
    try {
      const inv = await councilClient.getDataInventory();
      setInventory(inv);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to refresh data inventory.',
      });
    } finally {
      setInventoryLoading(false);
    }
  }, []);

  const wipePreviewReqIdRef = useRef(0);

  const refreshWipePreview = useCallback(async (councilId: string) => {
    const reqId = ++wipePreviewReqIdRef.current;
    if (!councilId) {
      setWipePreview(null);
      setWipePreviewError(null);
      setWipePreviewLoading(false);
      return;
    }
    setWipePreviewLoading(true);
    setWipePreviewError(null);
    try {
      const preview = await councilClient.getProjectWipePreview(councilId);
      if (wipePreviewReqIdRef.current !== reqId) return;
      setWipePreview(preview);
    } catch (err) {
      if (wipePreviewReqIdRef.current !== reqId) return;
      setWipePreview(null);
      setWipePreviewError(err instanceof Error ? err.message : 'Unable to preview project data.');
    } finally {
      if (wipePreviewReqIdRef.current === reqId) {
        setWipePreviewLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (wipeTargetId) {
      void refreshWipePreview(wipeTargetId);
    }
  }, [wipeTargetId, refreshWipePreview]);

  const handleToggleAirGap = async () => {
    if (!airGapStatus) return;
    setTogglingAirGap(true);
    setNotice(null);
    try {
      const next = await councilClient.setAirGapMode(!airGapStatus.enabled);
      setAirGapStatus(next);
      setSettings((prev) => (prev ? { ...prev, airGapEnabled: next.enabled } : prev));
      onAirGapChanged?.(next);
      setNotice({
        kind: 'success',
        text: next.enabled
          ? 'Air-Gap Mode enabled and persisted. External egress is blocked.'
          : 'Air-Gap Mode disabled and persisted.',
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to toggle Air-Gap Mode.',
      });
    } finally {
      setTogglingAirGap(false);
    }
  };

  const handleAddEndpoint = async (e: FormEvent) => {
    e.preventDefault();
    const raw = endpointDraft.trim();
    if (!raw || !settings) return;
    setEndpointSaving(true);
    setEndpointError(null);
    setNotice(null);
    try {
      const nextList = Array.from(new Set([...settings.allowedLocalEndpoints, raw]));
      const res = await councilClient.updatePrivacySettings({ allowedLocalEndpoints: nextList });
      setSettings({
        airGapEnabled: res.airGapEnabled,
        allowedLocalEndpoints: res.allowedLocalEndpoints,
        piiMode: res.piiMode,
        customPiiPatterns: res.customPiiPatterns,
      });
      setAirGapStatus(res.airGapStatus);
      onAirGapChanged?.(res.airGapStatus);
      setEndpointDraft('');
      setNotice({ kind: 'success', text: `Added pinned local endpoint ${raw}.` });
    } catch (err) {
      setEndpointError(err instanceof Error ? err.message : 'Endpoint rejected.');
    } finally {
      setEndpointSaving(false);
    }
  };

  const handleRemoveEndpoint = async (target: string) => {
    if (!settings) return;
    setEndpointSaving(true);
    setEndpointError(null);
    try {
      const nextList = settings.allowedLocalEndpoints.filter((ep) => ep !== target);
      const res = await councilClient.updatePrivacySettings({ allowedLocalEndpoints: nextList });
      setSettings({
        airGapEnabled: res.airGapEnabled,
        allowedLocalEndpoints: res.allowedLocalEndpoints,
        piiMode: res.piiMode,
        customPiiPatterns: res.customPiiPatterns,
      });
      setAirGapStatus(res.airGapStatus);
      onAirGapChanged?.(res.airGapStatus);
    } catch (err) {
      setEndpointError(err instanceof Error ? err.message : 'Failed to remove endpoint.');
    } finally {
      setEndpointSaving(false);
    }
  };

  const handleChangePiiMode = async (mode: PiiMode) => {
    if (!settings || settings.piiMode === mode) return;
    setPiiSaving(true);
    setNotice(null);
    try {
      const res = await councilClient.updatePrivacySettings({ piiMode: mode });
      setSettings({
        airGapEnabled: res.airGapEnabled,
        allowedLocalEndpoints: res.allowedLocalEndpoints,
        piiMode: res.piiMode,
        customPiiPatterns: res.customPiiPatterns,
      });
      setNotice({ kind: 'success', text: `Pre-egress PII scanner set to "${mode}".` });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to update PII mode.',
      });
    } finally {
      setPiiSaving(false);
    }
  };

  const handleAddCustomPattern = async (e: FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    const label = patternLabelDraft.trim();
    const pattern = patternRegexDraft.trim();
    if (!label || !pattern) return;
    setPatternError(null);
    setPiiSaving(true);
    try {
      const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'custom';
      const nextItem: CustomPiiPattern = {
        id: `${slug}_${Date.now().toString(36).slice(-4)}`,
        label,
        pattern,
        category: 'custom',
        enabled: true,
      };
      const res = await councilClient.updatePrivacySettings({
        customPiiPatterns: [...settings.customPiiPatterns, nextItem],
      });
      setSettings({
        airGapEnabled: res.airGapEnabled,
        allowedLocalEndpoints: res.allowedLocalEndpoints,
        piiMode: res.piiMode,
        customPiiPatterns: res.customPiiPatterns,
      });
      setPatternLabelDraft('');
      setPatternRegexDraft('');
      setNotice({ kind: 'success', text: `Added custom pattern "${label}".` });
    } catch (err) {
      setPatternError(err instanceof Error ? err.message : 'Pattern rejected.');
    } finally {
      setPiiSaving(false);
    }
  };

  const handleRemoveCustomPattern = async (id: string) => {
    if (!settings) return;
    setPiiSaving(true);
    try {
      const res = await councilClient.updatePrivacySettings({
        customPiiPatterns: settings.customPiiPatterns.filter((p) => p.id !== id),
      });
      setSettings({
        airGapEnabled: res.airGapEnabled,
        allowedLocalEndpoints: res.allowedLocalEndpoints,
        piiMode: res.piiMode,
        customPiiPatterns: res.customPiiPatterns,
      });
    } catch (err) {
      setPatternError(err instanceof Error ? err.message : 'Failed to remove pattern.');
    } finally {
      setPiiSaving(false);
    }
  };

  const handleDryRunScan = async () => {
    if (!dryRunText.trim()) {
      setDryRunResult(null);
      return;
    }
    setDryRunBusy(true);
    setDryRunError(null);
    try {
      const res = await councilClient.scanTextForPii({
        text: dryRunText,
        mode: 'redact',
        customPatterns: settings?.customPiiPatterns ?? [],
      });
      setDryRunResult(res);
    } catch (err) {
      setDryRunError(err instanceof Error ? err.message : 'Scan failed.');
    } finally {
      setDryRunBusy(false);
    }
  };

  const handleClearAudit = async () => {
    setClearingAudit(true);
    try {
      await councilClient.clearPiiAuditEvents();
      setAuditEvents([]);
      setNotice({ kind: 'success', text: 'Cleared redacted PII audit log.' });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to clear PII audit log.',
      });
    } finally {
      setClearingAudit(false);
    }
  };

  const triggerDownload = (filename: string, content: string, mimeType: string) => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleExportJson = () => {
    if (!inventory) return;
    triggerDownload(
      'council-data-inventory.json',
      JSON.stringify(inventory, null, 2),
      'application/json;charset=utf-8',
    );
  };

  const handleExportCsv = async () => {
    try {
      const csv = await councilClient.downloadDataInventoryCsv();
      triggerDownload('council-data-inventory.csv', csv, 'text/csv;charset=utf-8');
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to export CSV inventory.',
      });
    }
  };

  const handleExecuteWipe = async () => {
    if (!wipeTargetId || confirmWipeId.trim() !== wipeTargetId) return;
    setWiping(true);
    setNotice(null);
    try {
      const report = await councilClient.wipeProject(wipeTargetId, {
        includeExclusiveLibraryDocs: includeExclusiveDocs,
        confirmCouncilId: confirmWipeId.trim(),
      });
      setWipeReceipt(report);
      setWipeModalOpen(false);
      setConfirmWipeId('');
      setIncludeExclusiveDocs(false);
      setWipePreview(null);
      setWipeTargetId('');
      onProjectWiped?.(report);
      setNotice({
        kind: 'success',
        text: `Wiped project "${report.wipedCouncilId}" (${report.verifiedClean ? 'verified clean' : 'check remaining rows'}).`,
      });
      await Promise.allSettled([
        refreshInventory(),
        councilClient.getPiiAuditEvents({ limit: 50 }).then((r) => setAuditEvents(r.events)),
      ]);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to wipe project.',
      });
    } finally {
      setWiping(false);
    }
  };

  const projectOptions = useMemo(() => {
    const map = new Map<string, string>();
    if (session) map.set(session.id, session.title || session.id);
    for (const s of summaries) {
      if (!map.has(s.id)) map.set(s.id, s.title || s.id);
    }
    return Array.from(map.entries()).map(([id, title]) => ({ id, title }));
  }, [session, summaries]);

  if (loading && !settings) {
    return (
      <div data-testid="privacy-loading" className="space-y-4">
        <div className="h-28 rounded-2xl border border-hairline bg-recessed/70" />
        <div className="h-44 rounded-2xl border border-hairline bg-recessed/60" />
        <div className="h-52 rounded-2xl border border-hairline bg-recessed/50" />
      </div>
    );
  }

  if (loadError && !settings) {
    return (
      <div
        data-testid="privacy-error"
        className="rounded-2xl border border-error-border bg-error-tint p-5 space-y-3"
      >
        <div className="flex items-start gap-2.5 text-signal-error">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1">
            <div className="text-[13.5px] font-semibold">Privacy settings unavailable</div>
            <p className="text-[12.5px] text-ink-secondary">{loadError}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="t3-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8 px-3 rounded-lg text-[12px] inline-flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Retry</span>
        </button>
      </div>
    );
  }

  const isAirGapOn = Boolean(airGapStatus?.enabled);

  return (
    <div data-testid="privacy-panel" className="space-y-6">
      {/* Status feedback banner */}
      {notice && (
        <div
          role="status"
          aria-live="polite"
          data-testid="privacy-notice"
          className={`rounded-xl border px-4 py-2.5 text-[12.5px] flex items-center justify-between gap-2 ${
            notice.kind === 'error'
              ? 'border-error-border bg-error-tint text-signal-error'
              : 'border-done-border bg-done-tint text-signal-done'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-[11px] font-mono underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* 1. Air-Gap Mode & Explicit Local Endpoints */}
      <section className={`${CARD_CLS} p-6 space-y-5`}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <div className="flex items-center gap-2">
              {isAirGapOn ? (
                <ShieldOff className="w-4 h-4 text-signal-warn shrink-0" aria-hidden="true" />
              ) : (
                <FingerprintLockIcon className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
              )}
              <h2 className="text-[15px] font-semibold text-ink">Air-Gap Mode (Persisted)</h2>
              <span
                className={`px-2 py-0.5 rounded-full font-mono text-[10.5px] border tabular-nums ${
                  isAirGapOn
                    ? 'bg-warn-tint text-signal-warn border-warn-border'
                    : 'bg-recessed text-ink-muted border-hairline'
                }`}
              >
                {isAirGapOn ? `ACTIVE · ${airGapStatus?.source}` : 'OFFLINE GUARD READY'}
              </span>
            </div>
            <p className="text-[12.5px] text-ink-secondary leading-relaxed">
              Blocks all non-loopback outbound HTTP, HTTPS, fetch, TCP, and TLS egress across Council
              and persists across restarts. CLI flag <span className="font-mono">--air-gap</span> or{' '}
              <span className="font-mono">COUNCIL_AIR_GAP=1</span> always takes precedence on startup.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={isAirGapOn}
            disabled={togglingAirGap}
            data-testid="air-gap-toggle"
            onClick={() => void handleToggleAirGap()}
            className={`relative h-8 w-14 rounded-full border transition-colors shrink-0 disabled:opacity-50 ${
              isAirGapOn
                ? 'bg-signal-warn border-warn-border'
                : 'bg-desk border-hairline-strong'
            }`}
          >
            <span
              className={`block h-6 w-6 rounded-full bg-paper shadow-2xs transition-transform ${
                isAirGapOn ? 'translate-x-7' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        {/* Disabled features list */}
        <div className="space-y-2">
          <div className={LABEL_CLS}>
            Features Disabled While Air-Gap Is Active ({airGapStatus?.disabledFeatures.length ?? 0})
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {(airGapStatus?.disabledFeatures ?? []).map((feat) => (
              <div
                key={feat.id}
                className={`p-3 rounded-xl border space-y-0.5 ${
                  isAirGapOn ? 'bg-warn-tint/40 border-warn-border' : 'bg-desk/60 border-hairline'
                }`}
              >
                <div className="text-[12.5px] font-medium text-ink">{feat.label}</div>
                <p className="text-[11.5px] text-ink-muted leading-snug">{feat.description}</p>
              </div>
            ))}
          </div>
          {airGapStatus?.bypassCaveat && (
            <p className="text-[11.5px] text-ink-muted border-t border-hairline/70 pt-2">
              <strong className="text-ink-secondary">Scope note:</strong> {airGapStatus.bypassCaveat}
            </p>
          )}
        </div>

        {/* Allowed Local Endpoints editor */}
        <div className="space-y-3 pt-2 border-t border-hairline">
          <div className="space-y-0.5">
            <div className={LABEL_CLS}>Allowed Local / LAN Endpoints</div>
            <p className="text-[12px] text-ink-muted">
              Loopback (<span className="font-mono">localhost</span>, <span className="font-mono">127.x.x.x</span>,{' '}
              <span className="font-mono">::1</span>) is always permitted. Pin additional LAN Ollama/LM Studio
              origins strictly by IP literal + port (no wildcards or DNS hostnames).
            </p>
          </div>
          <form onSubmit={(e) => void handleAddEndpoint(e)} className="flex flex-wrap gap-2">
            <input
              type="text"
              value={endpointDraft}
              onChange={(e) => {
                setEndpointDraft(e.target.value);
                if (endpointError) setEndpointError(null);
              }}
              placeholder="http://192.168.1.50:11434"
              aria-label="Allowed local endpoint origin"
              data-testid="allowed-endpoint-input"
              className={`${INPUT_CLS} flex-1 min-w-[220px] font-mono text-[12px]`}
            />
            <button
              type="submit"
              disabled={endpointSaving || !endpointDraft.trim()}
              data-testid="add-endpoint-btn"
              className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-9 px-3.5 rounded-lg text-[12px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Allow Origin</span>
            </button>
          </form>
          {endpointError && (
            <div role="alert" className="text-[12px] text-signal-error">
              {endpointError}
            </div>
          )}
          {(settings?.allowedLocalEndpoints.length ?? 0) === 0 ? (
            <div className="rounded-xl border border-dashed border-hairline bg-desk/50 px-3.5 py-2.5 text-[12px] text-ink-muted">
              No extra LAN origins allowlisted — only loopback traffic is allowed in Air-Gap mode.
            </div>
          ) : (
            <ul className="space-y-1.5">
              {settings?.allowedLocalEndpoints.map((ep) => (
                <li
                  key={ep}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-desk border border-hairline"
                >
                  <span className="font-mono text-[12px] text-ink tabular-nums">{ep}</span>
                  <button
                    type="button"
                    disabled={endpointSaving}
                    onClick={() => void handleRemoveEndpoint(ep)}
                    aria-label={`Remove ${ep}`}
                    className="h-7 w-7 rounded-md inline-flex items-center justify-center text-ink-muted hover:text-signal-error hover:bg-error-tint"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Recent Blocked Egress Log */}
        <div className="space-y-2 pt-2 border-t border-hairline">
          <div className="flex items-center justify-between gap-2">
            <div className={LABEL_CLS}>
              Recent Blocked Egress (<span className="tabular-nums">{airGapStatus?.blockedCount ?? 0}</span> total)
            </div>
            <button
              type="button"
              onClick={() => void loadAll()}
              className="t3-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-7 px-2.5 rounded-lg text-[11px] inline-flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" aria-hidden="true" />
              <span>Refresh</span>
            </button>
          </div>
          {(airGapStatus?.recentBlocked.length ?? 0) === 0 ? (
            <div className="rounded-xl border border-dashed border-hairline bg-desk/50 px-3.5 py-3 text-[12px] text-ink-muted">
              No outbound egress attempts have been blocked in this server process.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-hairline">
              <table className="w-full text-left text-[11.5px]">
                <thead className="bg-desk border-b border-hairline text-ink-muted font-mono uppercase text-[10.5px]">
                  <tr>
                    <th className="px-3 py-2">Time (UTC)</th>
                    <th className="px-3 py-2">Layer</th>
                    <th className="px-3 py-2">Host</th>
                    <th className="px-3 py-2">Target</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {airGapStatus?.recentBlocked.slice().reverse().map((item, idx) => (
                    <tr key={`${item.timestamp}-${idx}`} className="bg-paper">
                      <td className="px-3 py-2 font-mono text-ink-muted whitespace-nowrap tabular-nums">
                        {formatShortTime(item.timestamp)}
                      </td>
                      <td className="px-3 py-2 font-mono text-signal-warn whitespace-nowrap">{item.layer}</td>
                      <td className="px-3 py-2 font-mono text-ink whitespace-nowrap">{item.host}</td>
                      <td className="px-3 py-2 font-mono text-ink-secondary truncate max-w-[300px]" title={item.target}>
                        {item.target}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* 2. Pre-Egress PII & Secret Scanner */}
      <section className={`${CARD_CLS} p-6 space-y-5`}>
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
            <h2 className="text-[15px] font-semibold text-ink">Pre-Egress PII &amp; Secret Scanner</h2>
          </div>
          <p className="text-[12.5px] text-ink-secondary">
            Scans prompts before sending to cloud LLM providers for API keys, PEM private keys, emails,
            phones, SSNs, Luhn-checked credit cards, IBANs, and custom regexes. Local Ollama / LM Studio
            endpoints skip scanning automatically. Citation IDs (<span className="font-mono">[ev-N]</span>,{' '}
            <span className="font-mono">[cit-N]</span>), DOIs, and p-values are always protected.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5" role="radiogroup" aria-label="PII Scanner Mode">
          {PII_MODES.map((m) => {
            const active = settings?.piiMode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={piiSaving}
                data-testid={`pii-mode-${m.id}`}
                onClick={() => void handleChangePiiMode(m.id)}
                className={`p-3 rounded-xl border text-left transition-colors space-y-1 ${
                  active
                    ? 'bg-accent-tint border-accent text-ink'
                    : 'bg-desk/60 border-hairline text-ink-secondary hover:border-hairline-strong'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[13px] font-semibold text-ink">{m.label}</span>
                  {active && <Check className="w-3.5 h-3.5 text-accent" aria-hidden="true" />}
                </div>
                <p className="text-[11.5px] text-ink-muted leading-snug">{m.desc}</p>
              </button>
            );
          })}
        </div>

        {/* Custom Regex Patterns */}
        <div className="space-y-2.5 pt-2 border-t border-hairline">
          <div className={LABEL_CLS}>Custom Regex Patterns (ReDoS-validated)</div>
          <form onSubmit={(e) => void handleAddCustomPattern(e)} className="grid grid-cols-1 sm:grid-cols-[1fr_1.4fr_auto] gap-2">
            <input
              type="text"
              value={patternLabelDraft}
              onChange={(e) => setPatternLabelDraft(e.target.value)}
              placeholder="Label (e.g. Internal Patient ID)"
              aria-label="Custom PII pattern label"
              className={INPUT_CLS}
            />
            <input
              type="text"
              value={patternRegexDraft}
              onChange={(e) => {
                setPatternRegexDraft(e.target.value);
                if (patternError) setPatternError(null);
              }}
              placeholder="PAT-\d{6}"
              aria-label="Custom PII regex pattern"
              className={`${INPUT_CLS} font-mono text-[12px]`}
            />
            <button
              type="submit"
              disabled={piiSaving || !patternLabelDraft.trim() || !patternRegexDraft.trim()}
              className="t3-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-9 px-3 rounded-lg text-[12px] font-medium disabled:opacity-50"
            >
              Add Pattern
            </button>
          </form>
          {patternError && (
            <div role="alert" className="text-[12px] text-signal-error">
              {patternError}
            </div>
          )}
          {(settings?.customPiiPatterns.length ?? 0) > 0 && (
            <ul className="space-y-1.5">
              {settings?.customPiiPatterns.map((pat) => (
                <li
                  key={pat.id}
                  className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-desk border border-hairline text-[12px]"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span className="font-medium text-ink">{pat.label}</span>
                    <code className="font-mono text-[11px] text-accent truncate">{pat.pattern}</code>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRemoveCustomPattern(pat.id)}
                    aria-label={`Delete pattern ${pat.label}`}
                    className="h-6 w-6 rounded inline-flex items-center justify-center text-ink-muted hover:text-signal-error hover:bg-error-tint"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Dry-run tester */}
        <div className="space-y-2.5 pt-2 border-t border-hairline">
          <div className={LABEL_CLS}>Live Dry-Run Preview (Never Logged or Sent)</div>
          <textarea
            value={dryRunText}
            onChange={(e) => setDryRunText(e.target.value)}
            rows={3}
            placeholder="Paste sample text with an email, API key, [ev-12], DOI, or p = 0.001 to preview redaction..."
            data-testid="pii-dryrun-input"
            className="w-full rounded-xl bg-desk border border-hairline p-3 text-[12.5px] font-mono text-ink focus:outline-none focus:border-accent"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={dryRunBusy || !dryRunText.trim()}
              data-testid="pii-dryrun-btn"
              onClick={() => void handleDryRunScan()}
              className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8 px-3.5 rounded-lg text-[12px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <ScanSearch className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{dryRunBusy ? 'Scanning…' : 'Preview Scan'}</span>
            </button>
            {dryRunError && <span className="text-[12px] text-signal-error">{dryRunError}</span>}
          </div>
          {dryRunResult && (
            <div
              data-testid="pii-dryrun-result"
              className="rounded-xl border border-hairline bg-desk/70 p-3.5 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <span className="font-medium text-ink">
                  {dryRunResult.hasFindings
                    ? `Detected ${dryRunResult.findingCount} finding(s)`
                    : 'No sensitive data detected'}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(dryRunResult.categories).map(([cat, count]) => (
                    <span
                      key={cat}
                      className="px-2 py-0.5 rounded-full bg-warn-tint border border-warn-border text-signal-warn font-mono text-[10.5px] tabular-nums"
                    >
                      {cat}: {count}
                    </span>
                  ))}
                </div>
              </div>
              <pre className="whitespace-pre-wrap break-words font-mono text-[11.5px] text-ink-secondary bg-paper border border-hairline rounded-lg p-2.5">
                {dryRunResult.redactedText}
              </pre>
            </div>
          )}
        </div>

        {/* Redacted Audit Log */}
        <div className="space-y-2 pt-2 border-t border-hairline">
          <div className="flex items-center justify-between gap-2">
            <div className={LABEL_CLS}>
              Redacted Audit Events (<span className="tabular-nums">{auditEvents.length}</span>)
            </div>
            {auditEvents.length > 0 && (
              <button
                type="button"
                disabled={clearingAudit}
                onClick={() => void handleClearAudit()}
                className="t3-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-7 px-2.5 rounded-lg text-[11px] inline-flex items-center gap-1 disabled:opacity-50"
              >
                <Trash2 className="w-3 h-3" aria-hidden="true" />
                <span>Clear Log</span>
              </button>
            )}
          </div>
          {auditEvents.length === 0 ? (
            <div className="rounded-xl border border-dashed border-hairline bg-desk/50 px-3.5 py-3 text-[12px] text-ink-muted">
              No PII or secret scanner events recorded yet. Raw secrets are never stored in this table.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-hairline">
              <table className="w-full text-left text-[11.5px]">
                <thead className="bg-desk border-b border-hairline text-ink-muted font-mono uppercase text-[10.5px]">
                  <tr>
                    <th className="px-3 py-2">Time</th>
                    <th className="px-3 py-2">Action</th>
                    <th className="px-3 py-2">Provider / Model</th>
                    <th className="px-3 py-2">Count</th>
                    <th className="px-3 py-2">Categories</th>
                    <th className="px-3 py-2">Redacted Preview</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {auditEvents.map((ev) => (
                    <tr key={ev.id} className="bg-paper">
                      <td className="px-3 py-2 font-mono text-ink-muted whitespace-nowrap tabular-nums">
                        {formatShortTime(ev.createdAt)}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span className={`px-2 py-0.5 rounded-full border font-mono text-[10.5px] ${piiActionBadgeCls(ev.action)}`}>
                          {ev.action}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-mono text-ink whitespace-nowrap">
                        {ev.provider} / {ev.model}
                      </td>
                      <td className="px-3 py-2 font-mono text-ink tabular-nums">{ev.findingCount}</td>
                      <td className="px-3 py-2 font-mono text-ink-secondary">
                        {Object.entries(ev.categories).map(([c, n]) => `${c}:${n}`).join(', ')}
                      </td>
                      <td className="px-3 py-2 font-mono text-ink-muted truncate max-w-[260px]" title={ev.previewRedacted}>
                        {ev.previewRedacted || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* 3. Exportable Data Inventory */}
      <section className={`${CARD_CLS} p-6 space-y-4`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <DatabaseExportIcon className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
              <h2 className="text-[15px] font-semibold text-ink">Local Data Inventory</h2>
            </div>
            <p className="text-[12.5px] text-ink-secondary">
              Complete inventory of every local SQLite database, table row count, blob store, encryption
              status, and configured cloud vs local provider.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={inventoryLoading}
              onClick={() => void refreshInventory()}
              className="t3-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8 px-2.5 rounded-lg text-[12px] inline-flex items-center gap-1"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              disabled={!inventory}
              data-testid="export-inventory-json"
              onClick={handleExportJson}
              className="t3-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8 px-3 rounded-lg text-[12px] inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Export JSON</span>
            </button>
            <button
              type="button"
              disabled={!inventory}
              data-testid="export-inventory-csv"
              onClick={() => void handleExportCsv()}
              className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8 px-3 rounded-lg text-[12px] font-medium inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Export CSV</span>
            </button>
          </div>
        </div>

        {inventory && (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="p-3.5 rounded-xl bg-desk border border-hairline">
                <div className={LABEL_CLS}>SQLite DBs</div>
                <div className="font-mono text-[18px] font-medium text-ink tabular-nums mt-1">
                  {formatBytes(inventory.totals.totalDbBytes)}
                </div>
                <div className="font-mono text-[11px] text-ink-muted tabular-nums">
                  {inventory.totals.totalDbRows.toLocaleString()} rows
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-desk border border-hairline">
                <div className={LABEL_CLS}>Files &amp; Blobs</div>
                <div className="font-mono text-[18px] font-medium text-ink tabular-nums mt-1">
                  {formatBytes(inventory.totals.totalFileBytes)}
                </div>
                <div className="font-mono text-[11px] text-ink-muted tabular-nums">
                  {inventory.artifactStore.fileCount} blobs · {inventory.libraryFiles.fileCount} PDFs
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-desk border border-hairline">
                <div className={LABEL_CLS}>Encryption</div>
                <div className="font-mono text-[15px] font-medium text-ink mt-1">
                  {inventory.encryption.libraryEncrypted ? inventory.encryption.libraryMode : 'plaintext'}
                </div>
                <div className="font-mono text-[11px] text-ink-muted">
                  key vault: {inventory.encryption.keyStoreConfigured ? 'present' : 'none'}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-desk border border-hairline">
                <div className={LABEL_CLS}>Providers</div>
                <div className="font-mono text-[18px] font-medium text-ink tabular-nums mt-1">
                  {inventory.totals.configuredCloudProviders} cloud / {inventory.totals.configuredLocalProviders} local
                </div>
                <div className="font-mono text-[11px] text-ink-muted">configured</div>
              </div>
            </div>

            <div className="space-y-2">
              {inventory.databases.map((db) => {
                const isExpanded = expandedDb === db.name;
                return (
                  <div key={db.name} className="rounded-xl border border-hairline overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setExpandedDb(isExpanded ? null : db.name)}
                      className="w-full px-4 py-2.5 bg-desk/70 hover:bg-desk flex items-center justify-between gap-3 text-left transition-colors"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="font-mono text-[12.5px] font-medium text-ink">{db.name}</span>
                        <span className="font-mono text-[10.5px] px-1.5 py-0.5 rounded bg-paper border border-hairline text-ink-muted tabular-nums">
                          v{db.userVersion}
                        </span>
                        <span
                          className={`font-mono text-[10.5px] px-1.5 py-0.5 rounded border ${
                            db.encryption.encrypted
                              ? 'bg-done-tint border-done-border text-signal-done'
                              : 'bg-recessed border-hairline text-ink-muted'
                          }`}
                        >
                          {db.encryption.mode}
                        </span>
                      </div>
                      <div className="font-mono text-[11.5px] text-ink-secondary tabular-nums shrink-0">
                        {db.tables.length} tables · {db.totalRows.toLocaleString()} rows ·{' '}
                        {formatBytes(db.byteSize + db.walBytes + db.shmBytes)}
                      </div>
                    </button>
                    {isExpanded && (
                      <div className="p-3 bg-paper border-t border-hairline overflow-x-auto">
                        {db.tables.length === 0 ? (
                          <div className="text-[12px] text-ink-muted px-1">
                            {db.exists ? 'No tables found.' : 'Database file not yet created.'}
                          </div>
                        ) : (
                          <table className="w-full text-left text-[11.5px]">
                            <thead className="text-ink-muted font-mono uppercase text-[10.5px] border-b border-hairline">
                              <tr>
                                <th className="py-1.5 px-2">Table</th>
                                <th className="py-1.5 px-2 text-right">Rows</th>
                                <th className="py-1.5 px-2">Note</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-hairline/70">
                              {db.tables.map((t) => (
                                <tr key={t.name}>
                                  <td className="py-1.5 px-2 font-mono text-ink">{t.name}</td>
                                  <td className="py-1.5 px-2 font-mono text-ink text-right tabular-nums">
                                    {t.rowCount.toLocaleString()}
                                  </td>
                                  <td className="py-1.5 px-2 text-ink-muted">{t.note ?? ''}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* 4. One-Click Wipe Project */}
      <section className={`${CARD_CLS} p-6 space-y-4 border-error-border/70`}>
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-signal-error">
            <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
            <h2 className="text-[15px] font-semibold">Wipe Project (Irreversible)</h2>
          </div>
          <p className="text-[12.5px] text-ink-secondary">
            Atomically purges a project&apos;s rows from <span className="font-mono">chats.db</span>,{' '}
            <span className="font-mono">revisions.db</span>, <span className="font-mono">extraction_queue.db</span>,{' '}
            <span className="font-mono">discovery-audit.db</span>, scoped <span className="font-mono">research_alerts</span>,{' '}
            <span className="font-mono">pii_audit_events</span>, unreferenced <span className="font-mono">.artifacts</span> blobs,
            caches, and workspace directory. Shared library documents remain intact unless opted in.
          </p>
        </div>

        {wipeReceipt && (
          <div
            data-testid="wipe-receipt"
            className={`rounded-xl border p-4 space-y-2 text-[12px] ${
              wipeReceipt.verifiedClean
                ? 'border-done-border bg-done-tint text-signal-done'
                : 'border-warn-border bg-warn-tint text-signal-warn'
            }`}
          >
            <div className="font-semibold">
              Wipe Receipt — {wipeReceipt.wipedCouncilId} (
              {wipeReceipt.verifiedClean ? 'Verified Clean' : 'Partial Cleanup'})
            </div>
            <div className="font-mono text-[11px] tabular-nums grid grid-cols-2 sm:grid-cols-4 gap-2 text-ink-secondary">
              <span>DB rows: {wipeReceipt.removedDbRows.total}</span>
              <span>Blobs: {wipeReceipt.removedArtifactBlobs}</span>
              <span>Exclusive docs: {wipeReceipt.removedExclusiveLibraryDocs}</span>
              <span>Shared preserved: {wipeReceipt.preservedSharedLibraryDocs}</span>
            </div>
          </div>
        )}

        {projectOptions.length === 0 ? (
          <div className="rounded-xl border border-dashed border-hairline bg-desk/50 px-3.5 py-3 text-[12px] text-ink-muted">
            No projects exist yet to wipe.
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex-1 min-w-[220px] space-y-1.5">
                <span className={LABEL_CLS}>Target Project</span>
                <OptionSelect
                  testId="wipe-target-select"
                  ariaLabel="Target Project"
                  value={wipeTargetId}
                  onChange={(val) => {
                    setWipeTargetId(val);
                    setConfirmWipeId('');
                    setIncludeExclusiveDocs(false);
                  }}
                  size="md"
                  fullWidth
                  options={projectOptions.map((opt) => ({
                    value: opt.id,
                    label: opt.title,
                    meta: opt.id,
                  }))}
                />
              </label>
              <button
                type="button"
                disabled={!wipePreview || !wipePreview.exists || wipePreviewLoading}
                data-testid="open-wipe-modal-btn"
                onClick={() => {
                  setConfirmWipeId('');
                  setWipeModalOpen(true);
                }}
                className="h-9 px-4 rounded-lg border border-error-border bg-error-tint text-signal-error text-[12.5px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Wipe Project…</span>
              </button>
            </div>

            {wipePreviewLoading && (
              <div className="h-16 rounded-xl bg-recessed/60 border border-hairline" />
            )}
            {wipePreviewError && (
              <div className="text-[12px] text-signal-error">{wipePreviewError}</div>
            )}
            {wipePreview && !wipePreviewLoading && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="p-3 rounded-xl bg-desk border border-hairline">
                  <div className={LABEL_CLS}>DB Rows</div>
                  <div className="font-mono text-[15px] font-medium text-ink tabular-nums">
                    {wipePreview.totalRowsToRemove}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-desk border border-hairline">
                  <div className={LABEL_CLS}>Artifact Blobs</div>
                  <div className="font-mono text-[15px] font-medium text-ink tabular-nums">
                    {wipePreview.artifactBlobsUnreferenced}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-desk border border-hairline">
                  <div className={LABEL_CLS}>Workspace Size</div>
                  <div className="font-mono text-[15px] font-medium text-ink tabular-nums">
                    {formatBytes(wipePreview.workspaceBytes)}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-desk border border-hairline">
                  <div className={LABEL_CLS}>Library Docs</div>
                  <div className="font-mono text-[12.5px] font-medium text-ink tabular-nums mt-0.5">
                    {wipePreview.exclusiveLibraryDocCount} excl · {wipePreview.sharedLibraryDocCount} shared
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Wipe Confirmation Modal */}
      {wipeModalOpen && wipePreview && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm project wipe"
          data-testid="wipe-confirm-modal"
          className="fixed inset-0 z-50 bg-ink/40 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-hairline-strong bg-elevated shadow-[var(--shadow-float)] p-6 space-y-4">
            <div className="space-y-1">
              <div className="text-[15px] font-semibold text-signal-error">
                Confirm permanent wipe
              </div>
              <p className="text-[12.5px] text-ink-secondary">
                This permanently deletes <span className="font-mono font-medium text-ink">{wipePreview.totalRowsToRemove}</span>{' '}
                database rows, <span className="font-mono font-medium text-ink">{wipePreview.artifactBlobsUnreferenced}</span>{' '}
                unreferenced blobs, and <span className="font-mono font-medium text-ink">{formatBytes(wipePreview.workspaceBytes)}</span>{' '}
                of workspace files for <span className="font-mono text-ink">{wipePreview.councilId}</span>.
              </p>
            </div>

            {wipePreview.exclusiveLibraryDocCount > 0 && (
              <label className="flex items-start gap-2.5 p-3 rounded-xl border border-hairline bg-desk/70 text-[12px] text-ink-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeExclusiveDocs}
                  onChange={(e) => setIncludeExclusiveDocs(e.target.checked)}
                  data-testid="wipe-exclusive-docs-checkbox"
                  className="mt-0.5"
                />
                <span>
                  Also permanently delete{' '}
                  <strong className="font-mono text-ink">{wipePreview.exclusiveLibraryDocCount}</strong>{' '}
                  library document(s) linked exclusively to this project ({wipePreview.sharedLibraryDocCount} shared doc(s) remain untouched).
                </span>
              </label>
            )}

            <label className="block space-y-1.5">
              <span className={LABEL_CLS}>
                Type <span className="text-ink">{wipePreview.councilId}</span> to confirm
              </span>
              <input
                type="text"
                value={confirmWipeId}
                onChange={(e) => setConfirmWipeId(e.target.value)}
                data-testid="wipe-confirm-input"
                placeholder={wipePreview.councilId}
                className={`${INPUT_CLS} font-mono text-[12px]`}
              />
            </label>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={wiping}
                onClick={() => setWipeModalOpen(false)}
                className="t3-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8.5 px-3.5 rounded-lg text-[12.5px]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={wiping || confirmWipeId.trim() !== wipePreview.councilId}
                data-testid="wipe-confirm-submit"
                onClick={() => void handleExecuteWipe()}
                className="h-8.5 px-4 rounded-lg border border-error-border bg-signal-error text-on-primary text-[12.5px] font-medium disabled:opacity-45"
              >
                {wiping ? 'Wiping…' : 'Wipe Permanently'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
