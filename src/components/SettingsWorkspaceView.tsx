import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { motion } from 'motion/react';
import {
  ArrowLeft,
  Check,
  Moon,
  Pencil,
  Play,
  Plus,
  Search,
  SlidersHorizontal,
  Sun,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react';
import { ApiAppIcon, BooksMethodIcon, BrainResearchIcon, BridgeIcon, ReceiptLedgerIcon, SealCheckIcon } from './icons';
import type {
  AirGapStatus, CouncilSession, CouncilSummary, LlmProviderStatus, ModelCatalogEntry, ModelCatalogMeta,
  ProviderKeySummary, ProviderRoutingPolicy, ResearchProviderStatus, SessionUsageSummary, WipeProjectReport,
} from '../council/types';
import type { CouncilUsage, ProvidersSnapshotResponse } from '../council/client';
import { filterResearchSkills, type ResearchSkill, type ResearchSkillCategory } from '../council/researchSkills';
import { COUNCIL_MOTION } from '../design/motion';
import { COUNCIL_THEMES, type CouncilTheme } from '../design/theme';
import { SETTINGS_SHORTCUTS, formatShortcutKeys } from '../design/keyboard';
import {
  validateBudgetCapField,
  validateRequiredTextField,
  validateSkillSlugField,
} from '../design/statusAndOptimisticHelpers';
import { formatUsd } from '../lib/utils';
import type { SettingsSectionId } from './WorkspaceTabBar';
import {
  Button,
  CrossfadePanel,
  DisclosurePanel,
  EmptyState,
  FormField,
  Input,
  Kbd,
  Skeleton,
  Spinner,
  Switch,
} from './ui';

const ProvidersView = lazy(() => import('./ProvidersView').then((m) => ({ default: m.ProvidersView })));
const CostRoutingPanel = lazy(() =>
  import('./providers/CostRoutingPanel').then((m) => ({ default: m.CostRoutingPanel })),
);
const SearchMeshPanel = lazy(() =>
  import('./providers/SearchMeshPanel').then((m) => ({ default: m.SearchMeshPanel })),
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
const SpeechSettingsPanel = lazy(() =>
  import('./settings/SpeechSettingsPanel').then((m) => ({ default: m.SpeechSettingsPanel })),
);

export interface SettingsWorkspaceViewProps {
  section: SettingsSectionId;
  onChangeSection: (section: SettingsSectionId) => void;
  onBackToApp?: () => void;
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

const SECTION_BOX_CLS = 'rounded-xl border border-border bg-surface';
const LABEL_CLS = 'text-xs font-medium text-muted-foreground';

const THEME_ICONS: Record<CouncilTheme, LucideIcon> = {
  light: Sun,
  sepia: BooksMethodIcon,
  dark: Moon,
};

const SETTINGS_SECTIONS: Array<{ id: SettingsSectionId; label: string }> = [
  { id: 'preferences', label: 'Preferences' },
  { id: 'providers', label: 'Providers & Models' },
  { id: 'speech', label: 'Voice & Speech' },
  { id: 'connectors', label: 'Connectors' },
  { id: 'usage', label: 'Usage & Budget' },
  { id: 'skills', label: 'Skills' },
  { id: 'privacy', label: 'Privacy' },
  { id: 'backups', label: 'Backups' },
  { id: 'diagnostics', label: 'Diagnostics' },
];

const formatNumber = (n?: number | null): string =>
  !Number.isFinite(n ?? NaN) || !n ? '0' : Math.round(n).toLocaleString();

const SectionHeading = ({ title, subtitle }: { title: string; subtitle: ReactNode }) => (
  <div>
    <h1 className="font-editorial text-[22px] font-medium text-foreground tracking-[-0.02em] leading-tight">
      {title}
    </h1>
    <p className="text-[13px] text-muted-foreground mt-1">{subtitle}</p>
  </div>
);

const PanelFallback = ({ label }: { label: string }) => (
  <div
    role="status"
    aria-busy="true"
    aria-label={`Loading ${label}`}
    data-testid="settings-panel-skeleton"
    className="space-y-3 py-1"
  >
    <div className="rounded-xl border border-border bg-surface p-5 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-4 w-44" />
        <Skeleton className="h-7 w-24 rounded-lg" />
      </div>
      <Skeleton className="h-3.5 w-[78%]" />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
        <Skeleton className="h-16 rounded-xl" />
        <Skeleton className="h-16 rounded-xl" />
      </div>
    </div>
    <div className="rounded-xl border border-border bg-surface p-5 space-y-2.5">
      <Skeleton className="h-4 w-36" />
      <Skeleton className="h-10 w-full rounded-lg" />
      <Skeleton className="h-10 w-full rounded-lg" />
    </div>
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
    <div className={`${SECTION_BOX_CLS} p-4 flex flex-col justify-between gap-3.5`}>
      <div className="space-y-1.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[13.5px] font-semibold text-foreground truncate">{skill.title}</div>
            <div className="font-mono text-[11px] text-accent">/{skill.slug}</div>
          </div>
          <span className="px-2 py-0.5 rounded-md bg-surface border border-border text-[10.5px] font-mono text-muted-foreground shrink-0">
            {skill.badge || (skill.builtIn ? 'Built-in' : 'Custom')}
          </span>
        </div>
        <p className="text-[12.5px] text-muted-foreground leading-relaxed">{skill.description}</p>
      </div>
      <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-border/70">
        <Button size="xs" onClick={() => onUse(skill)}>
          <Play className="w-3 h-3" aria-hidden="true" />
          <span>Use in chat</span>
        </Button>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="xs" onClick={() => onEdit(skill)}>
            <Pencil className="w-3 h-3" aria-hidden="true" />
            <span>{skill.builtIn ? 'Customize' : 'Edit'}</span>
          </Button>
          {!skill.builtIn && (
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => onDelete(skill.id)}
              aria-label={`Delete ${skill.title}`}
              className="text-muted-foreground hover:text-signal-error hover:bg-error-tint"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
});

export const SettingsWorkspaceView = memo(function SettingsWorkspaceView({
  section, onChangeSection, onBackToApp, theme, onChangeTheme, readingMode, onChangeReadingMode,
  blockTier4Default, onToggleBlockTier4Default, skills, onUseSkill, onSaveCustomSkill,
  onDeleteCustomSkill, usage, budgetUsd, currentCostUsd, onSetBudget, session, providers,
  llmProviders, apiKeys, models, catalogMeta, catalogRefreshing, onRefreshCatalog,
  onSnapshotUpdated, onModelsUpdated, onUpdateVisibleModels, onUpdatePolicy,
  libraryDocCount, onOpenImportModal, onOpenLibrary, summaries, onAirGapChanged, onProjectWiped,
}: SettingsWorkspaceViewProps) {
  const [budgetDraft, setBudgetDraft] = useState(budgetUsd != null ? String(budgetUsd) : '');
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [savingBudget, setSavingBudget] = useState(false);
  const [skillQuery, setSkillQuery] = useState('');
  const [editingSkill, setEditingSkill] = useState<EditingSkillState | null>(null);
  const [skillFieldErrors, setSkillFieldErrors] = useState<{
    title?: string | null;
    slug?: string | null;
    promptTemplate?: string | null;
  }>({});
  const budgetInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setBudgetDraft(budgetUsd != null ? String(budgetUsd) : '');
    setBudgetError(null);
  }, [budgetUsd]);

  const filteredSkills = useMemo(() => filterResearchSkills(skillQuery, skills), [skillQuery, skills]);
  const activeProviderCount = useMemo(() => providers.filter((p) => p.configured || p.builtIn).length, [providers]);
  const configuredSearchCount = useMemo(
    () => providers.reduce((count, p) => count + (p.configured ? 1 : 0), 0),
    [providers],
  );
  const byAgentEntries = useMemo(() => {
    const raw = (usage as CouncilUsage | null)?.byAgent;
    return raw && typeof raw === 'object' ? Object.entries(raw) : [];
  }, [usage]);

  const handleEditSkill = useCallback((skill: ResearchSkill) => {
    setSkillFieldErrors({});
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
    const check = validateBudgetCapField(budgetDraft);
    if (!check.valid) {
      setBudgetError(check.error);
      budgetInputRef.current?.focus();
      return;
    }
    setBudgetError(null);
    const trimmed = budgetDraft.trim();
    const parsed = trimmed === '' ? null : Number(trimmed);
    setSavingBudget(true);
    try { await onSetBudget(parsed); } finally { setSavingBudget(false); }
  };

  const handleSaveSkillForm = (e: FormEvent) => {
    e.preventDefault();
    if (!editingSkill) return;
    const titleRes = validateRequiredTextField(editingSkill.title, 'Skill Name', { minLength: 2 });
    const slugRes = validateSkillSlugField(editingSkill.slug);
    const promptRes = validateRequiredTextField(editingSkill.promptTemplate, 'Prompt Template', { minLength: 8 });
    if (!titleRes.valid || !slugRes.valid || !promptRes.valid) {
      setSkillFieldErrors({
        title: titleRes.error,
        slug: slugRes.error,
        promptTemplate: promptRes.error,
      });
      return;
    }
    setSkillFieldErrors({});
    onSaveCustomSkill({
      id: editingSkill.id, title: editingSkill.title.trim(), slug: editingSkill.slug.trim(),
      description: editingSkill.description.trim(), promptTemplate: editingSkill.promptTemplate.trim(),
      badge: editingSkill.badge || 'Custom', category: 'custom',
    });
    setEditingSkill(null);
  };

  const budgetPct = budgetUsd != null && budgetUsd > 0 ? Math.min(100, Math.round((currentCostUsd / budgetUsd) * 100)) : 0;

  const prefToggles = [
    {
      id: 'pref-toggle-tier4', Icon: SealCheckIcon, title: 'Block Tier-4 Non-Scholarly Sources by Default',
      desc: 'Restrict research agents from citing unverified blogs, forums, or Tier-4 web pages during evidence synthesis.',
      checked: blockTier4Default, onToggle: (next: boolean) => void onToggleBlockTier4Default(next),
    },
    {
      id: 'pref-toggle-reading', Icon: BooksMethodIcon, title: 'Distraction-Free Reading Mode',
      desc: 'Focus the Studio manuscript on full-width archival paper without chrome.',
      checked: readingMode, onToggle: (next: boolean) => onChangeReadingMode(next),
    },
  ];

  const tokenStats: Array<[string, number | undefined]> = [
    ['Total Tokens', usage?.totalTokens], ['Prompt', usage?.promptTokens],
    ['Completion', usage?.completionTokens], ['Cached', usage?.cachedTokens],
  ];

  return (
    <div data-testid="settings-workspace-view" className="flex-1 min-h-0 flex flex-col bg-surface overflow-hidden">
      <div className="shrink-0 border-b border-border bg-background">
        {onBackToApp && (
          <div className="h-10 px-5 sm:px-8 border-b border-border flex items-center justify-between gap-3">
            <Button
              variant="ghost"
              size="xs"
              onClick={onBackToApp}
              data-testid="settings-back-to-app-btn"
              className="text-muted-foreground hover:text-foreground -ml-1.5"
            >
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Back to Workspace</span>
            </Button>
            <span className="text-xs text-muted-foreground">Settings</span>
          </div>
        )}
        <nav
          aria-label="Settings sections"
          role="tablist"
          className="px-5 sm:px-8 flex items-center gap-1 overflow-x-auto no-scrollbar"
        >
          {SETTINGS_SECTIONS.map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                aria-current={active ? 'page' : undefined}
                data-testid={`settings-nav-${item.id}`}
                onClick={() => onChangeSection(item.id)}
                className={`relative shrink-0 h-9 px-3 inline-flex items-center text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background rounded-t-md ${
                  active
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <span>{item.label}</span>
                {active && (
                  <motion.span
                    layoutId="settings-section-underline"
                    transition={COUNCIL_MOTION.springSnappy}
                    aria-hidden="true"
                    className="absolute left-1.5 right-1.5 bottom-0 h-[2px] rounded-full bg-accent"
                  />
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        <CrossfadePanel activeKey={section} className="max-w-4xl mx-auto px-5 sm:px-8 py-7 space-y-6">
          {section === 'providers' ? (
            <div className="space-y-5">
              <SectionHeading
                title="Providers & Models"
                subtitle="Configure API keys, local Ollama / LM Studio endpoints, model visibility, rate limits, and health fallbacks."
              />
              <Suspense fallback={<PanelFallback label="Providers & Models" />}>
                <ProvidersView
                  session={session}
                  providers={providers}
                  llmProviders={llmProviders}
                  apiKeys={apiKeys}
                  models={models}
                  catalogMeta={catalogMeta}
                  catalogRefreshing={catalogRefreshing}
                  onRefreshCatalog={onRefreshCatalog}
                  onSnapshotUpdated={onSnapshotUpdated}
                  onModelsUpdated={onModelsUpdated}
                  onUpdateVisibleModels={onUpdateVisibleModels}
                  onUpdatePolicy={onUpdatePolicy}
                />
              </Suspense>
            </div>
          ) : section === 'speech' ? (
            <div className="space-y-5">
              <SectionHeading
                title="Voice & Speech"
                subtitle="Run free on-device speech-to-text with Telegram TinyASR (34 MB, 74 languages) or Cohere Transcribe 2.0 Nano (450M), or connect a cloud API key."
              />
              <Suspense fallback={<PanelFallback label="Voice & Speech" />}>
                <SpeechSettingsPanel />
              </Suspense>
            </div>
          ) : section === 'preferences' ? (
            <div className="space-y-6">
              <SectionHeading
                title="Preferences"
                subtitle="Personalize your paper folio theme, scholarly guardrails, and keyboard workflow."
              />

              <section className={`${SECTION_BOX_CLS} p-5 space-y-3.5`}>
                <div className="flex items-center gap-2">
                  <SlidersHorizontal className="w-4 h-4 text-accent" aria-hidden="true" />
                  <h2 className="text-[13.5px] font-semibold text-foreground">Paper Theme</h2>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5" role="radiogroup" aria-label="Paper Theme">
                  {COUNCIL_THEMES.map((t) => {
                    const active = theme === t.id;
                    const Icon = THEME_ICONS[t.id];
                    return (
                      <Button
                        key={t.id}
                        variant="outline"
                        role="radio"
                        aria-checked={active}
                        onMouseEnter={() => {
                          if (typeof document !== 'undefined') {
                            document.documentElement.setAttribute('data-theme', t.id);
                          }
                        }}
                        onMouseLeave={() => {
                          if (typeof document !== 'undefined') {
                            document.documentElement.setAttribute('data-theme', theme);
                          }
                        }}
                        onBlur={() => {
                          if (typeof document !== 'undefined') {
                            document.documentElement.setAttribute('data-theme', theme);
                          }
                        }}
                        onClick={() => onChangeTheme(t.id)}
                        data-testid={`settings-theme-${t.id}`}
                        className={`h-auto sm:h-auto min-h-14 px-3 py-2.5 justify-between text-left ${
                          active
                            ? 'border-accent bg-surface text-foreground'
                            : 'border-border bg-background text-muted-foreground hover:text-foreground hover:border-border-strong'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className="w-6 h-6 rounded-full border border-border-strong shrink-0 inline-flex items-center justify-center"
                            style={{ backgroundColor: t.swatchBg, color: t.swatchInk }}
                          >
                            <Icon className="w-3 h-3" aria-hidden="true" />
                          </span>
                          <div className="min-w-0">
                            <div className="text-[13px] font-medium text-foreground truncate">{t.label}</div>
                            <div className="text-[11px] text-muted-foreground truncate">{t.folioName}</div>
                          </div>
                        </div>
                        {active && <Check className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />}
                      </Button>
                    );
                  })}
                </div>
              </section>

              <section className={`${SECTION_BOX_CLS} divide-y divide-border`}>
                {prefToggles.map(({ id, Icon, title, desc, checked, onToggle }) => (
                  <div key={id} className="p-4 sm:p-5 flex items-center justify-between gap-4">
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2 text-[13.5px] font-medium text-foreground">
                        <Icon className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
                        <span>{title}</span>
                      </div>
                      <p className="text-[12.5px] text-muted-foreground">{desc}</p>
                    </div>
                    <Switch
                      checked={checked}
                      onCheckedChange={onToggle}
                      aria-label={title}
                      data-testid={id}
                      className="shrink-0"
                    />
                  </div>
                ))}
              </section>

              <DisclosurePanel
                title="Keyboard Shortcuts"
                subtitle="Power-user navigation, tab management, and command palette bindings"
                badge={
                  <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
                    {SETTINGS_SHORTCUTS.length} bindings
                  </span>
                }
                data-testid="preferences-shortcuts-disclosure"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {SETTINGS_SHORTCUTS.map((s) => (
                    <div
                      key={s.id}
                      className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-desk/65 border border-border"
                    >
                      <span className="text-[12.5px] text-foreground">{s.label}</span>
                      <Kbd className="shrink-0">{formatShortcutKeys(s.keys)}</Kbd>
                    </div>
                  ))}
                </div>
              </DisclosurePanel>
            </div>
          ) : section === 'skills' ? (
            <div className="space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <SectionHeading
                  title="Research Skills"
                  subtitle={
                    <>
                      Reusable structured workflows you can invoke with{' '}
                      <code className="font-mono text-foreground">/</code> in chat or launch directly from Home.
                    </>
                  }
                />
                <Button
                  size="sm"
                  data-testid="skills-create-btn"
                  onClick={() =>
                    setEditingSkill({ title: '', slug: '', description: '', promptTemplate: '', badge: 'Custom' })
                  }
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Create skill</span>
                </Button>
              </div>

              <div className="relative">
                <Search
                  className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none z-10"
                  aria-hidden="true"
                />
                <Input
                  type="text"
                  value={skillQuery}
                  onChange={(e) => setSkillQuery(e.target.value)}
                  placeholder="Search built-in and custom skills…"
                  className="pl-9 pr-8"
                  data-testid="skills-search-input"
                />
                {skillQuery && (
                  <Button
                    variant="ghost"
                    size="icon-micro"
                    onClick={() => setSkillQuery('')}
                    aria-label="Clear skill search"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </Button>
                )}
              </div>

              {editingSkill && (
                <form
                  noValidate
                  onSubmit={handleSaveSkillForm}
                  data-testid="skills-editor-form"
                  className="rounded-xl border border-accent/50 bg-surface-raised/70 p-5 space-y-3.5"
                >
                  <div className="flex items-center justify-between">
                    <h2 className="text-[14px] font-semibold text-foreground">
                      {editingSkill.id ? 'Customize Skill' : 'New Custom Research Skill'}
                    </h2>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => {
                        setEditingSkill(null);
                        setSkillFieldErrors({});
                      }}
                      aria-label="Close skill form"
                    >
                      <X className="w-4 h-4" aria-hidden="true" />
                    </Button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <FormField
                      label="Skill Name"
                      htmlFor="skill-title-input"
                      required
                      error={skillFieldErrors.title}
                    >
                      {(binding) => (
                        <Input
                          {...binding}
                          type="text"
                          value={editingSkill.title}
                          onChange={(e) => {
                            const val = e.target.value;
                            setEditingSkill((p) => (p ? { ...p, title: val } : p));
                            if (skillFieldErrors.title && validateRequiredTextField(val, 'Skill Name', { minLength: 2 }).valid) {
                              setSkillFieldErrors((prev) => ({ ...prev, title: null }));
                            }
                          }}
                          onBlur={() => {
                            const res = validateRequiredTextField(editingSkill.title, 'Skill Name', { minLength: 2 });
                            setSkillFieldErrors((prev) => ({ ...prev, title: res.error }));
                          }}
                          placeholder="e.g. Grant Proposal Critique"
                          className={skillFieldErrors.title ? 'border-signal-error focus-visible:ring-signal-error' : undefined}
                        />
                      )}
                    </FormField>

                    <FormField
                      label="Slash Command"
                      htmlFor="skill-slug-input"
                      hint="Optional lowercase trigger invoked via / in chat"
                      error={skillFieldErrors.slug}
                    >
                      {(binding) => (
                        <Input
                          {...binding}
                          type="text"
                          value={editingSkill.slug}
                          onChange={(e) => {
                            const val = e.target.value;
                            setEditingSkill((p) => (p ? { ...p, slug: val } : p));
                            if (skillFieldErrors.slug && validateSkillSlugField(val).valid) {
                              setSkillFieldErrors((prev) => ({ ...prev, slug: null }));
                            }
                          }}
                          onBlur={() => {
                            const res = validateSkillSlugField(editingSkill.slug);
                            setSkillFieldErrors((prev) => ({ ...prev, slug: res.error }));
                          }}
                          placeholder="grant-critique"
                          className={`font-mono text-[12.5px] ${skillFieldErrors.slug ? 'border-signal-error focus-visible:ring-signal-error' : ''}`}
                        />
                      )}
                    </FormField>
                  </div>

                  <FormField label="Short Description" htmlFor="skill-desc-input">
                    {(binding) => (
                      <Input
                        {...binding}
                        type="text"
                        value={editingSkill.description}
                        onChange={(e) => setEditingSkill((p) => (p ? { ...p, description: e.target.value } : p))}
                        placeholder="What this workflow produces…"
                      />
                    )}
                  </FormField>

                  <FormField
                    label="Prompt Template"
                    htmlFor="skill-prompt-input"
                    required
                    error={skillFieldErrors.promptTemplate}
                  >
                    {(binding) => (
                      <textarea
                        {...binding}
                        rows={4}
                        value={editingSkill.promptTemplate}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEditingSkill((p) => (p ? { ...p, promptTemplate: val } : p));
                          if (skillFieldErrors.promptTemplate && validateRequiredTextField(val, 'Prompt Template', { minLength: 8 }).valid) {
                            setSkillFieldErrors((prev) => ({ ...prev, promptTemplate: null }));
                          }
                        }}
                        onBlur={() => {
                          const res = validateRequiredTextField(editingSkill.promptTemplate, 'Prompt Template', { minLength: 8 });
                          setSkillFieldErrors((prev) => ({ ...prev, promptTemplate: res.error }));
                        }}
                        placeholder="Instructions sent to the research council when invoked…"
                        className={`w-full p-2.5 rounded-lg bg-surface border text-[13px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset ${
                          skillFieldErrors.promptTemplate
                            ? 'border-signal-error focus-visible:ring-signal-error'
                            : 'border-input focus-visible:ring-accent'
                        }`}
                      />
                    )}
                  </FormField>

                  <div className="flex items-center justify-end gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setEditingSkill(null);
                        setSkillFieldErrors({});
                      }}
                    >
                      Cancel
                    </Button>
                    <Button type="submit" size="sm" data-testid="skills-save-btn">
                      Save Skill
                    </Button>
                  </div>
                </form>
              )}

              {filteredSkills.length === 0 ? (
                <EmptyState
                  bordered
                  data-testid="skills-empty-state"
                  icon={<Search className="size-5" />}
                  title="No matching skills"
                  description={`No built-in or custom research skills match “${skillQuery}”.`}
                  action={
                    <Button variant="outline" size="sm" onClick={() => setSkillQuery('')}>
                      Clear search
                    </Button>
                  }
                  secondaryAction={
                    <Button
                      size="sm"
                      onClick={() => {
                        setSkillFieldErrors({});
                        setEditingSkill({ title: skillQuery.trim(), slug: '', description: '', promptTemplate: '', badge: 'Custom' });
                      }}
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Create custom skill</span>
                    </Button>
                  }
                />
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {filteredSkills.map((skill) => (
                    <SkillCard
                      key={skill.id}
                      skill={skill}
                      onUse={onUseSkill}
                      onEdit={handleEditSkill}
                      onDelete={onDeleteCustomSkill}
                    />
                  ))}
                </div>
              )}

              <Suspense fallback={<PanelFallback label="Plugins & MCP" />}>
                <PluginsAndMcpPanel onUseSkill={onUseSkill} />
              </Suspense>
            </div>
          ) : section === 'usage' ? (
            <div className="space-y-5">
              <SectionHeading
                title="Usage & Budget"
                subtitle="Live token telemetry, estimated spend, hard session budget guardrails, and cost routing."
              />

              <section className={`${SECTION_BOX_CLS} p-5 space-y-4`}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <div className={LABEL_CLS}>Current Session Spend</div>
                    <div className="text-[26px] font-mono font-semibold text-foreground tabular-nums mt-0.5">
                      {formatUsd(currentCostUsd)}
                      {budgetUsd != null && (
                        <span className="text-[13.5px] font-normal text-muted-foreground">
                          {' '}/ {formatUsd(budgetUsd)} cap
                        </span>
                      )}
                    </div>
                  </div>
                  {budgetUsd != null ? (
                    <span
                      className={`text-xs font-mono font-medium tabular-nums ${
                        budgetPct >= 100
                          ? 'text-signal-error'
                          : budgetPct >= 80
                            ? 'text-signal-warn'
                            : 'text-signal-done'
                      }`}
                    >
                      {budgetPct}% of cap
                    </span>
                  ) : (
                    <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
                      <span>No budget cap set</span>
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => budgetInputRef.current?.focus()}
                      >
                        Set limit
                      </Button>
                    </div>
                  )}
                </div>

                {budgetUsd != null && (
                  <div className="h-2 w-full rounded-full bg-recessed border border-border overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-[width] duration-300 ${
                        budgetPct >= 100
                          ? 'bg-signal-error'
                          : budgetPct >= 80
                            ? 'bg-signal-warn'
                            : 'bg-accent'
                      }`}
                      style={{ width: `${Math.max(2, budgetPct)}%` }}
                    />
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                  {tokenStats.map(([label, value]) => (
                    <div key={label} className="p-3 rounded-lg bg-surface border border-border">
                      <div className="text-[11px] font-mono text-muted-foreground">{label}</div>
                      <div className="text-[15px] font-mono font-medium text-foreground tabular-nums mt-0.5">
                        {formatNumber(value)}
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              <section className={`${SECTION_BOX_CLS} p-5 space-y-3`}>
                <div className="flex items-center gap-2">
                  <ReceiptLedgerIcon className="w-4 h-4 text-accent" aria-hidden="true" />
                  <h2 className="text-[13.5px] font-semibold text-foreground">Hard Budget Cap</h2>
                </div>
                <p className="text-[12.5px] text-muted-foreground">
                  Automatically pause agent runs if estimated session spend reaches your cap. Leave empty for no limit.
                </p>
                <form noValidate onSubmit={handleSaveBudget} className="space-y-2.5 pt-1">
                  <FormField
                    label="Session Limit (USD)"
                    htmlFor="settings-budget-input"
                    hint="Leave empty for unlimited session spend."
                    error={budgetError}
                  >
                    {(binding) => (
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="relative w-44">
                          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[12.5px] font-mono text-muted-foreground z-10 pointer-events-none">
                            $
                          </span>
                          <Input
                            {...binding}
                            ref={budgetInputRef}
                            type="text"
                            inputMode="decimal"
                            value={budgetDraft}
                            onChange={(e) => {
                              const next = e.target.value;
                              setBudgetDraft(next);
                              if (budgetError && validateBudgetCapField(next).valid) {
                                setBudgetError(null);
                              }
                            }}
                            onBlur={() => {
                              const res = validateBudgetCapField(budgetDraft);
                              setBudgetError(res.error);
                            }}
                            placeholder="No cap"
                            data-testid="settings-budget-input"
                            className={`pl-6 font-mono tabular-nums ${
                              budgetError ? 'border-signal-error focus-visible:ring-signal-error' : ''
                            }`}
                          />
                        </div>
                        <Button type="submit" size="sm" disabled={savingBudget || !session || Boolean(budgetError)}>
                          {savingBudget && <Spinner size="xs" />}
                          <span>Save cap</span>
                        </Button>
                        {budgetUsd != null && (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={savingBudget || !session}
                            onClick={() => {
                              setBudgetDraft('');
                              setBudgetError(null);
                              void onSetBudget(null);
                            }}
                          >
                            Clear cap
                          </Button>
                        )}
                      </div>
                    )}
                  </FormField>
                </form>
              </section>

              {byAgentEntries.length > 0 && (
                <section className={`${SECTION_BOX_CLS} p-5 space-y-3`}>
                  <h2 className="text-[13.5px] font-semibold text-foreground">Spend by Council Agent</h2>
                  <div className="divide-y divide-border">
                    {byAgentEntries.map(([agent, stat]) => (
                      <div key={agent} className="py-2 flex items-center justify-between text-[12.5px]">
                        <span className="font-mono text-foreground">{agent}</span>
                        <span className="font-mono text-muted-foreground tabular-nums">
                          {formatNumber(stat.totalTokens ?? stat.tokens)} tok · {formatUsd(stat.costUsd ?? 0)}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              <DisclosurePanel
                title="Advanced Cost & Model Routing"
                subtitle="Configure per-tier fallbacks, budget escalation rules, and model cost caps"
                defaultOpen
                data-testid="usage-cost-routing-disclosure"
              >
                <Suspense fallback={<PanelFallback label="Cost & Routing" />}>
                  <CostRoutingPanel models={models} councilId={session?.id} />
                </Suspense>
              </DisclosurePanel>
            </div>
          ) : section === 'privacy' ? (
            <div className="space-y-5">
              <SectionHeading
                title="Privacy & Air-Gap"
                subtitle="Persist offline Air-Gap enforcement, pin local LAN endpoints, configure pre-egress PII/secret scanning, inspect local data inventory, or wipe a project completely."
              />
              <Suspense fallback={<PanelFallback label="Privacy & Air-Gap" />}>
                <PrivacyPanel
                  session={session}
                  summaries={summaries}
                  onAirGapChanged={onAirGapChanged}
                  onProjectWiped={onProjectWiped}
                />
              </Suspense>
            </div>
          ) : section === 'backups' ? (
            <div className="space-y-5">
              <SectionHeading
                title="Backup & Portability"
                subtitle="Create verified full backups with optional AES-256-GCM encryption, configure scheduled local snapshots, import/export portable project bundles, and sync Obsidian vaults or Overleaf LaTeX archives."
              />
              <Suspense fallback={<PanelFallback label="Backup & Portability" />}>
                <BackupAndSyncPanel session={session} summaries={summaries} />
              </Suspense>
            </div>
          ) : section === 'diagnostics' ? (
            <div className="space-y-5">
              <SectionHeading
                title="System Diagnostics"
                subtitle="Inspect /health liveness, SQLite database versions and WAL sizes, memory telemetry, provider health, cache hit rates, and redacted structured logs."
              />
              <Suspense fallback={<PanelFallback label="Diagnostics" />}>
                <DiagnosticsPanel />
              </Suspense>
            </div>
          ) : (
            <div className="space-y-5">
              <SectionHeading
                title="Connectors & Search"
                subtitle="Connect Zotero libraries, import academic identifiers, and configure live search mesh routing."
              />

              <section className="rounded-xl border border-border bg-surface divide-y divide-border">
                <div className="px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <BridgeIcon className="w-4 h-4 text-accent shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[13.5px] font-medium text-foreground">
                          Zotero, DOI, BibTeX &amp; RIS
                        </span>
                        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                          {libraryDocCount} indexed
                        </span>
                      </div>
                      <p className="text-[12px] text-muted-foreground mt-0.5">
                        Import from local Zotero SQLite, Zotero Web API, DOIs, arXiv, PubMed, or reference files.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button variant="outline" size="xs" onClick={onOpenLibrary}>
                      Browse Library
                    </Button>
                    <Button size="xs" onClick={onOpenImportModal}>
                      Open Importer
                    </Button>
                  </div>
                </div>

                <div className="px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <ApiAppIcon className="w-4 h-4 text-accent shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[13.5px] font-medium text-foreground">
                          Search Mesh Credentials
                        </span>
                        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                          {activeProviderCount} / {providers.length} active
                        </span>
                      </div>
                      <p className="text-[12px] text-muted-foreground mt-0.5">
                        Configure Tavily, Exa, Brave, Semantic Scholar, OpenAlex, and Crossref keys.
                      </p>
                    </div>
                  </div>
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => onChangeSection('providers')}
                    className="shrink-0"
                  >
                    <BrainResearchIcon className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />
                    <span>Manage Keys</span>
                  </Button>
                </div>
              </section>

              {session?.providerPolicy ? (
                <Suspense fallback={<PanelFallback label="Search Mesh & Sandbox" />}>
                  <SearchMeshPanel
                    providers={providers}
                    policy={session.providerPolicy}
                    configuredSearchCount={configuredSearchCount}
                    onUpdatePolicy={onUpdatePolicy}
                  />
                </Suspense>
              ) : (
                <section className={`${SECTION_BOX_CLS} p-5 space-y-3`}>
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-[13.5px] font-semibold text-foreground">Live Search Mesh Status</h2>
                    <span className="text-[11.5px] text-muted-foreground">
                      Open a session to customize per-session routing policy
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {providers.map((p) => {
                      const ready = p.configured || p.builtIn;
                      return (
                        <div
                          key={p.id}
                          className="p-2.5 rounded-lg bg-surface border border-border flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-[12.5px] font-medium text-foreground truncate">{p.name}</div>
                            <div className="text-[11px] font-mono text-muted-foreground truncate">{p.specialty}</div>
                          </div>
                          <span
                            className={`text-xs font-medium shrink-0 ${
                              ready ? 'text-signal-done' : 'text-muted-foreground'
                            }`}
                          >
                            {ready ? 'Ready' : 'Off'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              <Suspense fallback={<PanelFallback label="Plugins & MCP" />}>
                <PluginsAndMcpPanel onUseSkill={onUseSkill} />
              </Suspense>
            </div>
          )}
        </CrossfadePanel>
      </div>
    </div>
  );
});
