import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import {
  BookOpen, Check, Cpu, DollarSign, Keyboard, Link2, Loader2, Moon, Pencil,
  Play, Plug, Plus, Search, ShieldCheck, SlidersHorizontal, Sparkles, Sun, Trash2, X, type LucideIcon,
} from 'lucide-react';
import type {
  AirGapStatus, CouncilSession, CouncilSummary, LlmProviderStatus, ModelCatalogEntry, ModelCatalogMeta,
  ProviderKeySummary, ProviderRoutingPolicy, ResearchProviderStatus, SessionUsageSummary, WipeProjectReport,
} from '../council/types';
import type { CouncilUsage, ProvidersSnapshotResponse } from '../council/client';
import { filterResearchSkills, type ResearchSkill, type ResearchSkillCategory } from '../council/researchSkills';
import { COUNCIL_THEMES, type CouncilTheme } from '../design/theme';
import { SETTINGS_SHORTCUTS, formatShortcutKeys } from '../design/keyboard';
import type { SettingsSectionId } from './WorkspaceTabBar';

const ProvidersView = lazy(() => import('./ProvidersView').then((m) => ({ default: m.ProvidersView })));
const ProviderHealthPanel = lazy(() =>
  import('./providers/ProviderHealthPanel').then((m) => ({ default: m.ProviderHealthPanel })),
);
const CostRoutingPanel = lazy(() =>
  import('./providers/CostRoutingPanel').then((m) => ({ default: m.CostRoutingPanel })),
);
const DiagnosticsPanel = lazy(() =>
  import('./settings/DiagnosticsPanel').then((m) => ({ default: m.DiagnosticsPanel })),
);
const PrivacyPanel = lazy(() =>
  import('./settings/PrivacyPanel').then((m) => ({ default: m.PrivacyPanel })),
);
const BackupAndSyncPanel = lazy(() =>
  import('./settings/BackupAndSyncPanel').then((m) => ({ default: m.BackupAndSyncPanel })),
);
const PluginsAndMcpPanel = lazy(() =>
  import('./settings/PluginsAndMcpPanel').then((m) => ({ default: m.PluginsAndMcpPanel })),
);

export interface SettingsWorkspaceViewProps {
  section: SettingsSectionId;
  onChangeSection: (section: SettingsSectionId) => void;
  theme: CouncilTheme;
  onChangeTheme: (theme: CouncilTheme) => void;
  readingMode: boolean;
  onChangeReadingMode: (reading: boolean) => void;
  blockTier4Default: boolean;
  onToggleBlockTier4Default: (enabled: boolean) => Promise<void> | void;
  skills: ResearchSkill[];
  onUseSkill: (skill: ResearchSkill) => void;
  onSaveCustomSkill: (input: {
    id?: string; slug?: string; title: string; description: string;
    category?: ResearchSkillCategory; promptTemplate: string; badge?: string;
  }) => void;
  onDeleteCustomSkill: (id: string) => void;
  usage: CouncilUsage | SessionUsageSummary | null;
  budgetUsd: number | null;
  currentCostUsd: number;
  onSetBudget: (budgetUsd: number | null) => Promise<void> | void;
  session: CouncilSession | null;
  providers: ResearchProviderStatus[];
  llmProviders: LlmProviderStatus[];
  apiKeys: ProviderKeySummary[];
  models: ModelCatalogEntry[];
  catalogMeta: ModelCatalogMeta | null;
  catalogRefreshing: boolean;
  onRefreshCatalog: (force?: boolean) => Promise<void>;
  onSnapshotUpdated: (snapshot: ProvidersSnapshotResponse) => void;
  onModelsUpdated: (models: ModelCatalogEntry[], meta: ModelCatalogMeta) => void;
  onUpdateVisibleModels: (visibleModelIds: string[]) => Promise<void>;
  onUpdatePolicy: (policy: ProviderRoutingPolicy) => Promise<void>;
  libraryDocCount: number;
  onOpenImportModal: () => void;
  onOpenLibrary: () => void;
  summaries?: CouncilSummary[];
  onAirGapChanged?: (status: AirGapStatus) => void;
  onProjectWiped?: (report: WipeProjectReport) => void;
}

interface EditingSkillState {
  id?: string; title: string; slug: string; description: string; promptTemplate: string; badge: string;
}

const CARD_CLS = 'rounded-2xl border border-hairline bg-paper shadow-[var(--shadow-paper)]';
const INPUT_CLS = 'w-full h-9 px-3 rounded-lg bg-desk border border-hairline text-[13px] text-ink focus:outline-none focus:border-accent';
const LABEL_CLS = 'text-[11px] font-mono uppercase tracking-[0.06em] text-ink-muted';

const THEME_ICONS: Record<CouncilTheme, { Icon: LucideIcon; cls: string }> = {
  light: { Icon: Sun, cls: 'text-[#12171D]' },
  sepia: { Icon: BookOpen, cls: 'text-[#1E1915]' },
  dark: { Icon: Moon, cls: 'text-[#EDEAE2]' },
};

const formatNumber = (n?: number | null): string =>
  !Number.isFinite(n ?? NaN) || !n ? '0' : Math.round(n).toLocaleString();

const SectionHeading = ({ title, subtitle }: { title: string; subtitle: ReactNode }) => (
  <div>
    <h1 className="font-editorial text-[24px] font-medium text-ink tracking-[-0.02em]">{title}</h1>
    <p className="text-[13px] text-ink-muted mt-1">{subtitle}</p>
  </div>
);

const SkillCard = memo(function SkillCard({
  skill, onUse, onEdit, onDelete,
}: {
  skill: ResearchSkill;
  onUse: (skill: ResearchSkill) => void;
  onEdit: (skill: ResearchSkill) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <div className={`${CARD_CLS} p-5 flex flex-col justify-between gap-4`}>
      <div className="space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[14px] font-semibold text-ink">{skill.title}</div>
            <div className="font-mono text-[11px] text-accent">/{skill.slug}</div>
          </div>
          <span className="px-2 py-0.5 rounded-full bg-desk border border-hairline text-[10.5px] font-mono text-ink-muted">
            {skill.badge || (skill.builtIn ? 'Built-in' : 'Custom')}
          </span>
        </div>
        <p className="text-[12.5px] text-ink-secondary leading-relaxed">{skill.description}</p>
      </div>
      <div className="flex items-center justify-between gap-2 pt-2 border-t border-hairline/70">
        <button type="button" onClick={() => onUse(skill)}
          className="btn-ink h-7.5 px-3 rounded-lg inline-flex items-center gap-1.5 text-[12px] font-medium">
          <Play className="w-3 h-3" aria-hidden="true" /><span>Use in chat</span>
        </button>
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => onEdit(skill)}
            className="btn-subtle h-7.5 px-2.5 rounded-lg inline-flex items-center gap-1 text-[11.5px]">
            <Pencil className="w-3 h-3" aria-hidden="true" /><span>{skill.builtIn ? 'Customize' : 'Edit'}</span>
          </button>
          {!skill.builtIn && (
            <button type="button" onClick={() => onDelete(skill.id)} aria-label={`Delete ${skill.title}`}
              className="h-7.5 w-7.5 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-signal-error hover:bg-error-tint transition-colors">
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
});

export const SettingsWorkspaceView = memo(function SettingsWorkspaceView({
  section, onChangeSection, theme, onChangeTheme, readingMode, onChangeReadingMode,
  blockTier4Default, onToggleBlockTier4Default, skills, onUseSkill, onSaveCustomSkill,
  onDeleteCustomSkill, usage, budgetUsd, currentCostUsd, onSetBudget, session, providers,
  llmProviders, apiKeys, models, catalogMeta, catalogRefreshing, onRefreshCatalog,
  onSnapshotUpdated, onModelsUpdated, onUpdateVisibleModels, onUpdatePolicy,
  libraryDocCount, onOpenImportModal, onOpenLibrary, summaries, onAirGapChanged, onProjectWiped,
}: SettingsWorkspaceViewProps) {
  const [budgetDraft, setBudgetDraft] = useState(budgetUsd != null ? String(budgetUsd) : '');
  const [savingBudget, setSavingBudget] = useState(false);
  const [skillQuery, setSkillQuery] = useState('');
  const [editingSkill, setEditingSkill] = useState<EditingSkillState | null>(null);

  useEffect(() => setBudgetDraft(budgetUsd != null ? String(budgetUsd) : ''), [budgetUsd]);

  const filteredSkills = useMemo(() => filterResearchSkills(skillQuery, skills), [skillQuery, skills]);
  const activeProviderCount = useMemo(() => providers.filter((p) => p.configured || p.builtIn).length, [providers]);
  const byAgentEntries = useMemo(() => {
    const raw = (usage as CouncilUsage | null)?.byAgent;
    return raw && typeof raw === 'object' ? Object.entries(raw) : [];
  }, [usage]);

  const handleEditSkill = useCallback((skill: ResearchSkill) => {
    setEditingSkill({
      id: skill.builtIn ? undefined : skill.id,
      title: skill.builtIn ? `${skill.title} (Custom)` : skill.title,
      slug: skill.builtIn ? `${skill.slug}-custom` : skill.slug,
      description: skill.description,
      promptTemplate: skill.promptTemplate,
      badge: skill.badge || 'Custom',
    });
  }, []);

  const handleSaveBudget = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = budgetDraft.trim();
    const parsed = trimmed === '' ? null : Number(trimmed);
    if (parsed !== null && (!Number.isFinite(parsed) || parsed < 0)) return;
    setSavingBudget(true);
    try { await onSetBudget(parsed); } finally { setSavingBudget(false); }
  };

  const handleSaveSkillForm = (e: FormEvent) => {
    e.preventDefault();
    if (!editingSkill || !editingSkill.title.trim() || !editingSkill.promptTemplate.trim()) return;
    onSaveCustomSkill({
      id: editingSkill.id, title: editingSkill.title, slug: editingSkill.slug,
      description: editingSkill.description, promptTemplate: editingSkill.promptTemplate,
      badge: editingSkill.badge || 'Custom', category: 'custom',
    });
    setEditingSkill(null);
  };

  const budgetPct = budgetUsd != null && budgetUsd > 0 ? Math.min(100, Math.round((currentCostUsd / budgetUsd) * 100)) : 0;

  const prefToggles = [
    {
      id: 'pref-toggle-tier4', Icon: ShieldCheck, title: 'Block Tier-4 Non-Scholarly Sources by Default',
      desc: 'Restrict research agents from citing unverified blogs, forums, or Tier-4 web pages during evidence synthesis.',
      checked: blockTier4Default, onToggle: () => void onToggleBlockTier4Default(!blockTier4Default),
    },
    {
      id: 'pref-toggle-reading', Icon: BookOpen, title: 'Distraction-Free Reading Mode',
      desc: 'Focus the Studio manuscript on full-width archival paper without chrome.',
      checked: readingMode, onToggle: () => onChangeReadingMode(!readingMode),
    },
  ];

  const tokenStats: Array<[string, number | undefined]> = [
    ['Total Tokens', usage?.totalTokens], ['Prompt', usage?.promptTokens],
    ['Completion', usage?.completionTokens], ['Cached', usage?.cachedTokens],
  ];

  return (
    <div data-testid="settings-workspace-view" className="flex-1 min-h-0 overflow-y-auto bg-desk">
      <div className="max-w-5xl mx-auto px-5 sm:px-10 py-8 space-y-6">
        {section === 'providers' ? (
          <div className="space-y-4">
            <SectionHeading title="Providers & Models"
              subtitle="Configure API keys, local Ollama / LM Studio endpoints, model visibility, and search routing." />
            {session ? (
              <div className={`${CARD_CLS} overflow-hidden`}>
                <Suspense fallback={<div className="p-10 text-center text-[13px] text-ink-muted">Loading Providers &amp; Models…</div>}>
                  <ProvidersView
                    session={session} providers={providers} llmProviders={llmProviders} apiKeys={apiKeys}
                    models={models} catalogMeta={catalogMeta} catalogRefreshing={catalogRefreshing}
                    onRefreshCatalog={onRefreshCatalog} onSnapshotUpdated={onSnapshotUpdated}
                    onModelsUpdated={onModelsUpdated} onUpdateVisibleModels={onUpdateVisibleModels}
                    onUpdatePolicy={onUpdatePolicy}
                  />
                </Suspense>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="rounded-2xl border border-hairline bg-paper p-6 text-center space-y-2">
                  <Cpu className="w-6 h-6 text-ink-muted mx-auto" aria-hidden="true" />
                  <div className="text-[14px] font-medium text-ink">No active research session</div>
                  <p className="text-[13px] text-ink-muted">
                    Open or start a research session to configure per-session provider routing policies. Live provider health and global fallback chains remain editable below.
                  </p>
                </div>
                <Suspense fallback={<div className="p-6 text-center text-[13px] text-ink-muted">Loading Provider Health…</div>}>
                  <ProviderHealthPanel
                    models={models}
                    onRefreshCatalog={() => onRefreshCatalog(false)}
                  />
                </Suspense>
                <Suspense fallback={<div className="p-6 text-center text-[13px] text-ink-muted">Loading Cost &amp; Routing…</div>}>
                  <CostRoutingPanel models={models} />
                </Suspense>
              </div>
            )}
          </div>
        ) : section === 'preferences' ? (
          <div className="space-y-6">
            <SectionHeading title="Preferences" subtitle="Personalize your paper folio theme, scholarly guardrails, and keyboard workflow." />

            <section className={`${CARD_CLS} p-6 space-y-4`}>
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-accent" aria-hidden="true" />
                <h2 className="text-[14px] font-semibold text-ink">Paper Theme</h2>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {COUNCIL_THEMES.map((t) => {
                  const active = theme === t.id;
                  const { Icon, cls } = THEME_ICONS[t.id];
                  return (
                    <button key={t.id} type="button" onClick={() => onChangeTheme(t.id)}
                      className={`p-3.5 rounded-xl border text-left transition-colors flex items-center justify-between gap-3 ${
                        active ? 'border-accent bg-accent-tint/40 text-ink' : 'border-hairline bg-desk/50 text-ink-secondary hover:border-hairline-strong'
                      }`}>
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-6 h-6 rounded-full border border-hairline shrink-0 inline-flex items-center justify-center" style={{ backgroundColor: t.swatchBg }}>
                          <Icon className={`w-3 h-3 ${cls}`} aria-hidden="true" />
                        </span>
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium truncate">{t.label}</div>
                          <div className="text-[11px] text-ink-muted truncate">{t.folioName}</div>
                        </div>
                      </div>
                      {active && <Check className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </section>

            <section className={`${CARD_CLS} divide-y divide-hairline`}>
              {prefToggles.map(({ id, Icon, title, desc, checked, onToggle }) => (
                <div key={id} className="p-5 flex items-center justify-between gap-4">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 text-[13.5px] font-medium text-ink">
                      <Icon className="w-4 h-4 text-accent" aria-hidden="true" /><span>{title}</span>
                    </div>
                    <p className="text-[12.5px] text-ink-muted">{desc}</p>
                  </div>
                  <button type="button" role="switch" aria-checked={checked} onClick={onToggle} data-testid={id}
                    className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${checked ? 'bg-accent' : 'bg-recessed border border-hairline'}`}>
                    <span className={`block w-4.5 h-4.5 rounded-full bg-paper shadow transition-transform ${checked ? 'translate-x-5.5' : 'translate-x-0.5'}`} />
                  </button>
                </div>
              ))}
            </section>

            <section className={`${CARD_CLS} p-6 space-y-4`}>
              <div className="flex items-center gap-2">
                <Keyboard className="w-4 h-4 text-accent" aria-hidden="true" />
                <h2 className="text-[14px] font-semibold text-ink">Keyboard Shortcuts</h2>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {SETTINGS_SHORTCUTS.map((s) => (
                  <div key={s.id} className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-desk/60 border border-hairline/70">
                    <span className="text-[12.5px] text-ink-secondary">{s.label}</span>
                    <kbd className="kbd-keycap shrink-0">{formatShortcutKeys(s.keys)}</kbd>
                  </div>
                ))}
              </div>
            </section>
          </div>
        ) : section === 'skills' ? (
          <div className="space-y-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <SectionHeading title="Research Skills"
                subtitle={<>Reusable structured workflows you can invoke with <code className="font-mono">/</code> in chat or launch directly from Home.</>} />
              <button type="button" data-testid="skills-create-btn"
                onClick={() => setEditingSkill({ title: '', slug: '', description: '', promptTemplate: '', badge: 'Custom' })}
                className="btn-ink h-8.5 px-3.5 rounded-lg inline-flex items-center gap-1.5 text-[12.5px] font-medium">
                <Plus className="w-3.5 h-3.5" aria-hidden="true" /><span>Create skill</span>
              </button>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-ink-faint absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
              <input type="text" value={skillQuery} onChange={(e) => setSkillQuery(e.target.value)}
                placeholder="Search built-in and custom skills…"
                className="w-full h-10 pl-10 pr-4 rounded-xl bg-paper border border-hairline text-[13px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent" />
            </div>

            {editingSkill && (
              <form onSubmit={handleSaveSkillForm} className="rounded-2xl border border-accent/50 bg-paper p-5 space-y-3.5 shadow-[var(--shadow-paper)]">
                <div className="flex items-center justify-between">
                  <h2 className="text-[14px] font-semibold text-ink">{editingSkill.id ? 'Customize Skill' : 'New Custom Research Skill'}</h2>
                  <button type="button" onClick={() => setEditingSkill(null)} className="text-ink-muted hover:text-ink">
                    <X className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className={LABEL_CLS}>Skill Name</span>
                    <input type="text" required value={editingSkill.title}
                      onChange={(e) => setEditingSkill((p) => (p ? { ...p, title: e.target.value } : p))}
                      placeholder="e.g. Grant Proposal Critique" className={INPUT_CLS} />
                  </label>
                  <label className="space-y-1">
                    <span className={LABEL_CLS}>Slash Command</span>
                    <input type="text" value={editingSkill.slug}
                      onChange={(e) => setEditingSkill((p) => (p ? { ...p, slug: e.target.value } : p))}
                      placeholder="grant-critique" className={`${INPUT_CLS} font-mono text-[12.5px]`} />
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className={LABEL_CLS}>Short Description</span>
                  <input type="text" value={editingSkill.description}
                    onChange={(e) => setEditingSkill((p) => (p ? { ...p, description: e.target.value } : p))}
                    placeholder="What this workflow produces…" className={INPUT_CLS} />
                </label>

                <label className="block space-y-1">
                  <span className={LABEL_CLS}>Prompt Template</span>
                  <textarea required rows={4} value={editingSkill.promptTemplate}
                    onChange={(e) => setEditingSkill((p) => (p ? { ...p, promptTemplate: e.target.value } : p))}
                    placeholder="Instructions sent to the research council when invoked…"
                    className="w-full p-3 rounded-lg bg-desk border border-hairline text-[13px] text-ink focus:outline-none focus:border-accent" />
                </label>

                <div className="flex items-center justify-end gap-2">
                  <button type="button" onClick={() => setEditingSkill(null)} className="btn-subtle h-8.5 px-3 rounded-lg text-[12.5px]">Cancel</button>
                  <button type="submit" className="btn-ink h-8.5 px-4 rounded-lg text-[12.5px] font-medium">Save Skill</button>
                </div>
              </form>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {filteredSkills.map((skill) => (
                <SkillCard key={skill.id} skill={skill} onUse={onUseSkill} onEdit={handleEditSkill} onDelete={onDeleteCustomSkill} />
              ))}
            </div>

            <Suspense fallback={<div className="p-6 text-center text-[13px] text-ink-muted">Loading Plugins &amp; MCP…</div>}>
              <PluginsAndMcpPanel onUseSkill={onUseSkill} />
            </Suspense>
          </div>
        ) : section === 'usage' ? (
          <div className="space-y-6">
            <SectionHeading title="Usage & Budget" subtitle="Live token telemetry, estimated spend, and hard session budget guardrails." />

            <section className={`${CARD_CLS} p-6 space-y-5`}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <div className="text-[11.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">Current Session Spend</div>
                  <div className="text-[28px] font-mono font-semibold text-ink tabular-nums mt-0.5">
                    ${currentCostUsd.toFixed(4)}
                    {budgetUsd != null && <span className="text-[14px] font-normal text-ink-muted"> / ${budgetUsd.toFixed(2)} cap</span>}
                  </div>
                </div>
                {budgetUsd != null && (
                  <span className={`px-2.5 py-1 rounded-full text-[11.5px] font-mono border ${
                    budgetPct >= 100 ? 'bg-error-tint text-signal-error border-error-border'
                      : budgetPct >= 80 ? 'bg-warn-tint text-signal-warn border-warn-border'
                        : 'bg-done-tint text-signal-done border-done-border'
                  }`}>
                    {budgetPct}% of cap
                  </span>
                )}
              </div>

              <div className="h-2.5 w-full rounded-full bg-desk border border-hairline overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${budgetPct >= 100 ? 'bg-signal-error' : budgetPct >= 80 ? 'bg-signal-warn' : 'bg-accent'}`}
                  style={{ width: `${budgetUsd != null ? Math.max(2, budgetPct) : 12}%` }}
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                {tokenStats.map(([label, value]) => (
                  <div key={label} className="p-3 rounded-xl bg-desk/60 border border-hairline">
                    <div className="text-[11px] font-mono text-ink-muted">{label}</div>
                    <div className="text-[16px] font-mono font-medium text-ink tabular-nums mt-0.5">{formatNumber(value)}</div>
                  </div>
                ))}
              </div>
            </section>

            <section className={`${CARD_CLS} p-6 space-y-3`}>
              <div className="flex items-center gap-2">
                <DollarSign className="w-4 h-4 text-accent" aria-hidden="true" />
                <h2 className="text-[14px] font-semibold text-ink">Hard Budget Cap</h2>
              </div>
              <p className="text-[12.5px] text-ink-muted">
                Automatically pause agent runs if estimated session spend reaches your cap. Leave empty for no limit.
              </p>
              <form onSubmit={handleSaveBudget} className="flex flex-wrap items-center gap-2.5 pt-1">
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[13px] font-mono text-ink-muted">$</span>
                  <input type="number" step="0.05" min="0" value={budgetDraft} onChange={(e) => setBudgetDraft(e.target.value)}
                    placeholder="No cap" data-testid="settings-budget-input"
                    className="w-40 h-9 pl-7 pr-3 rounded-lg bg-desk border border-hairline font-mono text-[13px] text-ink focus:outline-none focus:border-accent" />
                </div>
                <button type="submit" disabled={savingBudget || !session}
                  className="btn-ink h-9 px-4 rounded-lg text-[12.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-40">
                  {savingBudget && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                  <span>Save cap</span>
                </button>
                {budgetUsd != null && (
                  <button type="button" disabled={savingBudget || !session}
                    onClick={() => { setBudgetDraft(''); void onSetBudget(null); }}
                    className="btn-subtle h-9 px-3 rounded-lg text-[12.5px]">
                    Clear cap
                  </button>
                )}
              </form>
            </section>

            {byAgentEntries.length > 0 && (
              <section className={`${CARD_CLS} p-6 space-y-3`}>
                <h2 className="text-[14px] font-semibold text-ink">Spend by Council Agent</h2>
                <div className="divide-y divide-hairline">
                  {byAgentEntries.map(([agent, stat]) => (
                    <div key={agent} className="py-2.5 flex items-center justify-between text-[13px]">
                      <span className="font-mono text-ink">{agent}</span>
                      <span className="font-mono text-ink-muted tabular-nums">
                        {formatNumber(stat.totalTokens ?? stat.tokens)} tok · ${(stat.costUsd ?? 0).toFixed(4)}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <Suspense fallback={<div className="p-6 text-center text-[13px] text-ink-muted">Loading Cost &amp; Routing…</div>}>
              <CostRoutingPanel models={models} councilId={session?.id} />
            </Suspense>
          </div>
        ) : section === 'privacy' ? (
          <div className="space-y-6">
            <SectionHeading
              title="Privacy & Air-Gap"
              subtitle="Persist offline Air-Gap enforcement, pin local LAN endpoints, configure pre-egress PII/secret scanning, inspect local data inventory, or wipe a project completely."
            />
            <Suspense fallback={<div className="p-6 text-center text-[13px] text-ink-muted">Loading Privacy &amp; Air-Gap…</div>}>
              <PrivacyPanel
                session={session}
                summaries={summaries}
                onAirGapChanged={onAirGapChanged}
                onProjectWiped={onProjectWiped}
              />
            </Suspense>
          </div>
        ) : section === 'backups' ? (
          <div className="space-y-6">
            <SectionHeading
              title="Backup & Portability"
              subtitle="Create verified full backups with optional AES-256-GCM encryption, configure scheduled local snapshots, import/export portable project bundles, and sync Obsidian vaults or Overleaf LaTeX archives."
            />
            <Suspense fallback={<div className="p-6 text-center text-[13px] text-ink-muted">Loading Backup &amp; Portability…</div>}>
              <BackupAndSyncPanel session={session} summaries={summaries} />
            </Suspense>
          </div>
        ) : section === 'diagnostics' ? (
          <div className="space-y-6">
            <SectionHeading
              title="System Diagnostics"
              subtitle="Inspect /health liveness, SQLite database versions and WAL sizes, memory telemetry, provider health, cache hit rates, and redacted structured logs."
            />
            <Suspense fallback={<div className="p-6 text-center text-[13px] text-ink-muted">Loading Diagnostics…</div>}>
              <DiagnosticsPanel />
            </Suspense>
          </div>
        ) : (
          <div className="space-y-6">
            <SectionHeading title="Connectors & Search"
              subtitle="Connect Zotero libraries, import academic identifiers, and inspect active search engines." />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className={`${CARD_CLS} p-5 space-y-3`}>
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-lg bg-desk border border-hairline flex items-center justify-center text-accent">
                    <Link2 className="w-4 h-4" aria-hidden="true" />
                  </div>
                  <div>
                    <div className="text-[14px] font-semibold text-ink">Zotero, DOI, BibTeX &amp; RIS</div>
                    <div className="text-[12px] text-ink-muted">{libraryDocCount} documents currently indexed</div>
                  </div>
                </div>
                <p className="text-[12.5px] text-ink-secondary leading-relaxed">
                  Import papers directly from local Zotero SQLite, Zotero Web API, DOIs, arXiv IDs, PubMed IDs, or reference files.
                </p>
                <div className="flex items-center gap-2 pt-1">
                  <button type="button" onClick={onOpenImportModal} className="btn-ink h-8.5 px-3.5 rounded-lg text-[12.5px] font-medium">Open Importer</button>
                  <button type="button" onClick={onOpenLibrary} className="btn-subtle h-8.5 px-3.5 rounded-lg text-[12.5px]">Browse Library</button>
                </div>
              </div>

              <div className={`${CARD_CLS} p-5 space-y-3`}>
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-lg bg-desk border border-hairline flex items-center justify-center text-accent">
                    <Plug className="w-4 h-4" aria-hidden="true" />
                  </div>
                  <div>
                    <div className="text-[14px] font-semibold text-ink">Search Mesh Engines</div>
                    <div className="text-[12px] text-ink-muted">{activeProviderCount} / {providers.length} active</div>
                  </div>
                </div>
                <p className="text-[12.5px] text-ink-secondary leading-relaxed">
                  Configure Tavily, Exa, Brave, Semantic Scholar, OpenAlex, and Crossref keys in Providers &amp; Models.
                </p>
                <button type="button" onClick={() => onChangeSection('providers')}
                  className="btn-subtle h-8.5 px-3.5 rounded-lg text-[12.5px] inline-flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-accent" aria-hidden="true" /><span>Manage Provider Keys</span>
                </button>
              </div>
            </div>

            <section className={`${CARD_CLS} p-6 space-y-3`}>
              <h2 className="text-[14px] font-semibold text-ink">Live Search Mesh Status</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {providers.map((p) => {
                  const ready = p.configured || p.builtIn;
                  return (
                    <div key={p.id} className="p-3 rounded-xl bg-desk/60 border border-hairline flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-ink truncate">{p.name}</div>
                        <div className="text-[11px] font-mono text-ink-muted truncate">{p.specialty}</div>
                      </div>
                      <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-mono shrink-0 border ${
                        ready ? 'bg-done-tint text-signal-done border-done-border' : 'bg-recessed text-ink-muted border-hairline'
                      }`}>
                        {ready ? 'Ready' : 'Off'}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
});
