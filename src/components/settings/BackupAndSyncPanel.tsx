import { memo, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  Clock,
  Download,
  FileArchive,
  FolderSync,
  Lock,
  RefreshCw,
  RotateCcw,
  Upload,
} from 'lucide-react';
import { SealCheckIcon, SecretMaskBarIcon } from '../icons';
import { Button, Input, OptionSelect, Switch } from '../ui';
import type {
  BackupRestoreReceipt,
  BackupRunRecord,
  BackupScheduleConfig,
  BackupVerifyResponse,
  CouncilSession,
  CouncilSummary,
  ProjectBundleImportResponse,
  SyncTargetRecord,
} from '../../council/types';
import { councilClient } from '../../council/client';
import { downloadFromUrl } from '../../council/downloadHelper';

export interface BackupAndSyncPanelProps {
  session?: CouncilSession | null;
  summaries?: CouncilSummary[];
}

const CARD_CLS = 'rounded-xl border border-border bg-surface overflow-hidden';
const INPUT_CLS =
  'w-full h-8.5 px-3 rounded-lg bg-desk/50 border border-border text-[12.5px] text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-accent';
const LABEL_CLS = 'text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1_073_741_824) return `${(bytes / 1_073_741_824).toFixed(2)} GB`;
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  if (bytes >= 1_024) return `${(bytes / 1_024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

function formatShortTime(iso?: string | null): string {
  if (!iso) return '—';
  return iso.replace('T', ' ').slice(0, 19);
}

function statusBadgeCls(status: string): string {
  switch (status) {
    case 'verified':
    case 'restored':
    case 'ok':
      return 'bg-done-tint text-signal-done border-done-border';
    case 'failed':
    case 'error':
      return 'bg-error-tint text-signal-error border-error-border';
    case 'completed':
    default:
      return 'bg-accent-tint text-accent border-hairline-strong';
  }
}

export const BackupAndSyncPanel = memo(function BackupAndSyncPanel({
  session,
  summaries = [],
}: BackupAndSyncPanelProps) {
  const [runs, setRuns] = useState<BackupRunRecord[]>([]);
  const [schedule, setSchedule] = useState<BackupScheduleConfig | null>(null);
  const [syncTargets, setSyncTargets] = useState<SyncTargetRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Create backup state
  const [passphrase, setPassphrase] = useState('');
  const [includeKeys, setIncludeKeys] = useState(false);
  const [creating, setCreating] = useState(false);

  // Verify / Restore modal state
  const [activeRun, setActiveRun] = useState<BackupRunRecord | null>(null);
  const [actionMode, setActionMode] = useState<'verify' | 'restore' | null>(null);
  const [actionPassphrase, setActionPassphrase] = useState('');
  const [restoreKeys, setRestoreKeys] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [verifyResult, setVerifyResult] = useState<BackupVerifyResponse | null>(null);
  const [restoreReceipt, setRestoreReceipt] = useState<BackupRestoreReceipt | null>(null);
  const [armedRestoreRunId, setArmedRestoreRunId] = useState<string | null>(null);
  const armedRestoreTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (armedRestoreTimerRef.current !== null) window.clearTimeout(armedRestoreTimerRef.current);
    };
  }, []);

  // Schedule draft state
  const [schedEnabled, setSchedEnabled] = useState(false);
  const [schedInterval, setSchedInterval] = useState(24);
  const [schedRetention, setSchedRetention] = useState(7);
  const [schedDir, setSchedDir] = useState('');
  const [savingSched, setSavingSched] = useState(false);

  // Portable project bundle state
  const [exportCouncilId, setExportCouncilId] = useState<string>(session?.id ?? summaries[0]?.id ?? '');
  const [exportingBundle, setExportingBundle] = useState(false);
  const [exportingOverleaf, setExportingOverleaf] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importTitle, setImportTitle] = useState('');
  const [conflictPolicy, setConflictPolicy] = useState<'new_id' | 'skip'>('new_id');
  const [importingBundle, setImportingBundle] = useState(false);
  const [importReceipt, setImportReceipt] = useState<ProjectBundleImportResponse | null>(null);

  // Obsidian sync state
  const [obsidianDir, setObsidianDir] = useState('');
  const [obsidianDirection, setObsidianDirection] = useState<'export' | 'bidirectional' | 'import'>('export');
  const [syncingObsidian, setSyncingObsidian] = useState(false);

  useEffect(() => {
    if (!exportCouncilId && (session?.id || summaries[0]?.id)) {
      setExportCouncilId(session?.id ?? summaries[0]?.id ?? '');
    }
  }, [exportCouncilId, session?.id, summaries]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await councilClient.listBackups();
      setRuns(data.runs);
      setSchedule(data.schedule);
      setSyncTargets(data.syncTargets);
      setSchedEnabled(data.schedule.scheduleEnabled);
      setSchedInterval(data.schedule.intervalHours);
      setSchedRetention(data.schedule.retentionCount);
      setSchedDir(data.schedule.targetDir);
      const lastObs = data.syncTargets.find((t) => t.provider === 'obsidian');
      if (lastObs) setObsidianDir((prev) => prev || lastObs.targetPath);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load backup and sync state.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateBackup = async (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    if (includeKeys && !passphrase.trim()) {
      setNotice({
        kind: 'error',
        text: 'An encryption passphrase is required when including API keys (provider_keys.json).',
      });
      return;
    }
    setCreating(true);
    try {
      const res = await councilClient.createFullBackup({
        passphrase: passphrase.trim() || undefined,
        includeKeys,
      });
      setRuns((prev) => [res.run, ...prev]);
      setPassphrase('');
      setIncludeKeys(false);
      setNotice({
        kind: 'success',
        text: `Full backup created (${formatBytes(res.run.sizeBytes)}, SHA-256 ${res.run.sha256.slice(0, 12)}).`,
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to create backup.',
      });
    } finally {
      setCreating(false);
    }
  };

  const openRunAction = (run: BackupRunRecord, mode: 'verify' | 'restore') => {
    setActiveRun(run);
    setActionMode(mode);
    setActionPassphrase('');
    setRestoreKeys(false);
    setVerifyResult(null);
    setRestoreReceipt(null);
    setArmedRestoreRunId(null);
  };

  const handleVerifyOrRestore = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeRun || !actionMode) return;
    if (actionMode === 'restore' && armedRestoreRunId !== activeRun.id) {
      setArmedRestoreRunId(activeRun.id);
      if (armedRestoreTimerRef.current !== null) window.clearTimeout(armedRestoreTimerRef.current);
      armedRestoreTimerRef.current = window.setTimeout(() => {
        armedRestoreTimerRef.current = null;
        setArmedRestoreRunId((prev) => (prev === activeRun.id ? null : prev));
      }, 4000);
      return;
    }
    if (armedRestoreTimerRef.current !== null) {
      window.clearTimeout(armedRestoreTimerRef.current);
      armedRestoreTimerRef.current = null;
    }
    setArmedRestoreRunId(null);
    setActionBusy(true);
    setNotice(null);
    try {
      if (actionMode === 'verify') {
        const res = await councilClient.verifyFullBackup({
          runId: activeRun.id,
          passphrase: actionPassphrase || undefined,
        });
        setVerifyResult(res);
        if (res.valid) {
          setNotice({ kind: 'success', text: `Backup ${activeRun.id} verified cleanly.` });
          void loadData();
        } else {
          setNotice({ kind: 'error', text: res.errors.join(' ') || 'Integrity check failed.' });
        }
      } else {
        const receipt = await councilClient.restoreFullBackup({
          runId: activeRun.id,
          passphrase: actionPassphrase || undefined,
          restoreKeys,
        });
        setRestoreReceipt(receipt);
        setNotice({
          kind: 'success',
          text: `Restored ${receipt.restoredDatabases.length} databases and ${receipt.restoredFiles} files.`,
        });
        void loadData();
      }
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : `${actionMode} failed.`,
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveSchedule = async (e: FormEvent) => {
    e.preventDefault();
    setSavingSched(true);
    setNotice(null);
    try {
      const res = await councilClient.updateBackupSchedule({
        scheduleEnabled: schedEnabled,
        intervalHours: schedInterval,
        retentionCount: schedRetention,
        targetDir: schedDir.trim() || undefined,
      });
      setSchedule(res.schedule);
      setSchedDir(res.schedule.targetDir);
      setNotice({ kind: 'success', text: 'Backup schedule settings saved.' });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to save schedule.',
      });
    } finally {
      setSavingSched(false);
    }
  };

  const handleExportProjectBundle = async () => {
    if (!exportCouncilId) return;
    setExportingBundle(true);
    setNotice(null);
    try {
      const url = councilClient.getProjectBundleExportUrl(exportCouncilId);
      const result = await downloadFromUrl(url, `${exportCouncilId}.council-project.zip`);
      setNotice({ kind: 'success', text: `Exported ${result.filename} (${formatBytes(result.bytes)}).` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Export failed.' });
    } finally {
      setExportingBundle(false);
    }
  };

  const handleExportOverleafZip = async () => {
    if (!exportCouncilId) return;
    setExportingOverleaf(true);
    setNotice(null);
    try {
      const url = councilClient.getOverleafZipUrl(exportCouncilId, 'apa', true);
      const result = await downloadFromUrl(url, `${exportCouncilId}-overleaf.zip`);
      setNotice({ kind: 'success', text: `Exported ${result.filename} (${formatBytes(result.bytes)}).` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Overleaf export failed.' });
    } finally {
      setExportingOverleaf(false);
    }
  };

  const handleImportBundle = async (e: FormEvent) => {
    e.preventDefault();
    if (!importFile) {
      setNotice({ kind: 'error', text: 'Select a .council-project.zip archive first.' });
      return;
    }
    setImportingBundle(true);
    setImportReceipt(null);
    setNotice(null);
    try {
      const res = await councilClient.importProjectBundleFile(importFile, {
        newTitle: importTitle.trim() || undefined,
        conflictPolicy,
      });
      setImportReceipt(res);
      setImportFile(null);
      setImportTitle('');
      setNotice({
        kind: 'success',
        text: res.skipped
          ? `Skipped import because project "${res.councilId}" already exists.`
          : `Imported "${res.title}" as ${res.councilId}.`,
      });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Bundle import failed.' });
    } finally {
      setImportingBundle(false);
    }
  };

  const handleObsidianSync = async (e: FormEvent) => {
    e.preventDefault();
    if (!obsidianDir.trim()) {
      setNotice({ kind: 'error', text: 'Enter a local Obsidian vault directory path.' });
      return;
    }
    setSyncingObsidian(true);
    setNotice(null);
    try {
      await councilClient.triggerObsidianSync({
        vaultDir: obsidianDir.trim(),
        direction: obsidianDirection,
        councilId: exportCouncilId || undefined,
      });
      setNotice({ kind: 'success', text: `Obsidian vault synced (${obsidianDirection}).` });
      void loadData();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Obsidian sync failed.' });
      void loadData();
    } finally {
      setSyncingObsidian(false);
    }
  };

  if (loading) {
    return (
      <div data-testid="backup-panel-loading" className="space-y-4">
        <div className="h-36 rounded-xl border border-border bg-recessed/40" />
        <div className="h-28 rounded-xl border border-border bg-recessed/35" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div
        role="alert"
        data-testid="backup-panel-error"
        className="rounded-xl border border-error-border bg-error-tint/60 p-4 flex items-start justify-between gap-4"
      >
        <div className="space-y-0.5">
          <div className="text-[13.5px] font-semibold text-signal-error">Unable to load backups</div>
          <p className="text-[12.5px] text-muted-foreground">{loadError}</p>
        </div>
        <Button variant="outline" size="xs" onClick={() => void loadData()} className="shrink-0">
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Retry</span>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-5" data-testid="backup-and-sync-panel">
      {notice && (
        <div
          role="status"
          aria-live="polite"
          className={`rounded-xl border px-4 py-2.5 text-[12.5px] flex items-start justify-between gap-3 ${
            notice.kind === 'error'
              ? 'border-error-border bg-error-tint/70 text-signal-error'
              : 'border-done-border bg-done-tint/70 text-signal-done'
          }`}
        >
          <div className="flex items-start gap-2">
            {notice.kind === 'error' ? (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <Check className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <span>{notice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-[11px] font-mono underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* 1. One-Click Full Local Backup */}
      <section className={CARD_CLS}>
        <div className="px-4 py-3.5 border-b border-border flex items-start justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <h2 className="text-[13.5px] font-semibold text-foreground flex items-center gap-2">
              <Archive className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
              <span>Full Local Backup</span>
            </h2>
            <p className="text-[12px] text-muted-foreground">
              Consistent <code className="font-mono text-foreground/80">VACUUM INTO</code> snapshot of all 5 SQLite databases, artifact blobs, library files, and non-secret settings.
            </p>
          </div>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => void loadData()}
            aria-label="Refresh backup list"
            className="shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        </div>

        <form onSubmit={(e) => void handleCreateBackup(e)} className="divide-y divide-border">
          <div className="p-4 flex flex-col sm:flex-row sm:items-end gap-3">
            <label className="space-y-1 flex-1 min-w-0 block">
              <span className={LABEL_CLS}>Encryption Passphrase (Optional · AES-256-GCM)</span>
              <Input
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="Leave blank for unencrypted .zip"
                autoComplete="new-password"
                data-testid="backup-passphrase-input"
                className="h-8.5 text-[12.5px]"
              />
            </label>
            <Button
              type="submit"
              size="sm"
              disabled={creating}
              data-testid="create-backup-btn"
              className="shrink-0 h-8.5"
            >
              {passphrase.trim() ? (
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Archive className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{creating ? 'Creating Snapshot…' : 'Create Backup'}</span>
            </Button>
          </div>

          <div className="px-4 py-3 bg-desk/30 flex items-center justify-between gap-4">
            <div className="space-y-0.5 min-w-0">
              <div className="text-[12.5px] font-medium text-foreground flex items-center gap-1.5">
                <SecretMaskBarIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
                <span>
                  Include API keys (<code className="font-mono text-[11.5px]">provider_keys.json</code>)
                </span>
              </div>
              <p className="text-[11.5px] text-muted-foreground">
                Excluded by default for safety. Requires an encryption passphrase above.
              </p>
            </div>
            <Switch
              checked={includeKeys}
              onCheckedChange={setIncludeKeys}
              data-testid="backup-include-keys-checkbox"
              aria-label="Include API keys (provider_keys.json)"
              className="shrink-0"
            />
          </div>

          {includeKeys && !passphrase.trim() && (
            <div className="px-4 py-2.5 bg-warn-tint/60 text-[12px] text-signal-warn flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Enter an encryption passphrase before creating a backup containing API keys.</span>
            </div>
          )}
        </form>
      </section>

      {/* 2. Backup History & Verify/Restore */}
      <section className={CARD_CLS}>
        <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-2">
          <h2 className="text-[13.5px] font-semibold text-foreground">Backup History</h2>
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
            {runs.length} snapshot{runs.length === 1 ? '' : 's'}
          </span>
        </div>

        {runs.length === 0 ? (
          <div className="px-4 py-8 text-center space-y-1">
            <div className="text-[13px] font-medium text-foreground">No backups yet</div>
            <p className="text-[12px] text-muted-foreground">
              Create your first snapshot above or enable scheduled local backups below.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[12px]">
              <thead>
                <tr className="border-b border-border bg-desk/35 text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
                  <th className="py-2 pl-4 pr-3 font-medium">Created</th>
                  <th className="py-2 px-3 font-medium">Kind</th>
                  <th className="py-2 px-3 font-medium">Status</th>
                  <th className="py-2 px-3 font-medium">Size</th>
                  <th className="py-2 px-3 font-medium">SHA-256</th>
                  <th className="py-2 px-3 font-medium">Flags</th>
                  <th className="py-2 pl-3 pr-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {runs.map((run) => (
                  <tr key={run.id} className="hover:bg-desk/35 transition-colors">
                    <td className="py-2.5 pl-4 pr-3 font-mono text-[11.5px] tabular-nums whitespace-nowrap text-muted-foreground">
                      {formatShortTime(run.createdAt)}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-foreground">{run.kind}</td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full border text-[10px] font-mono ${statusBadgeCls(run.status)}`}
                      >
                        {run.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11.5px] tabular-nums text-muted-foreground whitespace-nowrap">
                      {formatBytes(run.sizeBytes)}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] tabular-nums text-muted-foreground">
                      {run.sha256 ? `${run.sha256.slice(0, 12)}…` : '—'}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-1.5 font-mono text-[10.5px] text-muted-foreground">
                        {run.encrypted && <span>AES-256</span>}
                        {run.includesKeys && <span className="text-signal-warn">keys</span>}
                        {!run.encrypted && !run.includesKeys && <span>—</span>}
                      </div>
                    </td>
                    <td className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => openRunAction(run, 'verify')}
                        >
                          <SealCheckIcon className="w-3 h-3" aria-hidden="true" />
                          <span>Verify</span>
                        </Button>
                        <Button
                          variant="outline"
                          size="xs"
                          onClick={() => openRunAction(run, 'restore')}
                        >
                          <RotateCcw className="w-3 h-3" aria-hidden="true" />
                          <span>Restore</span>
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {activeRun && actionMode && (
          <form
            onSubmit={(e) => void handleVerifyOrRestore(e)}
            className="border-t border-border bg-desk/35 p-4 space-y-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-[13px] font-semibold text-foreground">
                  {actionMode === 'verify' ? 'Verify Backup Integrity' : 'Restore Full Backup'}
                </div>
                <div className="font-mono text-[11px] text-muted-foreground break-all mt-0.5">
                  {activeRun.archivePath}
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => {
                  setActiveRun(null);
                  setActionMode(null);
                }}
              >
                Close
              </Button>
            </div>

            {activeRun.encrypted && (
              <label className="space-y-1 block">
                <span className={LABEL_CLS}>Archive Passphrase</span>
                <Input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  required
                  value={actionPassphrase}
                  onChange={(e) => setActionPassphrase(e.target.value)}
                  placeholder="Enter passphrase used during backup"
                  className="h-8.5 text-[12.5px]"
                />
              </label>
            )}

            {actionMode === 'restore' && (
              <div className="space-y-2.5">
                <p className="text-[12px] text-muted-foreground">
                  Verifies SHA-256 checksums first and creates an automatic pre-restore safety snapshot before replacing active databases.
                </p>
                {activeRun.includesKeys && (
                  <div className="flex items-center justify-between gap-3 py-1">
                    <span className="text-[12px] text-foreground">
                      Also restore <code className="font-mono">provider_keys.json</code> (API keys)
                    </span>
                    <Switch
                      checked={restoreKeys}
                      onCheckedChange={setRestoreKeys}
                      aria-label="Also restore provider_keys.json"
                    />
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center gap-2">
              <Button
                type="submit"
                size="xs"
                variant={actionMode === 'restore' && armedRestoreRunId === activeRun.id ? 'destructive' : 'default'}
                disabled={actionBusy}
              >
                {actionBusy
                  ? actionMode === 'verify'
                    ? 'Verifying…'
                    : 'Restoring…'
                  : actionMode === 'verify'
                    ? 'Run Integrity Check'
                    : armedRestoreRunId === activeRun.id
                      ? 'Confirm Overwrite & Restore?'
                      : 'Verify & Restore Now'}
              </Button>
            </div>

            {verifyResult && (
              <div
                className={`rounded-lg border px-3 py-2 text-[11.5px] font-mono tabular-nums ${
                  verifyResult.valid
                    ? 'border-done-border bg-done-tint/70 text-signal-done'
                    : 'border-error-border bg-error-tint/70 text-signal-error'
                }`}
              >
                {verifyResult.valid
                  ? `VALID · ${Object.keys(verifyResult.manifest?.files ?? {}).length} files verified · sha256=${verifyResult.archiveSha256.slice(0, 16)}`
                  : `INVALID · ${verifyResult.errors.join(' ')}`}
              </div>
            )}

            {restoreReceipt && (
              <div className="rounded-lg border border-done-border bg-done-tint/70 px-3 py-2 text-[11.5px] font-mono tabular-nums text-signal-done">
                RESTORED · {restoreReceipt.restoredDatabases.join(', ')} ({restoreReceipt.restoredFiles} files)
              </div>
            )}
          </form>
        )}
      </section>

      {/* 3. Scheduled Local Backups */}
      <section className={CARD_CLS}>
        <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-[13.5px] font-semibold text-foreground flex items-center gap-2">
              <Clock className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
              <span>Scheduled Local Backups</span>
            </h2>
            <p className="text-[12px] text-muted-foreground">
              Runs offline in the background and prunes old snapshots automatically.
            </p>
          </div>
          <Switch
            checked={schedEnabled}
            onCheckedChange={setSchedEnabled}
            data-testid="backup-schedule-toggle"
            aria-label="Enable automatic local backups"
            className="shrink-0"
          />
        </div>

        <form onSubmit={(e) => void handleSaveSchedule(e)} className="p-4 space-y-3.5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <label className="space-y-1 block">
              <span className={LABEL_CLS}>Interval</span>
              <OptionSelect
                ariaLabel="Backup schedule interval"
                value={String(schedInterval)}
                onChange={(val) => setSchedInterval(Number(val))}
                size="sm"
                fullWidth
                searchable={false}
                options={[
                  { value: '6', label: 'Every 6 hours' },
                  { value: '12', label: 'Every 12 hours' },
                  { value: '24', label: 'Every 24 hours' },
                  { value: '48', label: 'Every 48 hours' },
                  { value: '168', label: 'Weekly (168 hours)' },
                ]}
              />
            </label>
            <label className="space-y-1 block">
              <span className={LABEL_CLS}>Retention Count</span>
              <Input
                type="number"
                min={1}
                max={100}
                value={schedRetention}
                onChange={(e) => setSchedRetention(Number(e.target.value))}
                className="h-8 font-mono tabular-nums text-[12.5px]"
              />
            </label>
            <label className="space-y-1 block">
              <span className={LABEL_CLS}>Target Directory</span>
              <Input
                type="text"
                value={schedDir}
                onChange={(e) => setSchedDir(e.target.value)}
                placeholder={schedule?.targetDir ?? '.council-workspaces/.backups'}
                className="h-8 font-mono text-[12px]"
              />
            </label>
          </div>

          <div className="flex justify-end">
            <Button type="submit" variant="outline" size="xs" disabled={savingSched}>
              {savingSched ? 'Saving…' : 'Save Schedule'}
            </Button>
          </div>
        </form>
      </section>

      {/* 4. Portable Project Bundle & Overleaf ZIP */}
      <section className={CARD_CLS}>
        <div className="px-4 py-3 border-b border-border">
          <h2 className="text-[13.5px] font-semibold text-foreground flex items-center gap-2">
            <FileArchive className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
            <span>Portable Bundles &amp; Overleaf Export</span>
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-border">
          <div className="p-4 space-y-3">
            <div className={LABEL_CLS}>Export Project</div>
            <OptionSelect
              ariaLabel="Project to export"
              value={exportCouncilId}
              onChange={setExportCouncilId}
              size="sm"
              fullWidth
              options={
                summaries.length === 0 && session
                  ? [{ value: session.id, label: session.title || session.id }]
                  : summaries.length > 0
                    ? summaries.map((s) => ({ value: s.id, label: s.title || s.id }))
                    : [{ value: '', label: 'No projects available', disabled: true }]
              }
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="xs"
                disabled={!exportCouncilId || exportingBundle}
                onClick={() => void handleExportProjectBundle()}
                data-testid="export-project-bundle-btn"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{exportingBundle ? 'Exporting…' : 'Project Bundle (.zip)'}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={!exportCouncilId || exportingOverleaf}
                onClick={() => void handleExportOverleafZip()}
                data-testid="export-overleaf-zip-btn"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{exportingOverleaf ? 'Exporting…' : 'Overleaf LaTeX (.zip)'}</span>
              </Button>
            </div>
          </div>

          <form onSubmit={(e) => void handleImportBundle(e)} className="p-4 space-y-2.5">
            <div className={LABEL_CLS}>Import Bundle (.council-project.zip)</div>
            <input
              type="file"
              accept=".zip,application/zip"
              onChange={(e) => setImportFile(e.target.files?.[0] ?? null)}
              data-testid="import-bundle-file-input"
              className="block w-full text-[12px] text-muted-foreground file:mr-2.5 file:py-1 file:px-2.5 file:rounded-md file:border file:border-border file:bg-desk file:text-foreground file:text-[11.5px] file:cursor-pointer"
            />
            <div className="grid grid-cols-2 gap-2">
              <Input
                type="text"
                value={importTitle}
                onChange={(e) => setImportTitle(e.target.value)}
                placeholder="Optional new title"
                className="h-8 text-[12px]"
              />
              <OptionSelect<'new_id' | 'skip'>
                ariaLabel="Import conflict policy"
                value={conflictPolicy}
                onChange={setConflictPolicy}
                size="sm"
                fullWidth
                searchable={false}
                options={[
                  { value: 'new_id', label: 'Always new ID', description: 'Create a fresh project ID on collision' },
                  { value: 'skip', label: 'Skip if exists', description: 'Leave existing projects untouched' },
                ]}
              />
            </div>
            <Button type="submit" variant="outline" size="xs" disabled={!importFile || importingBundle}>
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{importingBundle ? 'Importing…' : 'Import Bundle'}</span>
            </Button>
            {importReceipt && (
              <div className="font-mono text-[11px] tabular-nums text-signal-done">
                {importReceipt.skipped
                  ? `Skipped (${importReceipt.councilId})`
                  : `Imported ${importReceipt.councilId}: ${importReceipt.importedCounts.messages} msgs · ${importReceipt.importedCounts.comments} comments · ${importReceipt.importedCounts.revisions} revs`}
              </div>
            )}
          </form>
        </div>
      </section>

      {/* 5. Obsidian Vault Sync (Local-Only) */}
      <section className={CARD_CLS}>
        <div className="px-4 py-3 border-b border-border">
          <h2 className="text-[13.5px] font-semibold text-foreground flex items-center gap-2">
            <FolderSync className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
            <span>Obsidian Vault Sync</span>
          </h2>
        </div>

        <form onSubmit={(e) => void handleObsidianSync(e)} className="p-4 grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
          <label className="space-y-1 block md:col-span-2">
            <span className={LABEL_CLS}>Local Vault Directory</span>
            <Input
              type="text"
              value={obsidianDir}
              onChange={(e) => setObsidianDir(e.target.value)}
              placeholder="C:\Users\you\Documents\ResearchVault"
              className="h-8 font-mono text-[12px]"
            />
          </label>
          <div className="flex items-center gap-2">
            <OptionSelect<'export' | 'bidirectional' | 'import'>
              ariaLabel="Obsidian sync direction"
              value={obsidianDirection}
              onChange={setObsidianDirection}
              size="sm"
              fullWidth
              searchable={false}
              className="flex-1 min-w-0"
              options={[
                { value: 'export', label: 'Export', description: 'Push Council notes to Obsidian vault' },
                { value: 'bidirectional', label: 'Bidirectional', description: 'Two-way sync between Council & Obsidian' },
                { value: 'import', label: 'Import', description: 'Pull Markdown notes from Obsidian vault' },
              ]}
            />
            <Button type="submit" size="xs" disabled={syncingObsidian} className="h-8 shrink-0">
              {syncingObsidian ? 'Syncing…' : 'Sync'}
            </Button>
          </div>
        </form>

        {syncTargets.length > 0 && (
          <div className="border-t border-border divide-y divide-border/70">
            {syncTargets.map((t) => (
              <div
                key={t.id}
                className="px-4 py-2.5 flex items-center justify-between gap-3 text-[12px] bg-desk/25"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono uppercase text-[10.5px] text-accent">{t.provider}</span>
                    <span className="font-mono text-[11.5px] text-foreground truncate">{t.targetPath}</span>
                  </div>
                  {t.lastError && (
                    <div className="text-[11px] text-signal-error mt-0.5 truncate">{t.lastError}</div>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {t.lastStatus && (
                    <span className={`px-2 py-0.5 rounded-full border font-mono text-[10px] ${statusBadgeCls(t.lastStatus)}`}>
                      {t.lastStatus}
                    </span>
                  )}
                  <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
                    {formatShortTime(t.lastSyncedAt)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
});
