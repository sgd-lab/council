import { memo, useMemo, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileCheck2,
  FileText,
  GitBranch,
  Globe,
  KeyRound,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import type {
  CouncilMember,
  CouncilSession,
  LlmProviderId,
  LlmProviderStatus,
  MemberRole,
  ModelCatalogEntry,
  NarratorAttentionItem,
  NarratorWorkstream,
  ProviderKeySummary,
} from '../council/types';
import { formatEffortLabel } from '../council/reasoningSupport';
import { COUNCIL_MOTION } from '../design/motion';
import { AnimatedCounter } from './AnimatedCounter';
import { ChessPieceIcon } from './ChessPieceIcon';
import { LiveOrchestrationGraph } from './LiveOrchestrationGraph';

type ActivityKind =
  | 'delegation'
  | 'thinking'
  | 'search'
  | 'read'
  | 'draft'
  | 'audit'
  | 'handoff_report'
  | 'synthesis'
  | 'error';

interface ActivityEventView {
  id: string;
  timestamp: string;
  agentName: string;
  role: MemberRole;
  model: string;
  kind: ActivityKind;
  status: 'running' | 'done' | 'error';
  title: string;
  detail?: string;
  thoughtText?: string;
  searchQuery?: string;
  provider?: string;
  sources?: Array<{ title: string; url: string; domain: string }>;
  targetAgent?: string;
  sectionSlug?: string;
  wordCount?: number;
  citationCount?: number;
  durationMs?: number;
}

interface OverviewViewProps {
  session: CouncilSession;
  models?: ModelCatalogEntry[];
  llmProviders?: LlmProviderStatus[];
  apiKeys?: ProviderKeySummary[];
  vaultDocumentCount?: number;
  onJumpToSeq: (seq: number) => void;
  onOpenPieceByName: (name: string) => void;
  onOpenSubAgentChat?: (name: string) => void;
  onOpenSources?: () => void;
  onRelayFeedback: (feedback: string, isDefault: boolean) => Promise<void>;
  onOpenSpawnModal?: () => void;
  onRunMonitorTick?: () => Promise<void>;
  onRunPieceTurn?: (name: string) => Promise<void>;
  onSwitchPieceModel?: (name: string, model: string) => Promise<void>;
  onSendDirective?: (text: string, channel: string) => Promise<void>;
  onWakeAllPieces?: () => Promise<void>;
  onRunCitationAudit?: () => Promise<void>;
  onAllocateModels?: () => Promise<void>;
  monitorBusy?: boolean;
  auditBusy?: boolean;
  wakeAllBusy?: boolean;
  allocateBusy?: boolean;
}

type OverviewFilter = 'all' | 'feed' | 'topology' | 'models';

const OVERVIEW_TABS: Array<{ id: OverviewFilter; label: string; icon: typeof Layers }> = [
  { id: 'all', label: 'All', icon: Layers },
  { id: 'feed', label: 'Live Feed', icon: Activity },
  { id: 'topology', label: 'Topology', icon: GitBranch },
  { id: 'models', label: 'Models & Keys', icon: Cpu },
];

const WS_STATE_STYLE: Record<NarratorWorkstream['state'], { label: string; color: string }> = {
  queued: { label: 'Queued', color: 'text-ink-muted' },
  active: { label: 'Active', color: 'text-accent' },
  blocked: { label: 'Blocked', color: 'text-signal-error' },
  review: { label: 'Review', color: 'text-signal-warn' },
  done: { label: 'Done', color: 'text-signal-done' },
  failed: { label: 'Failed', color: 'text-signal-error' },
};

const ATT_SEVERITY_COLOR: Record<NarratorAttentionItem['severity'], string> = {
  high: 'text-signal-error',
  med: 'text-signal-warn',
  low: 'text-ink-muted',
};

const HANDOFF_BADGE: Record<
  'assigned' | 'working' | 'submitted' | 'integrated',
  { label: string; cls: string }
> = {
  assigned: { label: 'Assigned', cls: 'bg-desk text-ink-muted border-hairline' },
  working: { label: 'Working', cls: 'bg-accent-tint text-signal-active border-hairline' },
  submitted: { label: 'Report Sent', cls: 'bg-done-tint text-signal-done border-done-border' },
  integrated: { label: 'Integrated', cls: 'bg-accent-tint text-accent border-hairline' },
};

const PROVIDER_DISPLAY: Record<LlmProviderId, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  custom: 'Custom',
  subq: 'SubQ.AI',
  coarena: 'Coarena.ai',
  crowllm: 'CrowLLM',
};

function shortModelLabel(modelId: string, modelMap: Map<string, ModelCatalogEntry>): string {
  const entry = modelMap.get(modelId);
  if (entry) return (entry.shortLabel || entry.label).replace(/^Coarena\s*·\s*/i, '');
  return modelId.replace(/^(openai|anthropic|openrouter|ollama|lmstudio|custom|subq|coarena|crowllm):/i, '');
}

function inferProviderFromModel(
  modelId: string,
  modelMap: Map<string, ModelCatalogEntry>,
): LlmProviderId {
  const entry = modelMap.get(modelId);
  if (entry?.provider) return entry.provider;
  if (modelId.startsWith('openai:')) return 'openai';
  if (modelId.startsWith('anthropic:')) return 'anthropic';
  if (modelId.startsWith('openrouter:')) return 'openrouter';
  if (modelId.startsWith('ollama:')) return 'ollama';
  if (modelId.startsWith('lmstudio:')) return 'lmstudio';
  if (modelId.startsWith('custom:')) return 'custom';
  if (modelId.startsWith('subq:')) return 'subq';
  if (modelId.startsWith('coarena:')) return 'coarena';
  if (modelId.startsWith('crowllm:')) return 'crowllm';
  return 'gemini';
}

function inferMemberHandoffStatus(
  member: CouncilMember,
  sessionStage: CouncilSession['orchestrationStage'],
): 'assigned' | 'working' | 'submitted' | 'integrated' {
  const explicit = (
    member as { handoffStatus?: 'assigned' | 'working' | 'submitted' | 'integrated' }
  ).handoffStatus;
  if (explicit) return explicit;
  if (member.state === 'working') return 'working';
  if (sessionStage === 'done' && member.turnCount > 0) return 'integrated';
  if (member.turnCount > 0) return 'submitted';
  return 'assigned';
}

function formatDuration(ms?: number): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatTimeShort(iso: string): string {
  if (!iso) return '';
  if (iso.length >= 19 && iso.includes('T')) return iso.slice(11, 19);
  return iso;
}

export const OverviewView = memo(function OverviewView({
  session,
  models = [],
  llmProviders = [],
  apiKeys = [],
  vaultDocumentCount = 0,
  onJumpToSeq,
  onOpenPieceByName,
  onOpenSubAgentChat,
  onOpenSources,
  onRelayFeedback,
  onOpenSpawnModal,
  onRunMonitorTick,
  onRunPieceTurn,
  onSwitchPieceModel,
  onSendDirective,
  onWakeAllPieces,
  onRunCitationAudit,
  onAllocateModels,
  monitorBusy,
  auditBusy,
  wakeAllBusy,
  allocateBusy,
}: OverviewViewProps) {
  const [sectionTab, setSectionTab] = useState<OverviewFilter>('all');
  const [agentFilter, setAgentFilter] = useState<string>('all');
  const [expandedThoughts, setExpandedThoughts] = useState<Record<string, boolean>>({});
  const [expandedHandoffs, setExpandedHandoffs] = useState<Record<string, boolean>>({});
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [feedbackText, setFeedbackText] = useState('');
  const [saveAsDefault, setSaveAsDefault] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);

  const liveMembers = useMemo(
    () => session.members.filter((m) => m.state !== 'killed'),
    [session.members],
  );

  const modelMap = useMemo(() => {
    const map = new Map<string, ModelCatalogEntry>();
    for (const m of models) map.set(m.id, m);
    return map;
  }, [models]);

  const apiKeyById = useMemo(() => {
    const map = new Map<string, ProviderKeySummary>();
    for (const k of apiKeys) map.set(k.id, k);
    return map;
  }, [apiKeys]);

  const activities = useMemo<ActivityEventView[]>(() => {
    const raw = (session as { liveActivities?: ActivityEventView[] }).liveActivities;
    if (Array.isArray(raw) && raw.length > 0) {
      return raw;
    }

    const fallback: ActivityEventView[] = [];
    for (const m of session.members) {
      for (const turn of m.conversation.slice(-6)) {
        const kind: ActivityKind =
          turn.kind === 'thinking'
            ? 'thinking'
            : turn.kind === 'search'
              ? 'search'
              : turn.kind === 'page_read'
                ? 'read'
                : turn.kind === 'audit_check'
                  ? 'audit'
                  : turn.kind === 'handoff'
                    ? 'handoff_report'
                    : turn.kind === 'dispatch'
                      ? 'delegation'
                      : turn.kind === 'error'
                        ? 'error'
                        : m.role === 'coordinator'
                          ? 'synthesis'
                          : 'draft';
        fallback.push({
          id: turn.id,
          timestamp: turn.timestamp,
          agentName: m.name,
          role: m.role,
          model: turn.model || m.model,
          kind,
          status: m.state === 'working' ? 'running' : kind === 'error' ? 'error' : 'done',
          title: turn.title || turn.text.slice(0, 96),
          detail: turn.text,
          thoughtText: turn.thinkingText,
          searchQuery: turn.searchQuery,
          provider: turn.searchProvider,
          sources: turn.searchResults?.map((s) => ({
            title: s.title,
            url: s.url,
            domain: s.domain,
          })),
          targetAgent: turn.handoffTarget,
          durationMs: turn.durationMs,
        });
      }
    }

    if (fallback.length === 0) {
      for (const msg of session.board.slice(-12)) {
        const member = session.members.find((m) => m.name === msg.author);
        fallback.push({
          id: `board-${msg.seq}`,
          timestamp: msg.timestamp,
          agentName: msg.author,
          role: member?.role ?? 'coordinator',
          model: member?.model ?? session.defaultModel,
          kind: msg.author === 'coordinator' ? 'delegation' : 'handoff_report',
          status: 'done',
          title: `#${msg.seq} · #${msg.channel}`,
          detail: msg.text,
        });
      }
    }

    return fallback.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  }, [session]);

  const filteredActivities = useMemo(() => {
    const base =
      agentFilter === 'all'
        ? activities
        : activities.filter(
            (ev) => ev.agentName === agentFilter || ev.targetAgent === agentFilter,
          );
    return [...base].reverse();
  }, [activities, agentFilter]);

  const filterAgents = useMemo(() => {
    const names = new Set<string>();
    const ordered: Array<{ id: string; label: string }> = [{ id: 'all', label: 'All' }];
    for (const m of liveMembers) {
      if (m.role === 'narrator' || m.role === 'monitor') continue;
      if (!names.has(m.name)) {
        names.add(m.name);
        ordered.push({
          id: m.name,
          label: m.name === 'coordinator' ? 'Coordinator' : m.name,
        });
      }
    }
    return ordered;
  }, [liveMembers]);

  const { view } = session;
  const workingCount = liveMembers.filter((m) => m.state === 'working').length;
  const isPipelineLive =
    workingCount > 0 ||
    session.orchestrationStage === 'planning' ||
    session.orchestrationStage === 'researching' ||
    session.orchestrationStage === 'synthesizing' ||
    session.orchestrationStage === 'auditing';
  const liveSearchCount = useMemo(
    () => activities.filter((a) => a.kind === 'search').length,
    [activities],
  );
  const verifiedCitations = useMemo(
    () => session.citations.filter((c) => c.verdict === 'verified').length,
    [session.citations],
  );

  const handleFeedbackSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!feedbackText.trim()) {
      setFeedbackError('Enter a note for the Narrator before submitting.');
      return;
    }
    setFeedbackError(null);
    setSubmitting(true);
    try {
      await onRelayFeedback(feedbackText.trim(), saveAsDefault);
      setFeedbackText('');
      setSaveAsDefault(false);
    } catch (err) {
      setFeedbackError(err instanceof Error ? err.message : 'Unable to relay feedback.');
    } finally {
      setSubmitting(false);
    }
  };

  const showModelsSection = sectionTab === 'all' || sectionTab === 'models';
  const showFeedSection = sectionTab === 'all' || sectionTab === 'feed';
  const showTopologySection = sectionTab === 'all' || sectionTab === 'topology';

  return (
    <div
      data-testid="overview-command-studio"
      className="h-full min-h-0 flex flex-col bg-desk overflow-y-auto"
    >
      <div className="max-w-6xl w-full mx-auto px-4 sm:px-6 py-5 space-y-5">

        <section className="paper-sheet rounded-2xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono uppercase tracking-[0.06em]">
                <span
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border ${
                    isPipelineLive
                      ? 'bg-accent-tint text-signal-active border-hairline'
                      : 'bg-done-tint text-signal-done border-done-border'
                  }`}
                >
                  {isPipelineLive ? (
                    <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <span className="w-1.5 h-1.5 rounded-full bg-signal-done" aria-hidden="true" />
                  )}
                  {isPipelineLive ? `Live · ${workingCount || 1} working` : 'Ready'}
                </span>
                <span className="text-ink-muted">
                  {session.researchMode === 'fast' ? 'Fast Mode' : 'Deep Research'} · Phase{' '}
                  {view.phase.index}/{view.phase.total} · {view.phase.label}
                </span>
              </div>
              <h1 className="font-editorial text-[22px] sm:text-[25px] font-medium tracking-[-0.024em] text-ink leading-tight">
                {view.goal.title}
              </h1>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {onOpenSources && (
                <motion.button
                  type="button"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  onClick={onOpenSources}
                  className="btn-subtle h-8 inline-flex items-center gap-1.5 px-3 text-[11.5px] font-medium rounded-lg"
                >
                  <KeyRound className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                  <span>API Keys &amp; Sources</span>
                  <ArrowUpRight className="w-3 h-3 text-ink-muted" aria-hidden="true" />
                </motion.button>
              )}
              {onAllocateModels && (
                <motion.button
                  type="button"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  onClick={() => void onAllocateModels()}
                  disabled={allocateBusy}
                  className="btn-subtle h-8 inline-flex items-center gap-1.5 px-2.5 text-[11.5px] font-medium rounded-lg disabled:opacity-50"
                >
                  {allocateBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" aria-hidden="true" />
                  ) : (
                    <Cpu className="w-3.5 h-3.5 text-ink" aria-hidden="true" />
                  )}
                  <span>Allocate Models</span>
                </motion.button>
              )}
              {onRunCitationAudit && (
                <motion.button
                  type="button"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  onClick={() => void onRunCitationAudit()}
                  disabled={auditBusy}
                  className="btn-subtle h-8 inline-flex items-center gap-1.5 px-2.5 text-[11.5px] font-medium rounded-lg disabled:opacity-50"
                >
                  {auditBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" aria-hidden="true" />
                  ) : (
                    <ShieldCheck className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
                  )}
                  <span>Audit</span>
                </motion.button>
              )}
              {onWakeAllPieces && (
                <motion.button
                  type="button"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  onClick={() => void onWakeAllPieces()}
                  disabled={wakeAllBusy}
                  className="btn-subtle h-8 inline-flex items-center gap-1.5 px-2.5 text-[11.5px] font-medium rounded-lg disabled:opacity-50"
                >
                  {wakeAllBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" aria-hidden="true" />
                  ) : (
                    <Zap className="w-3.5 h-3.5 text-ink" aria-hidden="true" />
                  )}
                  <span>Wake All</span>
                </motion.button>
              )}
              {onRunMonitorTick && (
                <motion.button
                  type="button"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  onClick={() => void onRunMonitorTick()}
                  disabled={monitorBusy}
                  className="btn-subtle h-8 inline-flex items-center gap-1.5 px-2.5 text-[11.5px] font-medium rounded-lg disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 text-ink-muted ${monitorBusy ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>Check Stall</span>
                </motion.button>
              )}
              {onOpenSpawnModal && (
                <motion.button
                  type="button"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  onClick={onOpenSpawnModal}
                  className="btn-ink h-8 inline-flex items-center gap-1 px-3 text-[11.5px] font-medium rounded-lg"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Spawn Piece</span>
                </motion.button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 pt-3.5 border-t border-hairline">
            <div className="rounded-xl border border-hairline bg-desk px-3 py-2">
              <div className="text-[10px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                Active Pieces
              </div>
              <div className="mt-0.5 font-mono text-[17px] font-semibold text-ink tabular-nums">
                <AnimatedCounter value={liveMembers.length} />
              </div>
            </div>
            <div className="rounded-xl border border-hairline bg-desk px-3 py-2">
              <div className="text-[10px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                Live Searches
              </div>
              <div className="mt-0.5 font-mono text-[17px] font-semibold text-ink tabular-nums">
                <AnimatedCounter value={liveSearchCount} />
              </div>
            </div>
            <div className="rounded-xl border border-hairline bg-desk px-3 py-2">
              <div className="text-[10px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                Grounded Sources
              </div>
              <div className="mt-0.5 flex items-baseline gap-1 font-mono text-[17px] font-semibold text-ink tabular-nums">
                <AnimatedCounter value={session.evidence.length} />
                {vaultDocumentCount > 0 && (
                  <span className="text-[10.5px] font-normal text-ink-muted">
                    +{vaultDocumentCount} vault
                  </span>
                )}
              </div>
            </div>
            <div className="rounded-xl border border-hairline bg-desk px-3 py-2">
              <div className="text-[10px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                Verified Claims
              </div>
              <div className="mt-0.5 flex items-baseline gap-1 font-mono text-[17px] font-semibold text-ink tabular-nums">
                <AnimatedCounter value={verifiedCitations} />
                <span className="text-[11px] font-normal text-ink-muted">
                  / {session.citations.length}
                </span>
              </div>
            </div>
            <div className="rounded-xl border border-hairline bg-desk px-3 py-2 col-span-2 sm:col-span-1">
              <div className="text-[10px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                Manuscript Words
              </div>
              <div className="mt-0.5 font-mono text-[17px] font-semibold text-ink tabular-nums">
                <AnimatedCounter value={session.report?.wordCount ?? 0} />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div
              role="tablist"
              aria-label="Overview sections"
              className="inline-flex items-center p-1 rounded-xl bg-desk border border-hairline overflow-x-auto"
            >
              {OVERVIEW_TABS.map((tab) => {
                const Icon = tab.icon;
                const active = sectionTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`overview-tab-${tab.id}`}
                    onClick={() => setSectionTab(tab.id)}
                    className={`relative inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-[12px] font-medium whitespace-nowrap transition-colors ${
                      active ? 'text-ink' : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="overview-section-tab"
                        transition={COUNCIL_MOTION.springSnappy}
                        className="absolute inset-0 rounded-lg bg-elevated border border-hairline-strong shadow-xs"
                        aria-hidden="true"
                      />
                    )}
                    <Icon className="w-3.5 h-3.5 relative z-10" aria-hidden="true" />
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {showModelsSection && (
          <section
            aria-label="Models, API keys, and piece allocation"
            className="space-y-4"
            data-testid="overview-models-keys-section"
          >

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {(llmProviders.length > 0
                ? llmProviders
                : ([
                    { id: 'subq', name: 'SubQ.AI' },
                    { id: 'coarena', name: 'Coarena.ai' },
                    { id: 'crowllm', name: 'CrowLLM' },
                    { id: 'gemini', name: 'Gemini' },
                  ] as Array<{ id: LlmProviderId; name: string }>).map(
                    (stub) =>
                      ({
                        id: stub.id,
                        name: stub.name,
                        envVar: `${stub.id.toUpperCase()}_API_KEY`,
                        consoleUrl: '',
                        description: '',
                        configured: false,
                        keySource: 'none',
                        maskedKey: null,
                        modelCount: 0,
                        freeModelCount: 0,
                        rpmLimit: 20,
                        rpmUsed: 0,
                        remainingRpm: 20,
                        inFlight: 0,
                        concurrencyLimit: 3,
                        limitSource: 'default',
                        health: 'unconfigured',
                      }) satisfies LlmProviderStatus,
                  )
              ).map((lp) => {
                const keySummary = apiKeyById.get(lp.id);
                const keySource = keySummary?.source ?? lp.keySource;
                const maskedKey = keySummary?.maskedKey ?? lp.maskedKey;
                const rpmPct =
                  lp.rpmLimit > 0 ? Math.min(100, Math.round((lp.rpmUsed / lp.rpmLimit) * 100)) : 0;
                const barCls =
                  rpmPct >= 95
                    ? 'bg-signal-error'
                    : rpmPct >= 75
                      ? 'bg-signal-warn'
                      : 'bg-accent';
                const statusBadge =
                  keySource === 'vault'
                    ? { label: 'Vault', cls: 'bg-done-tint text-signal-done border-done-border' }
                    : keySource === 'env'
                      ? { label: '.env', cls: 'bg-accent-tint text-accent border-hairline' }
                      : { label: 'Add key', cls: 'bg-recessed text-ink-muted border-hairline' };

                return (
                  <button
                    key={lp.id}
                    type="button"
                    onClick={onOpenSources}
                    className="paper-sheet rounded-xl p-4 text-left hover:border-hairline-strong transition-all space-y-2.5 group"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold text-ink group-hover:text-accent transition-colors">
                        {lp.name}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded border font-mono text-[10px] font-medium ${statusBadge.cls}`}
                      >
                        {statusBadge.label}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 font-mono tabular-nums text-[11px] text-ink-muted">
                      <span className="truncate">{maskedKey || 'Not configured'}</span>
                      <span className="shrink-0 text-ink-secondary">{lp.modelCount}m</span>
                    </div>

                    <div className="space-y-1">
                      <div className="h-1.5 w-full rounded-full bg-recessed overflow-hidden border border-hairline">
                        <div className={`h-full rounded-full ${barCls}`} style={{ width: `${rpmPct}%` }} />
                      </div>
                      <div className="flex items-center justify-between font-mono tabular-nums text-[10px] text-ink-faint">
                        <span>
                          {lp.rpmUsed}/{lp.rpmLimit} RPM
                        </span>
                        <span>
                          {lp.inFlight}/{lp.concurrencyLimit} active
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="paper-sheet rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-hairline flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-[13.5px] font-semibold text-ink">
                    Active Piece → Model Allocation Ledger
                  </h2>
                  <p className="text-[11.5px] text-ink-muted mt-0.5">
                    Parent Coordinator and Sub-Agent model assignments, thinking effort, and live report handoff state.
                  </p>
                </div>
                <span className="font-mono tabular-nums text-[11px] text-ink-muted">
                  Default thinking: {formatEffortLabel(session.defaultThinkingLevel || 'AUTO')}
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-[12.5px]">
                  <thead>
                    <tr className="border-b border-hairline bg-desk text-[10.5px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                      <th className="py-2 pl-5 pr-3 font-medium">Piece</th>
                      <th className="py-2 px-3 font-medium">Role</th>
                      <th className="py-2 px-3 font-medium">Assigned Model</th>
                      <th className="py-2 px-3 font-medium">Provider</th>
                      <th className="py-2 pl-3 pr-5 font-medium text-right">Handoff State</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline">
                    {liveMembers.map((member) => {
                      const prov = inferProviderFromModel(member.model, modelMap);
                      const handoff = inferMemberHandoffStatus(member, session.orchestrationStage);
                      const hMeta = HANDOFF_BADGE[handoff];
                      const isWorking = member.state === 'working';
                      return (
                        <tr
                          key={member.name}
                          onClick={() =>
                            onOpenSubAgentChat
                              ? onOpenSubAgentChat(member.name)
                              : onOpenPieceByName(member.name)
                          }
                          className="hover:bg-desk/70 transition-colors cursor-pointer"
                        >
                          <td className="py-2.5 pl-5 pr-3 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <span
                                className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${
                                  isWorking
                                    ? 'radar-ring bg-accent-tint text-signal-active'
                                    : member.name === 'coordinator'
                                      ? 'bg-ink text-paper'
                                      : 'bg-recessed text-ink-secondary'
                                }`}
                              >
                                <ChessPieceIcon piece={member.chessPiece} className="w-3.5 h-3.5" />
                              </span>
                              <span className="font-mono font-semibold text-ink">
                                {member.name}
                              </span>
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-ink-secondary whitespace-nowrap">
                            {member.title}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11.5px] text-ink whitespace-nowrap">
                            {shortModelLabel(member.model, modelMap)}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] whitespace-nowrap">
                            <span
                              className={
                                prov === 'gemini' ? 'text-ink-muted' : 'text-accent font-medium'
                              }
                            >
                              {PROVIDER_DISPLAY[prov]}
                            </span>
                          </td>
                          <td className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border font-mono text-[10.5px] font-medium ${hMeta.cls}`}
                            >
                              {handoff === 'working' && (
                                <Loader2 className="w-2.5 h-2.5 animate-spin" aria-hidden="true" />
                              )}
                              {hMeta.label}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        )}

        {showFeedSection && (
          <section
            aria-label="Live agent activity, thinking, and search inspector"
            data-testid="live-activity-inspector"
            className="paper-sheet rounded-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-hairline space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-[14.5px] font-semibold text-ink">
                    Live Agent Activity, Thinking &amp; Search Inspector
                  </h2>
                  <p className="text-[12px] text-ink-muted mt-0.5">
                    Real-time stream of coordinator delegations, model thought processes, live web &amp; scholarly searches, and sub-agent report handoffs.
                  </p>
                </div>
                <span className="font-mono tabular-nums text-[11px] text-ink-muted">
                  {filteredActivities.length} event{filteredActivities.length === 1 ? '' : 's'}
                </span>
              </div>

              <div
                role="group"
                aria-label="Filter live activity by agent"
                className="flex items-center gap-1 p-1 rounded-xl bg-desk border border-hairline overflow-x-auto"
              >
                {filterAgents.map((ag) => {
                  const active = agentFilter === ag.id;
                  return (
                    <button
                      key={ag.id}
                      type="button"
                      onClick={() => setAgentFilter(ag.id)}
                      className={`relative px-2.5 py-1 rounded-lg font-mono text-[11.5px] whitespace-nowrap shrink-0 transition-colors ${
                        active ? 'text-ink font-semibold' : 'text-ink-muted hover:text-ink'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="overview-agent-filter"
                          transition={COUNCIL_MOTION.springSnappy}
                          className="absolute inset-0 rounded-lg bg-elevated border border-hairline-strong shadow-xs"
                          aria-hidden="true"
                        />
                      )}
                      <span className="relative z-10">{ag.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="divide-y divide-hairline max-h-[540px] overflow-y-auto">
              {filteredActivities.length === 0 ? (
                <div className="px-5 py-10 text-center text-[13px] text-ink-muted">
                  No live activity events recorded for this filter yet.
                </div>
              ) : (
                filteredActivities.map((ev) => {
                  const durLabel = formatDuration(ev.durationMs);
                  const isThoughtExpanded =
                    expandedThoughts[ev.id] ?? (ev.kind === 'thinking' && ev.status === 'running');
                  const isHandoffExpanded = Boolean(expandedHandoffs[ev.id]);

                  const kindBadge: Record<ActivityKind, { label: string; cls: string }> = {
                    delegation: {
                      label: 'Delegation',
                      cls: 'bg-accent-tint text-accent border-hairline',
                    },
                    thinking: {
                      label: 'Thinking',
                      cls: 'bg-desk text-ink border-hairline-strong',
                    },
                    search: {
                      label: 'Search',
                      cls: 'bg-accent-tint text-accent border-hairline',
                    },
                    read: { label: 'Read', cls: 'bg-desk text-ink-secondary border-hairline' },
                    draft: { label: 'Draft', cls: 'bg-desk text-ink-secondary border-hairline' },
                    audit: {
                      label: 'Audit',
                      cls: 'bg-warn-tint text-signal-warn border-warn-border',
                    },
                    handoff_report: {
                      label: 'Report Delivered',
                      cls: 'bg-done-tint text-signal-done border-done-border',
                    },
                    synthesis: {
                      label: 'Synthesis',
                      cls: 'bg-done-tint text-signal-done border-done-border',
                    },
                    error: {
                      label: 'Error',
                      cls: 'bg-error-tint text-signal-error border-error-border',
                    },
                  };

                  const badge = kindBadge[ev.kind] ?? kindBadge.draft;

                  return (
                    <div
                      key={ev.id}
                      className={`px-5 py-3.5 space-y-2 transition-colors ${
                        ev.kind === 'handoff_report'
                          ? 'bg-done-tint/30 hover:bg-done-tint/50'
                          : 'bg-paper hover:bg-desk/50'
                      }`}
                    >

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border font-mono text-[10.5px] font-medium ${badge.cls}`}
                          >
                            {ev.status === 'running' ? (
                              <Loader2 className="w-2.5 h-2.5 animate-spin" aria-hidden="true" />
                            ) : ev.kind === 'thinking' ? (
                              <Brain className="w-2.5 h-2.5" aria-hidden="true" />
                            ) : ev.kind === 'search' ? (
                              <Search className="w-2.5 h-2.5" aria-hidden="true" />
                            ) : ev.kind === 'handoff_report' ? (
                              <FileCheck2 className="w-2.5 h-2.5" aria-hidden="true" />
                            ) : ev.kind === 'synthesis' ? (
                              <Sparkles className="w-2.5 h-2.5" aria-hidden="true" />
                            ) : ev.kind === 'read' ? (
                              <BookOpen className="w-2.5 h-2.5" aria-hidden="true" />
                            ) : (
                              <FileText className="w-2.5 h-2.5" aria-hidden="true" />
                            )}
                            {badge.label}
                          </span>

                          <button
                            type="button"
                            onClick={() => onOpenPieceByName(ev.agentName)}
                            className="font-mono text-[12px] font-semibold text-ink hover:text-accent transition-colors"
                          >
                            {ev.agentName}
                          </button>

                          {ev.targetAgent && (
                            <span className="inline-flex items-center gap-1 font-mono text-[11.5px] text-ink-muted">
                              <ArrowRight className="w-3 h-3" aria-hidden="true" />
                              <button
                                type="button"
                                onClick={() => onOpenPieceByName(ev.targetAgent!)}
                                className="text-ink hover:text-accent transition-colors"
                              >
                                {ev.targetAgent}
                              </button>
                            </span>
                          )}

                          <span className="font-mono text-[10.5px] text-ink-faint">
                            · {shortModelLabel(ev.model, modelMap)}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 font-mono tabular-nums text-[10.5px] text-ink-faint shrink-0">
                          {durLabel && <span>{durLabel}</span>}
                          <span>{formatTimeShort(ev.timestamp)}</span>
                        </div>
                      </div>

                      <div className="text-[13px] font-medium text-ink leading-snug">
                        {ev.title}
                      </div>

                      {ev.searchQuery && (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-desk px-2.5 py-1 font-mono text-[11.5px] text-ink">
                            <Search className="w-3 h-3 text-accent shrink-0" aria-hidden="true" />
                            <span>{ev.searchQuery}</span>
                          </span>
                          {ev.provider && (
                            <span className="px-2 py-0.5 rounded border border-hairline bg-recessed font-mono text-[10.5px] text-ink-secondary">
                              {ev.provider}
                            </span>
                          )}
                        </div>
                      )}

                      {ev.sources && ev.sources.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {ev.sources.slice(0, 5).map((src, idx) => (
                            <a
                              key={`${ev.id}-s-${idx}`}
                              href={src.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={src.title}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-desk hover:bg-paper hover:border-hairline-strong px-2 py-1 text-[11px] text-ink-secondary hover:text-accent transition-colors max-w-[260px]"
                            >
                              <Globe className="w-3 h-3 shrink-0 text-ink-muted" aria-hidden="true" />
                              <span className="font-mono text-[10.5px] font-medium text-ink shrink-0">
                                {src.domain}
                              </span>
                              <span className="truncate text-ink-muted">{src.title}</span>
                            </a>
                          ))}
                        </div>
                      )}

                      {(ev.kind === 'thinking' || ev.thoughtText) && (
                        <div className="rounded-xl border border-hairline bg-desk overflow-hidden">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedThoughts((prev) => ({
                                ...prev,
                                [ev.id]: !isThoughtExpanded,
                              }))
                            }
                            aria-expanded={isThoughtExpanded}
                            className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-[11.5px] hover:bg-recessed/60 transition-colors"
                          >
                            <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                              {ev.status === 'running' ? (
                                <span className="w-2 h-2 rounded-full bg-signal-active radar-ring" />
                              ) : (
                                <Brain className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                              )}
                              <span>
                                {ev.status === 'running'
                                  ? 'Thinking…'
                                  : durLabel
                                    ? `Thought for ${durLabel}`
                                    : 'Thought process'}
                              </span>
                            </span>
                            {isThoughtExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                            )}
                          </button>

                          <AnimatePresence initial={false}>
                            {isThoughtExpanded && (
                              <motion.div
                                initial={{ opacity: 0, height: 0 }}
                                animate={{ opacity: 1, height: 'auto' }}
                                exit={{ opacity: 0, height: 0 }}
                                transition={COUNCIL_MOTION.springDrawer}
                                className="overflow-hidden border-t border-hairline"
                              >
                                <div className="px-3.5 py-2.5 text-[12px] text-ink-secondary leading-relaxed whitespace-pre-wrap bg-paper/70">
                                  {ev.thoughtText || ev.detail || 'Reasoning in progress…'}
                                </div>
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      )}

                      {ev.kind === 'handoff_report' && (
                        <div className="rounded-xl border border-done-border bg-paper px-3.5 py-2.5 space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums text-[11px] text-ink-secondary">
                              <CheckCircle2
                                className="w-3.5 h-3.5 text-signal-done shrink-0"
                                aria-hidden="true"
                              />
                              {ev.sectionSlug && (
                                <span className="text-ink font-medium">{ev.sectionSlug}</span>
                              )}
                              {typeof ev.wordCount === 'number' && (
                                <span>{ev.wordCount.toLocaleString()} words</span>
                              )}
                              {typeof ev.citationCount === 'number' && (
                                <span>{ev.citationCount} citations</span>
                              )}
                            </div>
                            {ev.detail && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedHandoffs((prev) => ({
                                    ...prev,
                                    [ev.id]: !isHandoffExpanded,
                                  }))
                                }
                                className="font-mono text-[10.5px] text-accent hover:underline"
                              >
                                {isHandoffExpanded ? 'Hide summary' : 'Inspect handoff'}
                              </button>
                            )}
                          </div>
                          {ev.detail && (
                            <p
                              className={`text-[12px] text-ink-secondary leading-relaxed ${
                                isHandoffExpanded ? 'whitespace-pre-wrap' : 'line-clamp-2'
                              }`}
                            >
                              {ev.detail}
                            </p>
                          )}
                        </div>
                      )}

                      {ev.detail &&
                        ev.kind !== 'thinking' &&
                        ev.kind !== 'handoff_report' && (
                          <p className="text-[12px] text-ink-secondary leading-relaxed line-clamp-3">
                            {ev.detail}
                          </p>
                        )}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        )}

        {showTopologySection && (
          <div className="space-y-5">
            <LiveOrchestrationGraph
              session={session}
              models={models}
              onOpenPieceByName={onOpenPieceByName}
              onFilterAgentFeed={(name) => setAgentFilter(name)}
              onJumpToSeq={onJumpToSeq}
              onOpenSpawnModal={onOpenSpawnModal}
              onRunMonitorTick={onRunMonitorTick}
              onRunPieceTurn={onRunPieceTurn}
              onSwitchPieceModel={onSwitchPieceModel}
              onSendDirective={onSendDirective}
              onWakeAllPieces={onWakeAllPieces}
              onRunCitationAudit={onRunCitationAudit}
              monitorBusy={monitorBusy}
              auditBusy={auditBusy}
              wakeAllBusy={wakeAllBusy}
            />

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <section className="paper-sheet rounded-2xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-hairline flex items-baseline justify-between">
                  <h2 className="text-[13.5px] font-semibold text-ink">Active Workstreams</h2>
                  <span className="text-[11px] font-mono tabular-nums text-ink-muted">
                    {view.workstreams.length} tracks
                  </span>
                </div>
                <div className="divide-y divide-hairline">
                  {view.workstreams.length === 0 ? (
                    <div className="p-5 text-[12.5px] text-ink-muted">
                      No workstreams recorded yet.
                    </div>
                  ) : (
                    view.workstreams.map((ws) => {
                      const st = WS_STATE_STYLE[ws.state];
                      return (
                        <div key={ws.id} className="px-5 py-3 flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-[13px] font-medium text-ink truncate">
                                {ws.short?.title || ws.title}
                              </span>
                              {ws.owners[0] && (
                                <button
                                  type="button"
                                  onClick={() => onOpenPieceByName(ws.owners[0])}
                                  className="font-mono text-[11px] text-accent hover:underline whitespace-nowrap"
                                >
                                  {ws.owners[0]}
                                </button>
                              )}
                            </div>
                            <p className="text-[12px] text-ink-muted mt-0.5">
                              {ws.short?.line || ws.note}
                            </p>
                          </div>
                          <div className="flex items-center gap-2 font-mono tabular-nums text-[11px] shrink-0">
                            {ws.progress && (
                              <span className="text-ink-faint">
                                {ws.progress.done}/{ws.progress.total}
                              </span>
                            )}
                            <span className={`font-medium ${st.color}`}>{st.label}</span>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

              <section
                aria-labelledby="attention-heading"
                className="paper-sheet rounded-2xl overflow-hidden"
              >
                <div className="px-5 py-3.5 border-b border-hairline flex items-baseline justify-between">
                  <h2 id="attention-heading" className="text-[13.5px] font-semibold text-ink">
                    Attention Queue
                  </h2>
                  <span className="text-[11px] font-mono tabular-nums text-ink-muted">
                    {view.attention.length} open
                  </span>
                </div>
                <div className="divide-y divide-hairline">
                  {view.attention.length === 0 ? (
                    <div className="p-5 text-[12.5px] text-ink-muted flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-signal-done" aria-hidden="true" />
                      <span>All active tracks nominal — no open flags.</span>
                    </div>
                  ) : (
                    view.attention.map((item) => (
                      <div
                        key={item.id}
                        className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2 text-[11px] font-mono">
                            <AlertTriangle
                              className={`w-3 h-3 shrink-0 ${ATT_SEVERITY_COLOR[item.severity]}`}
                              aria-hidden="true"
                            />
                            <span className={`font-semibold ${ATT_SEVERITY_COLOR[item.severity]}`}>
                              {item.severity} · {item.kind}
                            </span>
                          </div>
                          <div className="text-[13px] font-medium text-ink">
                            {item.short?.title || item.title}
                          </div>
                          <p className="text-[12px] text-ink-secondary">{item.why}</p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {item.actions.map((act, idx) => (
                            <button
                              key={`${item.id}-act-${idx}`}
                              type="button"
                              onClick={() => {
                                if (act.type === 'board_post') {
                                  onJumpToSeq(Number(act.target));
                                } else if (act.type === 'open_conv') {
                                  onOpenPieceByName(String(act.target));
                                }
                              }}
                              className="btn-subtle inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg whitespace-nowrap shrink-0"
                            >
                              {act.label}
                              <ArrowUpRight className="w-3 h-3 text-ink-muted" aria-hidden="true" />
                            </button>
                          ))}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>
            </div>

            <section className="paper-sheet rounded-2xl overflow-hidden">
              <button
                type="button"
                aria-expanded={prefsOpen}
                onClick={() => setPrefsOpen((v) => !v)}
                className="w-full px-5 py-3.5 flex items-center justify-between gap-2 text-left hover:bg-desk/60 transition-colors"
              >
                <span className="text-[13px] font-semibold text-ink">
                  Narrator Overview Preferences (prefs.md)
                </span>
                <span className="inline-flex items-center gap-2 text-[11px] font-mono text-ink-muted">
                  <span>
                    {session.prefs.length} rule{session.prefs.length === 1 ? '' : 's'}
                  </span>
                  {prefsOpen ? (
                    <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                </span>
              </button>

              <AnimatePresence initial={false}>
                {prefsOpen && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.16 }}
                    className="overflow-hidden border-t border-hairline"
                  >
                    <div className="px-5 py-4 space-y-3">
                      <form onSubmit={handleFeedbackSubmit} className="space-y-2.5">
                        <div className="flex flex-col sm:flex-row gap-2">
                          <label htmlFor="narrator-feedback-input" className="sr-only">
                            Overview feedback for Narrator
                          </label>
                          <input
                            id="narrator-feedback-input"
                            type="text"
                            value={feedbackText}
                            onChange={(e) => setFeedbackText(e.target.value)}
                            placeholder="e.g. Surface SMR scope risks first and highlight provider names"
                            className="flex-1 bg-desk focus:bg-paper border border-hairline focus:border-accent rounded-lg px-3 py-1.5 text-[12.5px] text-ink placeholder:text-ink-faint focus:outline-none transition-colors"
                          />
                          <button
                            type="submit"
                            disabled={submitting}
                            className="btn-ink inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 text-[12px] font-medium rounded-lg disabled:opacity-50 whitespace-nowrap shrink-0"
                          >
                            <Send className="w-3 h-3" aria-hidden="true" />
                            {submitting ? 'Relaying…' : 'Relay'}
                          </button>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="inline-flex items-center gap-2 text-[11.5px] text-ink-secondary cursor-pointer">
                            <input
                              type="checkbox"
                              checked={saveAsDefault}
                              onChange={(e) => setSaveAsDefault(e.target.checked)}
                              className="rounded border-hairline-strong accent-accent"
                            />
                            Apply as default across all councils
                          </label>
                          {feedbackError && (
                            <span className="text-[11.5px] text-signal-error" role="alert">
                              {feedbackError}
                            </span>
                          )}
                        </div>
                      </form>
                      {session.prefs.length > 0 && (
                        <ul className="pt-2 border-t border-hairline space-y-1 text-[11.5px] font-mono text-ink-secondary">
                          {session.prefs.map((rule, idx) => (
                            <li key={idx}>- {rule}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </section>
          </div>
        )}
      </div>
    </div>
  );
});
