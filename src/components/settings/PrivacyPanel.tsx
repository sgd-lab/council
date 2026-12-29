import { memo, type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
import { Button, OptionSelect, Switch } from '../ui';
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
import { triggerBlobDownload } from '../../council/downloadHelper';

export interface PrivacyPanelProps {
  session?: CouncilSession | null;
  summaries?: CouncilSummary[];
  onAirGapChanged?: (status: AirGapStatus) => void;
  onProjectWiped?: (report: WipeProjectReport) => void;
}

const CARD_CLS = 'rounded-xl border border-border bg-surface';
const INPUT_CLS =
  'w-full h-9 px-3 rounded-lg bg-surface border border-input text-[13px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent';
const LABEL_CLS = 'text-xs font-medium text-muted-foreground';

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
      return 'bg-recessed text-signal-error border-border';
    case 'redact':
      return 'bg-recessed text-accent border-border';
    case 'warn':
    default:
      return 'bg-recessed text-signal-warn border-border';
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

  useEffect(() => {
    if (!wipeModalOpen || !wipePreview) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !wiping) {
        e.preventDefault();
        setWipeModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [wipeModalOpen, wipePreview, wiping]);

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
    triggerBlobDownload(new Blob([content], { type: mimeType }), filename);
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
        <div className="h-28 rounded-xl border border-border bg-recessed/60" />
        <div className="h-44 rounded-xl border border-border bg-recessed/50" />
        <div className="h-52 rounded-xl border border-border bg-recessed/40" />
      </div>
    );
  }

  if (loadError && !settings) {
    return (
      <div
        data-testid="privacy-error"
        className="rounded-xl border border-border bg-surface p-5 space-y-3"
      >
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-signal-error shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1">
            <div className="text-[13.5px] font-semibold text-foreground">Privacy settings unavailable</div>
            <p className="text-[12.5px] text-muted-foreground">{loadError}</p>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={() => void loadAll()}>
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Retry</span>
        </Button>
      </div>
    );
  }

  const isAirGapOn = Boolean(airGapStatus?.enabled);

  return (
    <div data-testid="privacy-panel" className="space-y-5">
      {/* Status feedback banner (errors & non-obvious actions only) */}
      {notice && (
        <div
          role={notice.kind === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          data-testid="privacy-notice"
          className="rounded-lg border border-border bg-surface px-3.5 py-2.5 text-[12.5px] text-foreground flex items-center justify-between gap-3"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            {notice.kind === 'error' ? (
              <AlertTriangle className="w-3.5 h-3.5 text-signal-error shrink-0" aria-hidden="true" />
            ) : (
              <Check className="w-3.5 h-3.5 text-signal-done shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">{notice.text}</span>
          </span>
          <Button variant="ghost" size="xs" onClick={() => setNotice(null)} className="shrink-0">
            Dismiss
          </Button>
        </div>
      )}

      {/* 1. Air-Gap Mode & Explicit Local Endpoints */}
      <section className={`${CARD_CLS} p-5 space-y-5`}>
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2.5">
              {isAirGapOn ? (
                <ShieldOff className="w-4 h-4 text-signal-warn shrink-0" aria-hidden="true" />
              ) : (
                <FingerprintLockIcon className="w-4 h-4 text-muted-foreground shrink-0" aria-hidden="true" />
              )}
              <h2 className="text-[14px] font-semibold text-foreground">Air-Gap Mode</h2>
              <span
                className={`text-xs font-medium tabular-nums ${
                  isAirGapOn ? 'text-signal-warn' : 'text-muted-foreground'
                }`}
              >
                {isAirGapOn ? `Active · ${airGapStatus?.source}` : 'Off'}
              </span>
            </div>
            <p className="text-[12.5px] text-muted-foreground leading-relaxed">
              Blocks all non-loopback outbound HTTP, HTTPS, fetch, TCP, and TLS egress across Council
              and persists across restarts. CLI flag <span className="font-mono text-foreground">--air-gap</span> or{' '}
              <span className="font-mono text-foreground">COUNCIL_AIR_GAP=1</span> always takes precedence on startup.
            </p>
          </div>
          <Switch
            checked={isAirGapOn}
            onCheckedChange={() => void handleToggleAirGap()}
            disabled={togglingAirGap}
            aria-label="Toggle Air-Gap Mode"
            data-testid="air-gap-toggle"
            className="shrink-0 mt-0.5"
          />
        </div>

        {/* Disabled features list — clean hairline-divided layout, zero nested cards */}
        <div className="space-y-3 pt-4 border-t border-border">
          <div className="flex items-center justify-between gap-2">
            <div className={LABEL_CLS}>
              Disabled while Air-Gap is active ({airGapStatus?.disabledFeatures.length ?? 0})
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
            {(airGapStatus?.disabledFeatures ?? []).map((feat) => (
              <div key={feat.id} className="space-y-0.5">
                <div className="text-[12.5px] font-medium text-foreground">{feat.label}</div>
                <p className="text-xs text-muted-foreground leading-snug">{feat.description}</p>
              </div>
            ))}
          </div>
          {airGapStatus?.bypassCaveat && (
            <p className="text-xs text-muted-foreground pt-2 border-t border-border/70">
              <strong className="font-medium text-foreground">Scope note:</strong> {airGapStatus.bypassCaveat}
            </p>
          )}
        </div>

        {/* Allowed Local Endpoints editor */}
        <div className="space-y-3 pt-4 border-t border-border">
          <div className="space-y-0.5">
            <div className={LABEL_CLS}>Allowed local / LAN endpoints</div>
            <p className="text-xs text-muted-foreground">
              Loopback (<span className="font-mono text-foreground">localhost</span>, <span className="font-mono text-foreground">127.x.x.x</span>,{' '}
              <span className="font-mono text-foreground">::1</span>) is always permitted. Pin additional LAN Ollama or LM Studio
              origins strictly by IP literal and port.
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
              className={`${INPUT_CLS} flex-1 min-w-[220px] font-mono text-xs`}
            />
            <Button
              type="submit"
              variant="outline"
              size="default"
              disabled={endpointSaving || !endpointDraft.trim()}
              data-testid="add-endpoint-btn"
              className="h-9"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Allow origin</span>
            </Button>
          </form>
          {endpointError && (
            <div role="alert" className="text-xs text-signal-error">
              {endpointError}
            </div>
          )}
          {(settings?.allowedLocalEndpoints.length ?? 0) === 0 ? (
            <p className="text-xs text-muted-foreground">
              No extra LAN origins allowlisted — only loopback traffic is allowed in Air-Gap mode.
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {settings?.allowedLocalEndpoints.map((ep) => (
                <li
                  key={ep}
                  className="flex items-center justify-between gap-2 px-3 py-2"
                >
                  <span className="font-mono text-xs text-foreground tabular-nums">{ep}</span>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={endpointSaving}
                    onClick={() => void handleRemoveEndpoint(ep)}
                    aria-label={`Remove ${ep}`}
                    className="text-muted-foreground hover:text-signal-error hover:bg-error-tint"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Recent Blocked Egress Log */}
        <div className="space-y-2.5 pt-4 border-t border-border">
          <div className="flex items-center justify-between gap-2">
            <div className={LABEL_CLS}>
              Recent blocked egress (<span className="tabular-nums">{airGapStatus?.blockedCount ?? 0}</span> total)
            </div>
            <Button variant="outline" size="xs" onClick={() => void loadAll()}>
              <RefreshCw className="w-3 h-3" aria-hidden="true" />
              <span>Refresh</span>
            </Button>
          </div>
          {(airGapStatus?.recentBlocked.length ?? 0) === 0 ? (
            <p className="text-xs text-muted-foreground">
              No outbound egress attempts have been blocked in this server process.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-left text-xs">
                <thead className="bg-background border-b border-border text-muted-foreground text-[11px] font-medium">
                  <tr>
                    <th className="px-3 py-2 font-medium">Time (UTC)</th>
                    <th className="px-3 py-2 font-medium">Layer</th>
                    <th className="px-3 py-2 font-medium">Host</th>
                    <th className="px-3 py-2 font-medium">Target</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {airGapStatus?.recentBlocked.slice().reverse().map((item, idx) => (
                    <tr key={`${item.timestamp}-${idx}`} className="bg-surface">
                      <td className="px-3 py-2 font-mono text-muted-foreground whitespace-nowrap tabular-nums">
                        {formatShortTime(item.timestamp)}
                      </td>
                      <td className="px-3 py-2 font-mono text-signal-warn whitespace-nowrap">{item.layer}</td>
                      <td className="px-3 py-2 font-mono text-foreground whitespace-nowrap">{item.host}</td>
                      <td className="px-3 py-2 font-mono text-muted-foreground truncate max-w-[300px]" title={item.target}>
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
      <section className={`${CARD_CLS} p-5 space-y-5`}>
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-muted-foreground shrink-0" aria-hidden="true" />
            <h2 className="text-[14px] font-semibold text-foreground">Pre-Egress PII &amp; Secret Scanner</h2>
          </div>
          <p className="text-[12.5px] text-muted-foreground leading-relaxed">
            Scans prompts before sending to cloud LLM providers for API keys, PEM private keys, emails,
            phones, SSNs, Luhn-checked credit cards, IBANs, and custom regexes. Local Ollama and LM Studio
            endpoints skip scanning automatically. Citation IDs (<span className="font-mono text-foreground">[ev-N]</span>,{' '}
            <span className="font-mono text-foreground">[cit-N]</span>), DOIs, and p-values are always protected.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2" role="radiogroup" aria-label="PII Scanner Mode">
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
                className={`p-3 rounded-lg border text-left transition-colors space-y-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
                  active
                    ? 'bg-surface border-accent text-foreground'
                    : 'bg-background border-border text-muted-foreground hover:border-border-strong hover:text-foreground'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[13px] font-medium text-foreground">{m.label}</span>
                  {active && <Check className="w-3.5 h-3.5 text-accent" aria-hidden="true" />}
                </div>
                <p className="text-xs text-muted-foreground leading-snug">{m.desc}</p>
              </button>
            );
          })}
        </div>

        {/* Custom Regex Patterns */}
        <div className="space-y-2.5 pt-4 border-t border-border">
          <div className={LABEL_CLS}>Custom regex patterns (ReDoS-validated)</div>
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
              className={`${INPUT_CLS} font-mono text-xs`}
            />
            <Button
              type="submit"
              variant="outline"
              size="default"
              disabled={piiSaving || !patternLabelDraft.trim() || !patternRegexDraft.trim()}
              className="h-9"
            >
              Add pattern
            </Button>
          </form>
          {patternError && (
            <div role="alert" className="text-xs text-signal-error">
              {patternError}
            </div>
          )}
          {(settings?.customPiiPatterns.length ?? 0) > 0 && (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {settings?.customPiiPatterns.map((pat) => (
                <li
                  key={pat.id}
                  className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span className="font-medium text-foreground">{pat.label}</span>
                    <code className="font-mono text-[11px] text-muted-foreground truncate">{pat.pattern}</code>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => void handleRemoveCustomPattern(pat.id)}
                    aria-label={`Delete pattern ${pat.label}`}
                    className="text-muted-foreground hover:text-signal-error hover:bg-error-tint"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Dry-run tester */}
        <div className="space-y-2.5 pt-4 border-t border-border">
          <div className={LABEL_CLS}>Live dry-run preview (never logged or sent)</div>
          <textarea
            value={dryRunText}
            onChange={(e) => setDryRunText(e.target.value)}
            rows={3}
            placeholder="Paste sample text with an email, API key, [ev-12], DOI, or p = 0.001 to preview redaction..."
            data-testid="pii-dryrun-input"
            className="w-full rounded-lg bg-surface border border-input p-3 text-xs font-mono text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          />
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={dryRunBusy || !dryRunText.trim()}
              data-testid="pii-dryrun-btn"
              onClick={() => void handleDryRunScan()}
            >
              <ScanSearch className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{dryRunBusy ? 'Scanning…' : 'Preview scan'}</span>
            </Button>
            {dryRunError && <span className="text-xs text-signal-error">{dryRunError}</span>}
          </div>
          {dryRunResult && (
            <div
              data-testid="pii-dryrun-result"
              className="rounded-lg border border-border bg-background p-3.5 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-foreground">
                  {dryRunResult.hasFindings
                    ? `Detected ${dryRunResult.findingCount} finding(s)`
                    : 'No sensitive data detected'}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(dryRunResult.categories).map(([cat, count]) => (
                    <span
                      key={cat}
                      className="px-2 py-0.5 rounded bg-recessed border border-border text-signal-warn font-mono text-[11px] tabular-nums"
                    >
                      {cat}: {count}
                    </span>
                  ))}
                </div>
              </div>
              <pre className="whitespace-pre-wrap break-words font-mono text-xs text-ink-secondary bg-surface border border-border rounded-md p-2.5">
                {dryRunResult.redactedText}
              </pre>
            </div>
          )}
        </div>

        {/* Redacted Audit Log */}
        <div className="space-y-2.5 pt-4 border-t border-border">
          <div className="flex items-center justify-between gap-2">
            <div className={LABEL_CLS}>
              Redacted audit events (<span className="tabular-nums">{auditEvents.length}</span>)
            </div>
            {auditEvents.length > 0 && (
              <Button
                variant="outline"
                size="xs"
                disabled={clearingAudit}
                onClick={() => void handleClearAudit()}
              >
                <Trash2 className="w-3 h-3" aria-hidden="true" />
                <span>Clear log</span>
              </Button>
            )}
          </div>
          {auditEvents.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No PII or secret scanner events recorded yet. Raw secrets are never stored in this table.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-left text-xs">
                <thead className="bg-background border-b border-border text-muted-foreground text-[11px] font-medium">
                  <tr>
                    <th className="px-3 py-2 font-medium">Time</th>
                    <th className="px-3 py-2 font-medium">Action</th>
                    <th className="px-3 py-2 font-medium">Provider / Model</th>
                    <th className="px-3 py-2 font-medium">Count</th>
                    <th className="px-3 py-2 font-medium">Categories</th>
                    <th className="px-3 py-2 font-medium">Redacted preview</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {auditEvents.map((ev) => (
                    <tr key={ev.id} className="bg-surface">
                      <td className="px-3 py-2 font-mono text-muted-foreground whitespace-nowrap tabular-nums">
                        {formatShortTime(ev.createdAt)}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span className={`px-2 py-0.5 rounded border font-mono text-[11px] ${piiActionBadgeCls(ev.action)}`}>
                          {ev.action}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-mono text-foreground whitespace-nowrap">
                        {ev.provider} / {ev.model}
                      </td>
                      <td className="px-3 py-2 font-mono text-foreground tabular-nums">{ev.findingCount}</td>
                      <td className="px-3 py-2 font-mono text-muted-foreground">
                        {Object.entries(ev.categories).map(([c, n]) => `${c}:${n}`).join(', ')}
                      </td>
                      <td className="px-3 py-2 font-mono text-muted-foreground truncate max-w-[260px]" title={ev.previewRedacted}>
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
      <section className={`${CARD_CLS} p-5 space-y-4`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <DatabaseExportIcon className="w-4 h-4 text-muted-foreground shrink-0" aria-hidden="true" />
              <h2 className="text-[14px] font-semibold text-foreground">Local Data Inventory</h2>
            </div>
            <p className="text-[12.5px] text-muted-foreground">
              Inventory of every local SQLite database, table row count, blob store, encryption
              status, and configured provider.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              disabled={inventoryLoading}
              onClick={() => void refreshInventory()}
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Refresh</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!inventory}
              data-testid="export-inventory-json"
              onClick={handleExportJson}
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Export JSON</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!inventory}
              data-testid="export-inventory-csv"
              onClick={() => void handleExportCsv()}
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Export CSV</span>
            </Button>
          </div>
        </div>

        {inventory && (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border rounded-lg border border-border bg-background/60">
              <div className="p-3.5">
                <div className={LABEL_CLS}>SQLite DBs</div>
                <div className="font-mono text-base font-medium text-foreground tabular-nums mt-1">
                  {formatBytes(inventory.totals.totalDbBytes)}
                </div>
                <div className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {inventory.totals.totalDbRows.toLocaleString()} rows
                </div>
              </div>
              <div className="p-3.5">
                <div className={LABEL_CLS}>Files &amp; blobs</div>
                <div className="font-mono text-base font-medium text-foreground tabular-nums mt-1">
                  {formatBytes(inventory.totals.totalFileBytes)}
                </div>
                <div className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {inventory.artifactStore.fileCount} blobs · {inventory.libraryFiles.fileCount} PDFs
                </div>
              </div>
              <div className="p-3.5">
                <div className={LABEL_CLS}>Encryption</div>
                <div className="font-mono text-sm font-medium text-foreground mt-1">
                  {inventory.encryption.libraryEncrypted ? inventory.encryption.libraryMode : 'plaintext'}
                </div>
                <div className="font-mono text-[11px] text-muted-foreground">
                  key vault: {inventory.encryption.keyStoreConfigured ? 'present' : 'none'}
                </div>
              </div>
              <div className="p-3.5">
                <div className={LABEL_CLS}>Providers</div>
                <div className="font-mono text-base font-medium text-foreground tabular-nums mt-1">
                  {inventory.totals.configuredCloudProviders} cloud / {inventory.totals.configuredLocalProviders} local
                </div>
                <div className="font-mono text-[11px] text-muted-foreground">configured</div>
              </div>
            </div>

            <div className="divide-y divide-border rounded-lg border border-border overflow-hidden">
              {inventory.databases.map((db) => {
                const isExpanded = expandedDb === db.name;
                return (
                  <div key={db.name}>
                    <button
                      type="button"
                      onClick={() => setExpandedDb(isExpanded ? null : db.name)}
                      className="w-full px-3.5 py-2.5 bg-surface hover:bg-hover flex items-center justify-between gap-3 text-left transition-colors"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="font-mono text-xs font-medium text-foreground">{db.name}</span>
                        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                          v{db.userVersion}
                        </span>
                        <span
                          className={`font-mono text-[11px] ${
                            db.encryption.encrypted ? 'text-signal-done' : 'text-muted-foreground'
                          }`}
                        >
                          {db.encryption.mode}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-muted-foreground tabular-nums shrink-0">
                        {db.tables.length} tables · {db.totalRows.toLocaleString()} rows ·{' '}
                        {formatBytes(db.byteSize + db.walBytes + db.shmBytes)}
                      </div>
                    </button>
                    {isExpanded && (
                      <div className="p-3 bg-background border-t border-border overflow-x-auto">
                        {db.tables.length === 0 ? (
                          <div className="text-xs text-muted-foreground px-1">
                            {db.exists ? 'No tables found.' : 'Database file not yet created.'}
                          </div>
                        ) : (
                          <table className="w-full text-left text-xs">
                            <thead className="text-muted-foreground text-[11px] font-medium border-b border-border">
                              <tr>
                                <th className="py-1.5 px-2 font-medium">Table</th>
                                <th className="py-1.5 px-2 font-medium text-right">Rows</th>
                                <th className="py-1.5 px-2 font-medium">Note</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-border/70">
                              {db.tables.map((t) => (
                                <tr key={t.name}>
                                  <td className="py-1.5 px-2 font-mono text-foreground">{t.name}</td>
                                  <td className="py-1.5 px-2 font-mono text-foreground text-right tabular-nums">
                                    {t.rowCount.toLocaleString()}
                                  </td>
                                  <td className="py-1.5 px-2 text-muted-foreground">{t.note ?? ''}</td>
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
      <section className={`${CARD_CLS} p-5 space-y-4`}>
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-signal-error shrink-0" aria-hidden="true" />
            <h2 className="text-[14px] font-semibold text-foreground">Wipe Project</h2>
          </div>
          <p className="text-[12.5px] text-muted-foreground leading-relaxed">
            Irreversibly purges a project&apos;s rows from <span className="font-mono text-foreground">chats.db</span>,{' '}
            <span className="font-mono text-foreground">revisions.db</span>, <span className="font-mono text-foreground">extraction_queue.db</span>,{' '}
            <span className="font-mono text-foreground">discovery-audit.db</span>, scoped <span className="font-mono text-foreground">research_alerts</span>,{' '}
            <span className="font-mono text-foreground">pii_audit_events</span>, unreferenced <span className="font-mono text-foreground">.artifacts</span> blobs,
            caches, and workspace directory. Shared library documents remain intact unless opted in.
          </p>
        </div>

        {wipeReceipt && (
          <div
            data-testid="wipe-receipt"
            className="rounded-lg border border-border bg-background p-3.5 space-y-2 text-xs"
          >
            <div
              className={`font-semibold inline-flex items-center gap-1.5 ${
                wipeReceipt.verifiedClean ? 'text-signal-done' : 'text-signal-warn'
              }`}
            >
              {wipeReceipt.verifiedClean ? (
                <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>
                Wipe receipt — {wipeReceipt.wipedCouncilId} (
                {wipeReceipt.verifiedClean ? 'Verified clean' : 'Partial cleanup'})
              </span>
            </div>
            <div className="font-mono text-[11px] tabular-nums grid grid-cols-2 sm:grid-cols-4 gap-2 text-muted-foreground">
              <span>DB rows: {wipeReceipt.removedDbRows.total}</span>
              <span>Blobs: {wipeReceipt.removedArtifactBlobs}</span>
              <span>Exclusive docs: {wipeReceipt.removedExclusiveLibraryDocs}</span>
              <span>Shared preserved: {wipeReceipt.preservedSharedLibraryDocs}</span>
            </div>
          </div>
        )}

        {projectOptions.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No projects exist yet to wipe.
          </p>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex-1 min-w-[220px] space-y-1.5">
                <span className={LABEL_CLS}>Target project</span>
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
              <Button
                type="button"
                variant="destructive-outline"
                size="default"
                disabled={!wipePreview || !wipePreview.exists || wipePreviewLoading}
                data-testid="open-wipe-modal-btn"
                onClick={() => {
                  setConfirmWipeId('');
                  setWipeModalOpen(true);
                }}
                className="h-9"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Wipe project…</span>
              </Button>
            </div>

            {wipePreviewLoading && (
              <div className="h-16 rounded-lg bg-recessed/60 border border-border" />
            )}
            {wipePreviewError && (
              <div className="text-xs text-signal-error">{wipePreviewError}</div>
            )}
            {wipePreview && !wipePreviewLoading && (
              <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border rounded-lg border border-border bg-background/60">
                <div className="p-3">
                  <div className={LABEL_CLS}>DB rows</div>
                  <div className="font-mono text-sm font-medium text-foreground tabular-nums mt-0.5">
                    {wipePreview.totalRowsToRemove}
                  </div>
                </div>
                <div className="p-3">
                  <div className={LABEL_CLS}>Artifact blobs</div>
                  <div className="font-mono text-sm font-medium text-foreground tabular-nums mt-0.5">
                    {wipePreview.artifactBlobsUnreferenced}
                  </div>
                </div>
                <div className="p-3">
                  <div className={LABEL_CLS}>Workspace size</div>
                  <div className="font-mono text-sm font-medium text-foreground tabular-nums mt-0.5">
                    {formatBytes(wipePreview.workspaceBytes)}
                  </div>
                </div>
                <div className="p-3">
                  <div className={LABEL_CLS}>Library docs</div>
                  <div className="font-mono text-xs font-medium text-foreground tabular-nums mt-1">
                    {wipePreview.exclusiveLibraryDocCount} excl · {wipePreview.sharedLibraryDocCount} shared
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Wipe Confirmation Modal */}
      {wipeModalOpen && wipePreview && (() => {
        const wipeModal = (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm project wipe"
          data-testid="wipe-confirm-modal"
          onClick={(e) => {
            if (e.target === e.currentTarget && !wiping) {
              setWipeModalOpen(false);
            }
          }}
          className="fixed inset-0 z-50 bg-backdrop flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-border-strong bg-surface-raised shadow-[var(--shadow-lg)] p-6 space-y-4">
            <div className="space-y-1">
              <div className="text-[15px] font-semibold text-foreground">
                Confirm permanent wipe
              </div>
              <p className="text-[12.5px] text-muted-foreground leading-relaxed">
                This permanently deletes <span className="font-mono font-medium text-foreground">{wipePreview.totalRowsToRemove}</span>{' '}
                database rows, <span className="font-mono font-medium text-foreground">{wipePreview.artifactBlobsUnreferenced}</span>{' '}
                unreferenced blobs, and <span className="font-mono font-medium text-foreground">{formatBytes(wipePreview.workspaceBytes)}</span>{' '}
                of workspace files for <span className="font-mono text-foreground">{wipePreview.councilId}</span>.
              </p>
            </div>

            {wipePreview.exclusiveLibraryDocCount > 0 && (
              <label className="flex items-start gap-2.5 p-3 rounded-lg border border-border bg-background text-xs text-muted-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeExclusiveDocs}
                  onChange={(e) => setIncludeExclusiveDocs(e.target.checked)}
                  data-testid="wipe-exclusive-docs-checkbox"
                  className="mt-0.5"
                />
                <span>
                  Also permanently delete{' '}
                  <strong className="font-mono text-foreground">{wipePreview.exclusiveLibraryDocCount}</strong>{' '}
                  library document(s) linked exclusively to this project ({wipePreview.sharedLibraryDocCount} shared doc(s) remain untouched).
                </span>
              </label>
            )}

            <label className="block space-y-1.5">
              <span className={LABEL_CLS}>
                Type <span className="font-mono text-foreground">{wipePreview.councilId}</span> to confirm
              </span>
              <input
                type="text"
                value={confirmWipeId}
                onChange={(e) => setConfirmWipeId(e.target.value)}
                data-testid="wipe-confirm-input"
                placeholder={wipePreview.councilId}
                className={`${INPUT_CLS} font-mono text-xs`}
              />
            </label>

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={wiping}
                onClick={() => setWipeModalOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={wiping || confirmWipeId.trim() !== wipePreview.councilId}
                data-testid="wipe-confirm-submit"
                onClick={() => void handleExecuteWipe()}
              >
                {wiping ? 'Wiping…' : 'Wipe permanently'}
              </Button>
            </div>
          </div>
        </div>
        );
        return typeof document !== 'undefined' ? createPortal(wipeModal, document.body) : wipeModal;
      })()}
    </div>
  );
});
