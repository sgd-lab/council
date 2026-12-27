import { memo, type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  FolderOpen,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { SealCheckIcon } from '../icons';
import { councilClient } from '../../council/client';
import type { ResearchSkill } from '../../council/researchSkills';
import type {
  LoadedFolderPluginSummary,
  McpServerStatusResponse,
  PluginAllowedToolName,
  PluginsSnapshotResponse,
} from '../../council/types';

export interface PluginsAndMcpPanelProps {
  onUseSkill?: (skill: ResearchSkill) => void;
}

type ClientConfigTab = 'claudeDesktop' | 'cursor' | 'antigravity';

const CARD_CLS = 'rounded-2xl border border-hairline bg-paper shadow-[var(--shadow-paper)]';
const INPUT_CLS =
  'w-full h-9 px-3 rounded-lg bg-desk border border-hairline text-[13px] text-ink focus:outline-none focus:border-accent';
const LABEL_CLS = 'text-[11px] font-mono uppercase tracking-[0.06em] text-ink-muted';

const CONFIG_TABS: Array<{ id: ClientConfigTab; label: string }> = [
  { id: 'claudeDesktop', label: 'Claude Desktop' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'antigravity', label: 'Antigravity' },
];

function formatBytesMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
}

function toSkillAdapter(plugin: LoadedFolderPluginSummary): ResearchSkill {
  return {
    id: plugin.id,
    slug: plugin.slug,
    title: plugin.title,
    description: plugin.description,
    category: plugin.category,
    promptTemplate: plugin.promptTemplate,
    builtIn: false,
    recommendedMode: plugin.recommendedMode === 'fast' ? 'fast' : 'deep',
    badge: plugin.badge ?? 'Plugin',
  };
}

export const PluginsAndMcpPanel = memo(function PluginsAndMcpPanel({
  onUseSkill,
}: PluginsAndMcpPanelProps) {
  const [pluginsData, setPluginsData] = useState<PluginsSnapshotResponse | null>(null);
  const [mcpStatus, setMcpStatus] = useState<McpServerStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloading, setReloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [configTab, setConfigTab] = useState<ClientConfigTab>('claudeDesktop');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [formTitle, setFormTitle] = useState('');
  const [formSlug, setFormSlug] = useState('');
  const [formVersion, setFormVersion] = useState('1.0.0');
  const [formDescription, setFormDescription] = useState('');
  const [formPrompt, setFormPrompt] = useState('');
  const [formTools, setFormTools] = useState<PluginAllowedToolName[]>(['search_library', 'verify_claim']);
  const [formError, setFormError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const noticeTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const showNotice = useCallback((msg: string) => {
    setFeedback(msg);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null;
      setFeedback((curr) => (curr === msg ? null : curr));
    }, 3500);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [pluginsRes, mcpRes] = await Promise.all([
        councilClient.getPlugins(),
        councilClient.getMcpStatus(),
      ]);
      setPluginsData(pluginsRes);
      setMcpStatus(mcpRes);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load plugin registry or MCP server status.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleReload = useCallback(async () => {
    setReloading(true);
    setError(null);
    try {
      const [pluginsRes, mcpRes] = await Promise.all([
        councilClient.reloadPlugins(),
        councilClient.getMcpStatus(),
      ]);
      setPluginsData(pluginsRes);
      setMcpStatus(mcpRes);
      showNotice(
        `Reloaded ${pluginsRes.plugins.length} plugin(s)` +
          (pluginsRes.errors.length > 0 ? ` · ${pluginsRes.errors.length} validation error(s)` : ''),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reload plugins from disk.');
    } finally {
      setReloading(false);
    }
  }, [showNotice]);

  const handleToggleGlobal = useCallback(async () => {
    if (!pluginsData) return;
    setBusyId('__global__');
    setError(null);
    try {
      const next = await councilClient.setPluginsGlobalEnabled(!pluginsData.globalEnabled);
      setPluginsData(next);
      showNotice(next.globalEnabled ? 'Folder plugins enabled globally.' : 'Folder plugins paused globally.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update global plugin state.');
    } finally {
      setBusyId(null);
    }
  }, [pluginsData, showNotice]);

  const handleTogglePlugin = useCallback(
    async (plugin: LoadedFolderPluginSummary) => {
      setBusyId(plugin.id);
      setError(null);
      try {
        const next = await councilClient.togglePlugin(plugin.id, !plugin.enabled);
        setPluginsData(next);
        showNotice(`${plugin.title} ${!plugin.enabled ? 'enabled' : 'disabled'}.`);
      } catch (err) {
        setError(err instanceof Error ? err.message : `Failed to toggle ${plugin.title}.`);
      } finally {
        setBusyId(null);
      }
    },
    [showNotice],
  );

  const handleDeletePlugin = useCallback(
    async (plugin: LoadedFolderPluginSummary) => {
      setBusyId(plugin.id);
      setError(null);
      try {
        const res = await councilClient.deletePlugin(plugin.id);
        setPluginsData(res.snapshot);
        setConfirmDeleteId(null);
        showNotice(`Deleted plugin "${plugin.slug}".`);
      } catch (err) {
        setError(err instanceof Error ? err.message : `Failed to delete ${plugin.title}.`);
      } finally {
        setBusyId(null);
      }
    },
    [showNotice],
  );

  const handleCopy = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 2000);
    } catch {
      setError('Clipboard write blocked by browser permissions.');
    }
  }, []);

  const toggleFormTool = useCallback((tool: PluginAllowedToolName) => {
    setFormTools((prev) =>
      prev.includes(tool) ? prev.filter((item) => item !== tool) : [...prev, tool],
    );
  }, []);

  const handleCreatePlugin = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const slug = (formSlug.trim() || formTitle.trim())
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!slug) {
      setFormError('Enter a valid lowercase slug (letters, numbers, hyphens).');
      return;
    }
    setCreating(true);
    try {
      const res = await councilClient.createPlugin({
        slug,
        version: formVersion.trim() || '1.0.0',
        title: formTitle.trim(),
        description: formDescription.trim(),
        promptTemplate: formPrompt.trim(),
        allowedTools: formTools,
        savePromptAsFile: true,
        recommendedMode: 'deep',
        category: 'custom',
      });
      setPluginsData(res.snapshot);
      setShowCreateForm(false);
      setFormTitle('');
      setFormSlug('');
      setFormVersion('1.0.0');
      setFormDescription('');
      setFormPrompt('');
      setFormTools(['search_library', 'verify_claim']);
      showNotice(`Created folder plugin "/${res.plugin.slug}" (v${res.plugin.version}).`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to create plugin.');
    } finally {
      setCreating(false);
    }
  };

  if (loading && !pluginsData && !mcpStatus) {
    return (
      <div className="space-y-4" data-testid="plugins-mcp-loading" aria-live="polite">
        <div className={`${CARD_CLS} p-6 space-y-3`}>
          <div className="h-5 w-52 rounded bg-recessed" />
          <div className="h-3.5 w-80 max-w-full rounded bg-recessed" />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
            <div className="h-16 rounded-xl bg-desk border border-hairline" />
            <div className="h-16 rounded-xl bg-desk border border-hairline" />
            <div className="h-16 rounded-xl bg-desk border border-hairline" />
          </div>
        </div>
        <div className={`${CARD_CLS} p-6 space-y-3`}>
          <div className="h-5 w-44 rounded bg-recessed" />
          <div className="h-28 rounded-xl bg-desk border border-hairline" />
        </div>
      </div>
    );
  }

  const activeSnippet = mcpStatus?.clientConfigs[configTab] ?? '';
  const allAllowedTools = pluginsData?.allowedTools ?? [
    'search_library',
    'recall',
    'read_artifact',
    'verify_claim',
    'citation_graph',
    'list_annotations',
    'run_forensics',
    'get_matrix',
    'get_report',
  ];

  return (
    <div className="space-y-6 pt-2" data-testid="plugins-mcp-panel">
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-error-border bg-error-tint px-4 py-3 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 text-[12.5px] text-signal-error">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-7.5 px-3 rounded-lg text-[12px] shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {feedback && (
        <div
          aria-live="polite"
          className="rounded-xl border border-done-border bg-done-tint px-4 py-2.5 text-[12.5px] text-signal-done flex items-center gap-2"
        >
          <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{feedback}</span>
        </div>
      )}

      {/* ── Sandboxed Folder Plugins ─────────────────────────────────────────── */}
      <section className={`${CARD_CLS} p-6 space-y-4`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <FolderOpen className="w-4 h-4 text-accent" aria-hidden="true" />
              <h2 className="text-[15px] font-semibold text-ink">Sandboxed Folder Plugins</h2>
              <span className="px-2 py-0.5 rounded-full bg-desk border border-hairline text-[10.5px] font-mono text-ink-muted">
                Declarative Only
              </span>
            </div>
            <p className="text-[12.5px] text-ink-muted">
              Loads Zod-validated <code className="font-mono">skill.json</code> +{' '}
              <code className="font-mono">prompt.md</code> bundles confined to{' '}
              <code className="font-mono text-ink-secondary">
                {pluginsData?.pluginsDir ?? '.council-workspaces/plugins'}
              </code>
              . Zero arbitrary code or shell execution.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              role="switch"
              aria-checked={pluginsData?.globalEnabled ?? true}
              aria-label="Toggle folder plugins globally"
              disabled={busyId === '__global__' || !pluginsData}
              onClick={() => void handleToggleGlobal()}
              data-testid="plugins-global-toggle"
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8.5 px-3 rounded-lg inline-flex items-center gap-2 text-[12px] disabled:opacity-50"
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  pluginsData?.globalEnabled ? 'bg-signal-done' : 'bg-ink-muted'
                }`}
              />
              <span>{pluginsData?.globalEnabled ? 'Enabled' : 'Paused'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleReload()}
              disabled={reloading}
              data-testid="plugins-reload-btn"
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8.5 px-3 rounded-lg inline-flex items-center gap-1.5 text-[12px] disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${reloading ? 'council-spinner-step' : ''}`}
                aria-hidden="true"
              />
              <span>Reload Plugins</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setShowCreateForm((prev) => !prev);
                setFormError(null);
              }}
              data-testid="plugins-new-btn"
              className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8.5 px-3 rounded-lg inline-flex items-center gap-1.5 text-[12px] font-medium"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>New Plugin</span>
            </button>
          </div>
        </div>

        {showCreateForm && (
          <form
            onSubmit={(e) => void handleCreatePlugin(e)}
            className="rounded-xl border border-accent/40 bg-desk/50 p-4 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[13.5px] font-semibold text-ink">
                Create Declarative Folder Plugin
              </h3>
              <button
                type="button"
                aria-label="Close plugin form"
                onClick={() => setShowCreateForm(false)}
                className="text-ink-muted hover:text-ink"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            {formError && (
              <div
                role="alert"
                className="rounded-lg border border-error-border bg-error-tint px-3 py-2 text-[12px] text-signal-error"
              >
                {formError}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="space-y-1 sm:col-span-1">
                <span className={LABEL_CLS}>Title</span>
                <input
                  type="text"
                  required
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder="Clinical Bias Audit"
                  className={INPUT_CLS}
                />
              </label>
              <label className="space-y-1 sm:col-span-1">
                <span className={LABEL_CLS}>Folder Slug</span>
                <input
                  type="text"
                  value={formSlug}
                  onChange={(e) => setFormSlug(e.target.value)}
                  placeholder="clinical-bias-audit"
                  className={`${INPUT_CLS} font-mono text-[12.5px]`}
                />
              </label>
              <label className="space-y-1 sm:col-span-1">
                <span className={LABEL_CLS}>Version</span>
                <input
                  type="text"
                  value={formVersion}
                  onChange={(e) => setFormVersion(e.target.value)}
                  placeholder="1.0.0"
                  className={`${INPUT_CLS} font-mono tabular-nums text-[12.5px]`}
                />
              </label>
            </div>
            <label className="block space-y-1">
              <span className={LABEL_CLS}>Description</span>
              <input
                type="text"
                required
                value={formDescription}
                onChange={(e) => setFormDescription(e.target.value)}
                placeholder="Structured risk-of-bias check across included studies."
                className={INPUT_CLS}
              />
            </label>
            <label className="block space-y-1">
              <span className={LABEL_CLS}>Prompt Template (saved to prompt.md)</span>
              <textarea
                required
                rows={3}
                value={formPrompt}
                onChange={(e) => setFormPrompt(e.target.value)}
                placeholder="Instructions for the research council..."
                className="w-full p-3 rounded-lg bg-desk border border-hairline text-[13px] text-ink focus:outline-none focus:border-accent"
              />
            </label>
            <div className="space-y-1.5">
              <span className={LABEL_CLS}>Allowlisted Council Tools</span>
              <div className="flex flex-wrap gap-2">
                {allAllowedTools.map((tool) => {
                  const selected = formTools.includes(tool);
                  return (
                    <button
                      key={tool}
                      type="button"
                      onClick={() => toggleFormTool(tool)}
                      aria-pressed={selected}
                      className={`px-2.5 py-1 rounded-lg border font-mono text-[11px] transition-colors ${
                        selected
                          ? 'bg-accent-tint text-accent border-accent'
                          : 'bg-paper text-ink-muted border-hairline hover:border-hairline-strong'
                      }`}
                    >
                      {tool}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8.5 px-3 rounded-lg text-[12px]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8.5 px-4 rounded-lg text-[12px] font-medium disabled:opacity-50"
              >
                {creating ? 'Saving…' : 'Create Folder Plugin'}
              </button>
            </div>
          </form>
        )}

        {pluginsData && pluginsData.errors.length > 0 && (
          <div className="rounded-xl border border-warn-border bg-warn-tint p-4 space-y-2">
            <div className="flex items-center gap-2 text-[12.5px] font-semibold text-signal-warn">
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="font-mono tabular-nums">
                {pluginsData.errors.length} Manifest Validation Error(s)
              </span>
            </div>
            <div className="space-y-1.5">
              {pluginsData.errors.map((err) => (
                <div
                  key={`${err.folderName}-${err.code}`}
                  className="rounded-lg bg-paper border border-hairline px-3 py-2 text-[12px]"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-ink font-medium">{err.folderName}</span>
                    <span className="px-1.5 py-0.5 rounded bg-error-tint text-signal-error border border-error-border font-mono text-[10px]">
                      {err.code}
                    </span>
                  </div>
                  <p className="text-ink-secondary mt-1">{err.message}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {pluginsData && pluginsData.plugins.length === 0 ? (
          <div className="rounded-xl border border-hairline bg-desk/50 px-5 py-7 text-center space-y-2">
            <FolderOpen className="w-5 h-5 text-ink-muted mx-auto" aria-hidden="true" />
            <div className="text-[13.5px] font-medium text-ink">No folder plugins loaded</div>
            <p className="text-[12.5px] text-ink-muted max-w-md mx-auto">
              Create a declarative plugin here or place a{' '}
              <code className="font-mono">skill.json</code> bundle under{' '}
              <code className="font-mono">plugins/&lt;slug&gt;/</code> and reload.
            </p>
            <button
              type="button"
              onClick={() => setShowCreateForm(true)}
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8 px-3.5 rounded-lg text-[12px] inline-flex items-center gap-1.5 mt-1"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Create first plugin</span>
            </button>
          </div>
        ) : (
          <div className="divide-y divide-hairline border border-hairline rounded-xl overflow-hidden bg-desk/30">
            {pluginsData?.plugins.map((plugin) => (
              <div key={plugin.id} className="p-4 space-y-3 bg-paper">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13.5px] font-semibold text-ink">{plugin.title}</span>
                      <span className="font-mono text-[11px] text-accent">/{plugin.slug}</span>
                      <span className="font-mono tabular-nums text-[10.5px] px-1.5 py-0.5 rounded bg-desk border border-hairline text-ink-muted">
                        v{plugin.version}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full font-mono text-[10.5px] border ${
                          plugin.effectiveEnabled
                            ? 'bg-done-tint text-signal-done border-done-border'
                            : 'bg-recessed text-ink-muted border-hairline'
                        }`}
                      >
                        {plugin.effectiveEnabled ? 'Valid · Active' : 'Disabled'}
                      </span>
                    </div>
                    <p className="text-[12.5px] text-ink-secondary">{plugin.description}</p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {onUseSkill && plugin.effectiveEnabled && (
                      <button
                        type="button"
                        onClick={() => onUseSkill(toSkillAdapter(plugin))}
                        className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-7.5 px-2.5 rounded-lg inline-flex items-center gap-1 text-[11.5px]"
                      >
                        <Play className="w-3 h-3" aria-hidden="true" />
                        <span>Use</span>
                      </button>
                    )}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={plugin.enabled}
                      aria-label={`Enable ${plugin.title}`}
                      disabled={busyId === plugin.id}
                      onClick={() => void handleTogglePlugin(plugin)}
                      className={`relative w-10 h-5.5 rounded-full transition-colors shrink-0 ${
                        plugin.enabled ? 'bg-accent' : 'bg-recessed border border-hairline'
                      }`}
                    >
                      <span
                        className={`block w-4 h-4 rounded-full bg-paper shadow transition-transform ${
                          plugin.enabled ? 'translate-x-5' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                    {confirmDeleteId === plugin.id ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          disabled={busyId === plugin.id}
                          onClick={() => void handleDeletePlugin(plugin)}
                          className="h-7.5 px-2 rounded-lg text-[11px] font-medium bg-error-tint text-signal-error border border-error-border"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="h-7.5 px-2 rounded-lg text-[11px] surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        aria-label={`Delete ${plugin.title}`}
                        onClick={() => setConfirmDeleteId(plugin.id)}
                        className="h-7.5 w-7.5 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-signal-error hover:bg-error-tint transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10.5px] font-mono uppercase tracking-[0.05em] text-ink-muted mr-1">
                    Tools:
                  </span>
                  {plugin.allowedTools.length > 0 ? (
                    plugin.allowedTools.map((tool) => (
                      <span
                        key={tool}
                        className="px-2 py-0.5 rounded-md bg-desk border border-hairline font-mono text-[10.5px] text-ink-secondary"
                      >
                        {tool}
                      </span>
                    ))
                  ) : (
                    <span className="font-mono text-[10.5px] text-ink-muted">prompt-only</span>
                  )}
                  <span className="text-[10.5px] font-mono text-ink-muted ml-2">
                    ({plugin.promptSource === 'file' ? plugin.promptFile : 'inline prompt'})
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* ── MCP Server Status & Copyable Client Configs ──────────────────────── */}
      <section className="rounded-xl border border-border bg-surface overflow-hidden">
        <div className="px-4 py-3.5 border-b border-border flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <div className="flex items-center gap-2">
              <Terminal className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
              <h2 className="text-[14px] font-semibold text-foreground">MCP Server &amp; Client Setup</h2>
            </div>
            <p className="text-[12px] text-muted-foreground">
              Connect Claude Desktop, Cursor, or Antigravity over <code className="font-mono text-foreground/85">stdio</code>{' '}
              (<code className="font-mono text-foreground/85">{mcpStatus?.stdioCommand ?? 'npm run mcp'}</code>) or HTTP{' '}
              <code className="font-mono text-foreground/85">/api/mcp</code>.
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 text-[11.5px] font-mono shrink-0 ${
              mcpStatus?.airGapActive ? 'text-signal-warn' : 'text-signal-done'
            }`}
          >
            <SealCheckIcon className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{mcpStatus?.airGapActive ? 'Air-Gap Offline' : 'Local-First Ready'}</span>
          </span>
        </div>

        {mcpStatus && (
          <>
            {/* Unified hairline telemetry strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border border-b border-border">
              <div className="px-4 py-3">
                <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
                  HTTP /api/mcp
                </div>
                <div className="text-[12.5px] font-mono font-medium text-foreground mt-0.5">
                  {mcpStatus.httpEnabled ? 'Enabled' : 'Disabled'}
                </div>
                <div className="text-[11px] font-mono text-muted-foreground mt-0.5 flex items-center gap-1">
                  <Lock className="w-3 h-3" aria-hidden="true" />
                  <span>{mcpStatus.tokenConfigured ? 'Bearer set' : 'No token'}</span>
                </div>
              </div>
              <div className="px-4 py-3">
                <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
                  Research Gate
                </div>
                <div className="text-[12.5px] font-mono font-medium text-foreground mt-0.5">
                  {mcpStatus.allowResearch ? 'Write Allowed' : 'Read-Only'}
                </div>
                <div className="text-[11px] font-mono tabular-nums text-muted-foreground mt-0.5">
                  Cap ${mcpStatus.maxBudgetUsd.toFixed(2)}
                </div>
              </div>
              <div className="px-4 py-3">
                <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
                  Rate Limits
                </div>
                <div className="text-[12.5px] font-mono tabular-nums font-medium text-foreground mt-0.5">
                  {mcpStatus.maxRpm} RPM · {mcpStatus.maxConcurrency}×
                </div>
                <div className="text-[11px] font-mono tabular-nums text-muted-foreground mt-0.5">
                  Frame {formatBytesMb(mcpStatus.maxFrameBytes)}
                </div>
              </div>
              <div className="px-4 py-3">
                <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
                  Catalog
                </div>
                <div className="text-[12.5px] font-mono tabular-nums font-medium text-foreground mt-0.5">
                  {mcpStatus.tools.length} tools
                </div>
                <div className="text-[11px] font-mono tabular-nums text-muted-foreground mt-0.5">
                  {mcpStatus.resources.length} resources
                </div>
              </div>
            </div>

            {/* Client Config Snippet */}
            <div className="p-4 border-b border-border space-y-2.5 bg-desk/25">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-lg border border-border bg-recessed/70 p-0.5">
                  {CONFIG_TABS.map((tab) => {
                    const active = configTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setConfigTab(tab.id)}
                        className={`px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors ${
                          active
                            ? 'bg-surface text-foreground shadow-xs'
                            : 'text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopy(configTab, activeSnippet)}
                  data-testid="mcp-copy-config-btn"
                  className="border border-border-strong bg-surface text-foreground hover:bg-recessed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-7.5 px-2.5 rounded-lg inline-flex items-center gap-1.5 text-[11.5px] font-medium"
                >
                  {copiedKey === configTab ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Copy Config</span>
                    </>
                  )}
                </button>
              </div>
              <pre className="rounded-lg border border-border bg-desk p-3.5 font-mono text-[11.5px] leading-relaxed text-foreground/90 overflow-x-auto">
                {activeSnippet}
              </pre>
            </div>

            {/* Clean Hairline-Divided Registered MCP Tools List (replaces boxy 2-col clipped card grid) */}
            <div>
              <div className="px-4 py-2.5 border-b border-border bg-desk/35 flex items-center justify-between">
                <span className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
                  Registered MCP Tools
                </span>
                <span className="text-[10.5px] font-mono tabular-nums text-muted-foreground">
                  {mcpStatus.tools.length} registered
                </span>
              </div>
              <div className="divide-y divide-border/70">
                {mcpStatus.tools.map((tool) => (
                  <div
                    key={tool.name}
                    className="px-4 py-3 hover:bg-desk/35 transition-colors flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-4"
                  >
                    <div className="sm:w-56 shrink-0 flex items-center justify-between sm:justify-start gap-2">
                      <span className="font-mono text-[12px] font-medium text-foreground">
                        {tool.name}
                      </span>
                    </div>
                    <p className="text-[12px] text-muted-foreground leading-relaxed flex-1 min-w-0">
                      {tool.description}
                    </p>
                    <span
                      className={`inline-flex items-center gap-1.5 font-mono text-[10.5px] shrink-0 whitespace-nowrap ${
                        tool.isWrite ? 'text-signal-warn' : 'text-muted-foreground'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`size-1.5 rounded-full ${
                          tool.isWrite ? 'bg-signal-warn' : 'bg-border-strong'
                        }`}
                      />
                      {tool.isWrite ? 'gated write' : 'read'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
});
