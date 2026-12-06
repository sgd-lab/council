import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUp,
  ArrowUpRight,
  Brain,
  Check,
  ChevronDown,
  Compass,
  Copy,
  FileText,
  GitBranch,
  Globe,
  Loader2,
  Paperclip,
  Pencil,
  Plus,
  RotateCw,
  Search,
  SlidersHorizontal,
  Square,
  X,
  Zap,
} from 'lucide-react';
import type {
  ChatMessage,
  CouncilMember,
  CouncilSession,
  CouncilSummary,
  ModelCatalogEntry,
  ProviderRoutingMode,
  ResearchMode,
  ThinkingLevelOption,
} from '../council/types';
import { RESEARCH_MODE_PROFILES } from '../council/researchMode';
import { VAULT_ACCEPT_ATTRIBUTE } from '../council/ragCore';
import {
  formatEffortLabel,
  resolveComposerReasoningState,
  type ReasoningSupport,
} from '../council/reasoningSupport';
import { COUNCIL_MOTION } from '../design/motion';
import { ChessPieceIcon } from './ChessPieceIcon';
import { CustomSelect, type SelectOption } from './CustomSelect';

interface ChatPaneProps {
  session: CouncilSession | null;
  isDraftNewChat: boolean;
  summaries: CouncilSummary[];
  models: ModelCatalogEntry[];
  totalModelCount?: number;
  selectedModel: string;
  selectedThinking: ThinkingLevelOption;
  selectedProvider: ProviderRoutingMode;
  researchMode: ResearchMode;
  submitting: boolean;
  onChangeModel: (model: string) => void;
  onChangeThinking: (level: ThinkingLevelOption) => void;
  onChangeProvider: (provider: ProviderRoutingMode) => void;
  onChangeResearchMode: (mode: ResearchMode) => void;
  onSelectSession: (id: string) => void;
  onStartNewChat: () => void;
  onSendPrompt: (prompt: string) => Promise<void>;
  onStopRun: () => Promise<void>;
  onEditMessage: (messageId: string, prompt: string) => Promise<void>;
  onRetryMessage: (messageId: string) => Promise<void>;
  onOpenReport: () => void;
  onOpenOverview?: () => void;
  onOpenSubAgentChat?: (agentName: string) => void;
  onOpenBoard: () => void;
  onOpenModelSettings: () => void;
  vaultDocumentCount?: number;
  vaultUploading?: boolean;
  onUploadVaultFiles?: (files: File[]) => Promise<void>;
  onOpenVault?: () => void;
}

const STARTER_PROMPTS = [
  {
    index: '01',
    label: 'Energy & Nuclear SMRs',
    prompt:
      'Compare 2026–2030 hyperscale AI power demand, transmission queue bottlenecks, flexible compute load shifting, and commercial SMR timelines across North America and Europe.',
  },
  {
    index: '02',
    label: 'Solid-State Batteries',
    prompt:
      'Investigate 2026 commercial solid-state EV battery manufacturing readiness across Toyota, QuantumScape, and CATL, covering cathode chemistry, pack $/kWh economics, and 2027–2030 supply chain risks.',
  },
  {
    index: '03',
    label: 'Autonomous Logistics',
    prompt:
      'Analyze 2026 autonomous freight trucking and warehouse robotics deployment: regulatory approvals, unit economics per mile, sensor stack trade-offs, and labor market effects.',
  },
];

const PROVIDER_SHORT_LABEL: Record<string, string> = {
  gemini: 'Gemini',
  subq: 'SubQ',
  coarena: 'Coarena',
  crowllm: 'CrowLLM',
};

function formatModelBadge(modelId?: string | null): string {
  if (!modelId) return 'Default';
  const raw = modelId.trim();
  const colonIdx = raw.indexOf(':');
  if (colonIdx > 0) {
    const prov = raw.slice(0, colonIdx).toLowerCase();
    const rest = raw.slice(colonIdx + 1);
    const shortName = rest.includes('/') ? rest.slice(rest.lastIndexOf('/') + 1) : rest;
    const provLabel = PROVIDER_SHORT_LABEL[prov] ?? prov;
    return `${provLabel} · ${shortName}`;
  }
  if (/^gemini-/i.test(raw)) {
    return raw
      .replace(/^gemini-/i, 'Gemini ')
      .replace(/-preview$/i, '')
      .replace(/-/g, ' ')
      .replace(/\b([a-z])/g, (m) => m.toUpperCase());
  }
  return raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw;
}

function formatReasoningTag(support?: ReasoningSupport): string | null {
  if (!support || !support.supported || support.mode === 'none') return null;
  if (support.mode === 'fixed') return 'Fixed thinking';
  if (support.mode === 'toggle') return 'Thinking toggle';
  if (support.mode === 'effort' && support.levels.length > 0) {
    return `Effort: ${support.levels.map(formatEffortLabel).join(' / ')}`;
  }
  return 'Reasoning';
}

const PROVIDER_OPTIONS: Array<SelectOption<ProviderRoutingMode>> = [
  {
    value: 'auto',
    label: 'Auto Research Mesh',
    description: 'Routes web & scholarly queries across active engines',
  },
  { value: 'google_search', label: 'Google Search', description: 'Built-in live search grounding' },
  {
    value: 'context_dev',
    label: 'Context.dev (Keyless)',
    description: 'Zero-key live web search & Markdown scraper',
  },
  { value: 'openalex', label: 'OpenAlex Scholar', description: 'Free 250M+ works, DOIs & citation graph' },
  { value: 'arxiv', label: 'arXiv Preprints', description: 'Free physics, math, CS & quant-bio preprints' },
  { value: 'pubmed', label: 'PubMed / NCBI', description: 'Free biomedical & clinical peer-reviewed index' },
  { value: 'crossref', label: 'Crossref Registry', description: 'Free DOI verification & retraction registry' },
  { value: 'tavily', label: 'Tavily Research', description: 'Structured multi-source synthesis' },
  { value: 'perplexity', label: 'Perplexity Search', description: 'Citation-ranked web search & Sonar' },
  { value: 'xai', label: 'xAI Live Search', description: 'Real-time breaking web & X intelligence' },
  { value: 'tinyfish', label: 'TinyFish Agent', description: 'Deep web page extraction & tracking' },
  { value: 'brave', label: 'Brave Search', description: 'Independent web index' },
  { value: 'exa', label: 'Exa Neural', description: 'Semantic academic & technical discovery' },
  { value: 'firecrawl', label: 'Firecrawl', description: 'Full-document Markdown retrieval' },
];

function renderInlineChatProse(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={i} className="font-semibold text-ink">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={i}
          className="font-mono text-[12px] bg-recessed text-ink px-1.5 py-0.5 rounded"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return (
        <em key={i} className="italic text-ink-secondary">
          {part.slice(1, -1)}
        </em>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

interface LiveActivityLike {
  id: string;
  timestamp: string;
  agentName: string;
  role: string;
  model: string;
  kind:
    | 'delegation'
    | 'thinking'
    | 'search'
    | 'read'
    | 'draft'
    | 'audit'
    | 'handoff_report'
    | 'synthesis'
    | 'error';
  status: 'running' | 'done' | 'error';
  title: string;
  detail?: string;
  thoughtText?: string;
  searchQuery?: string;
  provider?: string;
  sources?: Array<{ title: string; url: string; domain: string }>;
  targetAgent?: string;
  wordCount?: number;
  citationCount?: number;
  durationMs?: number;
}

const LiveCouncilActivityDrawer = memo(function LiveCouncilActivityDrawer({
  activities,
  members,
  isRunning,
  onOpenOverview,
  onOpenSubAgentChat,
}: {
  activities: LiveActivityLike[];
  members: CouncilMember[];
  isRunning: boolean;
  onOpenOverview?: () => void;
  onOpenSubAgentChat?: (agentName: string) => void;
}) {
  const [expanded, setExpanded] = useState(isRunning);
  const [expandedThoughtIds, setExpandedThoughtIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (isRunning) setExpanded(true);
  }, [isRunning]);

  const liveRoster = useMemo(
    () =>
      members.filter(
        (m) => m.state !== 'killed' && m.role !== 'narrator' && m.role !== 'monitor',
      ),
    [members],
  );

  if (activities.length === 0 && liveRoster.length === 0) return null;

  const recent = activities.slice(-10);
  const runningCount = activities.filter((a) => a.status === 'running').length;
  const searchCount = activities.filter((a) => a.kind === 'search').length;
  const thoughtCount = activities.filter((a) => a.kind === 'thinking').length;

  return (
    <div
      data-testid="chat-live-activity-drawer"
      className="mt-2.5 rounded-xl border border-hairline bg-desk overflow-hidden"
    >
      <div className="px-3.5 py-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="flex items-center gap-2 min-w-0 flex-1 text-left"
        >
          <ChevronDown
            className={`w-3.5 h-3.5 text-ink-muted shrink-0 transition-transform duration-150 ${
              expanded ? 'rotate-0' : '-rotate-90'
            }`}
            aria-hidden="true"
          />
          {isRunning || runningCount > 0 ? (
            <Loader2 className="w-3.5 h-3.5 text-accent animate-spin shrink-0" aria-hidden="true" />
          ) : (
            <Brain className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
          )}
          <span className="text-[12px] font-medium text-ink truncate">
            Council Activity — Thinking &amp; Searching
          </span>
          <span className="font-mono tabular-nums text-[10.5px] text-ink-muted shrink-0">
            {thoughtCount > 0 ? `${thoughtCount} thought` : ''}
            {thoughtCount > 0 && searchCount > 0 ? ' · ' : ''}
            {searchCount > 0 ? `${searchCount} search` : ''}
          </span>
        </button>

        {onOpenOverview && (
          <button
            type="button"
            onClick={onOpenOverview}
            className="inline-flex items-center gap-0.5 text-[11px] font-medium text-accent hover:underline shrink-0"
          >
            <span>Open Overview</span>
            <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
          </button>
        )}
      </div>

      {liveRoster.length > 0 && (
        <div
          data-testid="chat-subagent-roster-strip"
          className="px-3.5 py-2 border-t border-hairline bg-paper/60 flex flex-wrap items-center gap-1.5"
        >
          {liveRoster.map((m) => {
            const isWorking = m.state === 'working';
            const dotClass = isWorking
              ? 'bg-signal-active'
              : m.handoffStatus === 'submitted' || m.handoffStatus === 'integrated' || m.turnCount > 0
                ? 'bg-signal-done'
                : 'bg-ink-faint';
            return (
              <button
                key={m.name}
                type="button"
                onClick={() => onOpenSubAgentChat?.(m.name)}
                data-testid={`chat-subagent-chip-${m.name}`}
                title={`Open ${m.name} chat (${m.model})`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-desk hover:bg-paper hover:border-hairline-strong px-2 py-1 text-[11px] transition-colors max-w-full"
              >
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} aria-hidden="true" />
                <ChessPieceIcon piece={m.chessPiece} className="w-3 h-3 text-ink-secondary shrink-0" />
                <span className="font-mono font-semibold text-ink shrink-0">{m.name}</span>
                <span className="text-ink-faint" aria-hidden="true">·</span>
                <span className="font-mono text-[10.5px] text-accent truncate max-w-[145px]">
                  {formatModelBadge(m.model)}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <AnimatePresence initial={false}>
        {expanded && recent.length > 0 && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={COUNCIL_MOTION.springDrawer}
            className="overflow-hidden border-t border-hairline bg-paper/70"
          >
            <div className="px-3.5 py-2.5 space-y-2 max-h-72 overflow-y-auto">
              {recent.map((ev) => {
                const isThoughtOpen = Boolean(expandedThoughtIds[ev.id]);
                const durSec =
                  typeof ev.durationMs === 'number' && ev.durationMs > 0
                    ? `${(ev.durationMs / 1000).toFixed(1)}s`
                    : null;

                return (
                  <div
                    key={ev.id}
                    className="rounded-lg border border-hairline bg-paper px-3 py-2 space-y-1 text-[11.5px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {ev.status === 'running' ? (
                          <Loader2
                            className="w-3 h-3 animate-spin text-signal-active shrink-0"
                            aria-hidden="true"
                          />
                        ) : ev.kind === 'search' ? (
                          <Search className="w-3 h-3 text-accent shrink-0" aria-hidden="true" />
                        ) : ev.kind === 'thinking' ? (
                          <Brain className="w-3 h-3 text-accent shrink-0" aria-hidden="true" />
                        ) : (
                          <GitBranch className="w-3 h-3 text-ink-muted shrink-0" aria-hidden="true" />
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenSubAgentChat?.(ev.agentName)}
                          className="font-mono font-semibold text-ink hover:text-accent hover:underline truncate"
                        >
                          {ev.agentName}
                        </button>
                        {ev.targetAgent && (
                          <button
                            type="button"
                            onClick={() => onOpenSubAgentChat?.(ev.targetAgent!)}
                            className="font-mono text-ink-muted hover:text-accent hover:underline truncate"
                          >
                            → {ev.targetAgent}
                          </button>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {ev.model && (
                          <span
                            data-testid="activity-model-badge"
                            title={ev.model}
                            className="inline-flex items-center rounded border border-hairline bg-desk px-1.5 py-0.5 font-mono text-[10px] font-medium text-ink-secondary max-w-[165px] truncate"
                          >
                            {formatModelBadge(ev.model)}
                          </span>
                        )}
                        <span className="font-mono tabular-nums text-[10.5px] text-ink-faint shrink-0">
                          {ev.status === 'running' ? 'live' : durSec ?? ev.kind.replace('_', ' ')}
                        </span>
                      </div>
                    </div>

                    <div className="text-ink-secondary leading-snug">{ev.title}</div>

                    {ev.searchQuery && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <span className="inline-flex items-center gap-1 rounded bg-desk border border-hairline px-2 py-0.5 font-mono text-[10.5px] text-ink">
                          <Search className="w-2.5 h-2.5 text-ink-muted" aria-hidden="true" />
                          {ev.searchQuery}
                        </span>
                        {ev.provider && (
                          <span className="font-mono text-[10px] text-ink-muted">
                            via {ev.provider}
                          </span>
                        )}
                      </div>
                    )}

                    {ev.sources && ev.sources.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        {ev.sources.slice(0, 3).map((src, idx) => (
                          <a
                            key={`${ev.id}-src-${idx}`}
                            href={src.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded border border-hairline bg-desk px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary hover:text-accent hover:border-hairline-strong transition-colors max-w-[180px] truncate"
                          >
                            <Globe className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">{src.domain}</span>
                          </a>
                        ))}
                      </div>
                    )}

                    {ev.thoughtText && (
                      <div className="pt-0.5">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedThoughtIds((prev) => ({
                              ...prev,
                              [ev.id]: !prev[ev.id],
                            }))
                          }
                          className="font-mono text-[10.5px] text-accent hover:underline"
                        >
                          {isThoughtOpen
                            ? 'Hide thought process'
                            : durSec
                              ? `Thought for ${durSec} · Inspect`
                              : 'Inspect thought process'}
                        </button>
                        {isThoughtOpen && (
                          <p className="mt-1 rounded-md border border-hairline bg-desk px-2.5 py-2 text-[11.5px] text-ink-secondary leading-relaxed whitespace-pre-wrap">
                            {ev.thoughtText}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

const TopicPlanCard = memo(function TopicPlanCard({ msg }: { msg: ChatMessage }) {
  const [expanded, setExpanded] = useState(msg.stage !== 'done' && msg.stage !== 'stopped');
  const plan = msg.topicPlan;
  if (!plan && !msg.thinkingSummary) return null;

  const isRunning =
    msg.stage === 'planning' ||
    msg.stage === 'researching' ||
    msg.stage === 'synthesizing' ||
    msg.stage === 'auditing';

  return (
    <div className="mt-3 rounded-xl border border-hairline bg-desk overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-recessed/70 transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          <ChevronDown
            className={`w-3.5 h-3.5 text-ink-muted shrink-0 transition-transform duration-150 ${
              expanded ? 'rotate-0' : '-rotate-90'
            }`}
            aria-hidden="true"
          />
          <span className="text-[12px] font-medium text-ink truncate">
            {isRunning
              ? msg.stage === 'planning'
                ? 'Designing anchored research tracks'
                : msg.stage === 'researching'
                  ? 'Council scouts exploring & synthesizing sub-topics'
                  : msg.stage === 'synthesizing'
                    ? 'Compiling report & grounded visuals'
                    : 'Adversarially auditing inline citations'
              : msg.stage === 'stopped'
                ? `Run stopped · ${plan?.branches.length ?? 0} tracks planned`
                : `Research architecture · ${plan?.branches.length ?? 0} tracks explored`}
          </span>
        </div>
        {isRunning && <Loader2 className="w-3.5 h-3.5 text-accent animate-spin shrink-0" />}
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={COUNCIL_MOTION.springDrawer}
            className="overflow-hidden"
          >
            <div className="px-4 pb-3.5 pt-2.5 border-t border-hairline space-y-3 text-[12.5px]">
              {msg.thinkingSummary && (
                <p className="text-ink-secondary leading-relaxed">{msg.thinkingSummary}</p>
              )}

              {plan?.mainThesis && (
                <div className="py-2.5 border-y border-hairline space-y-0.5">
                  <div className="text-[11px] font-medium text-ink-muted">Main Thesis Anchor</div>
                  <div className="font-editorial text-[13.5px] text-ink leading-snug">
                    {plan.mainThesis}
                  </div>
                </div>
              )}

              {plan && plan.branches.length > 0 && (
                <ol className="divide-y divide-hairline">
                  {plan.branches.map((branch, idx) => (
                    <li key={branch.id} className="py-2.5 first:pt-0 last:pb-0 space-y-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="font-medium text-ink">
                          <span className="font-mono text-[11px] text-ink-faint mr-1.5 tabular-nums">
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          {branch.topic}
                        </span>
                        <span
                          className={`text-[11px] font-mono tabular-nums shrink-0 ${
                            branch.status === 'synthesized'
                              ? 'text-signal-done'
                              : branch.status === 'researching'
                                ? 'text-accent'
                                : 'text-ink-muted'
                          }`}
                        >
                          {branch.totalRounds && branch.totalRounds > 1
                            ? `R${branch.roundsCompleted ?? 0}/${branch.totalRounds} · `
                            : ''}
                          {branch.status === 'synthesized'
                            ? 'Done'
                            : branch.status === 'researching'
                              ? 'Active'
                              : 'Queued'}
                        </span>
                      </div>
                      <div className="text-[11.5px] text-ink-muted pl-5">
                        {branch.subtopics.join(' · ')}
                      </div>
                      {branch.researchQuestions && branch.researchQuestions.length > 0 && (
                        <ul className="pl-5 pt-1 space-y-0.5 text-[11.5px] text-ink-secondary">
                          {branch.researchQuestions.map((question, qIdx) => (
                            <li key={qIdx} className="leading-snug flex items-baseline gap-1.5">
                              <span className="font-mono text-[10px] text-ink-faint shrink-0 tabular-nums">
                                Q{qIdx + 1}
                              </span>
                              <span>{question}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

export const ChatPane = memo(function ChatPane({
  session,
  isDraftNewChat,
  summaries,
  models,
  totalModelCount,
  selectedModel,
  selectedThinking,
  selectedProvider,
  researchMode,
  submitting,
  onChangeModel,
  onChangeThinking,
  onChangeProvider,
  onChangeResearchMode,
  onSelectSession,
  onStartNewChat,
  onSendPrompt,
  onStopRun,
  onEditMessage,
  onRetryMessage,
  onOpenReport,
  onOpenOverview,
  onOpenSubAgentChat,
  onOpenBoard,
  onOpenModelSettings,
  vaultDocumentCount = 0,
  vaultUploading = false,
  onUploadVaultFiles,
  onOpenVault,
}: ChatPaneProps) {
  const [draft, setDraft] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [showSearchSettings, setShowSearchSettings] = useState(false);

  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  const feedEndRef = useRef<HTMLDivElement>(null);
  const chatFileInputRef = useRef<HTMLInputElement>(null);

  const modelsById = useMemo(() => new Map(models.map((m) => [m.id, m])), [models]);
  const activeModelObj = modelsById.get(selectedModel);
  const reasoningState = useMemo(
    () => resolveComposerReasoningState(activeModelObj?.reasoningSupport, selectedThinking),
    [activeModelObj?.reasoningSupport, selectedThinking],
  );
  const messages = isDraftNewChat || !session ? [] : session.chat;
  const isOrchestrating =
    !isDraftNewChat &&
    session !== null &&
    (session.orchestrationStage === 'planning' ||
      session.orchestrationStage === 'researching' ||
      session.orchestrationStage === 'synthesizing' ||
      session.orchestrationStage === 'auditing');

  useEffect(() => {
    if (!isOrchestrating) {
      setElapsedSec(0);
      return;
    }
    const started = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isOrchestrating, session?.id]);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
  }, [messages.length, session?.orchestrationStage]);

  useEffect(() => {
    setFormError(null);
    setEditingMsgId(null);
    setEditDraft('');
  }, [session?.id, isDraftNewChat]);

  useEffect(() => {
    if (activeModelObj?.reasoningSupport && reasoningState.resetNeeded) {
      onChangeThinking('AUTO');
    }
  }, [activeModelObj?.id, activeModelObj?.reasoningSupport, reasoningState.resetNeeded, onChangeThinking]);

  const sessionOptions = useMemo<Array<SelectOption<string>>>(() => {
    const base: Array<SelectOption<string>> = [
      {
        value: '__new__',
        label: 'New Research Chat',
        description: 'Start a fresh multi-topic inquiry',
      },
    ];
    for (const s of summaries) {
      base.push({
        value: s.id,
        label: s.title,
        meta: `${s.memberCount} pieces`,
      });
    }
    return base;
  }, [summaries]);

  const modelOptions = useMemo<Array<SelectOption<string>>>(() => {
    return models.map((m) => {
      const providerName = PROVIDER_SHORT_LABEL[m.provider ?? 'gemini'] ?? m.provider ?? 'Gemini';
      const metaParts = [providerName];
      if (m.isFree) metaParts.push('Free');
      const reasoningTag = formatReasoningTag(m.reasoningSupport);
      const descParts = [reasoningTag, m.quotaNote].filter(Boolean);
      return {
        value: m.id,
        label: m.shortLabel,
        description: descParts.join(' · ') || undefined,
        meta: metaParts.join(' · '),
      };
    });
  }, [models]);

  const thinkingOptions = useMemo<Array<SelectOption<ThinkingLevelOption>>>(
    () =>
      reasoningState.options.map((opt) => ({
        value: opt.value as ThinkingLevelOption,
        label: opt.label,
        description:
          opt.value === 'AUTO'
            ? 'Use provider native default'
            : reasoningState.mode === 'toggle'
              ? opt.value === 'on'
                ? 'Enable extended thinking'
                : 'Disable extended thinking'
              : undefined,
      })),
    [reasoningState.options, reasoningState.mode],
  );

  const handleCopyMessage = async (msg: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(msg.text);
      setCopiedMsgId(msg.id);
      window.setTimeout(() => {
        setCopiedMsgId((prev) => (prev === msg.id ? null : prev));
      }, 1800);
    } catch {
      setFormError('Clipboard copy was blocked by your browser.');
    }
  };

  const handleBeginEdit = (msg: ChatMessage) => {
    setEditingMsgId(msg.id);
    setEditDraft(msg.text);
    setFormError(null);
  };

  const handleCancelEdit = () => {
    setEditingMsgId(null);
    setEditDraft('');
  };

  const handleSaveEdit = async (messageId: string) => {
    const cleaned = editDraft.trim();
    if (!cleaned) {
      setFormError('Edited prompt cannot be empty.');
      return;
    }
    setActionBusyId(messageId);
    setFormError(null);
    try {
      setEditingMsgId(null);
      setEditDraft('');
      await onEditMessage(messageId, cleaned);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to resend edited message.');
      setEditingMsgId(messageId);
      setEditDraft(cleaned);
    } finally {
      setActionBusyId(null);
    }
  };

  const handleRetry = async (messageId: string) => {
    setActionBusyId(messageId);
    setFormError(null);
    try {
      await onRetryMessage(messageId);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to retry this turn.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleStop = async () => {
    if (stopping) return;
    setStopping(true);
    setFormError(null);
    try {
      await onStopRun();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to stop the active run.');
    } finally {
      setStopping(false);
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned) {
      setFormError('Enter a topic or multi-topic research question first.');
      return;
    }
    setFormError(null);
    setDraft('');
    try {
      await onSendPrompt(cleaned);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to send prompt.');
      setDraft(cleaned);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!submitting && !isOrchestrating) {
        void handleSubmit();
      }
    }
  };

  const shownCount = models.length;
  const catalogTotal = totalModelCount ?? models.length;

  return (
    <section aria-label="Research chat" className="h-full flex flex-col bg-paper min-w-0">
      <div className="h-12 shrink-0 border-b border-hairline px-4 flex items-center justify-between gap-2 bg-paper">
        <CustomSelect
          id="session-select"
          ariaLabel="Switch research session"
          value={isDraftNewChat ? '__new__' : session?.id ?? '__new__'}
          options={sessionOptions}
          minMenuWidth="w-72"
          onChange={(val) => {
            if (val === '__new__') onStartNewChat();
            else onSelectSession(val);
          }}
        />

        <motion.button
          type="button"
          whileTap={COUNCIL_MOTION.tactileTap}
          onClick={onStartNewChat}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium text-ink-secondary hover:text-ink hover:bg-recessed rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          New
        </motion.button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-6">
        {messages.length === 0 ? (
          <div className="h-full flex flex-col justify-center max-w-md mx-auto py-4 space-y-8">
            <div className="space-y-2.5">
              <h1 className="font-editorial text-[28px] sm:text-[32px] font-medium tracking-[-0.025em] text-ink leading-[1.15]">
                What should the Council investigate?
              </h1>
              <p className="text-[13.5px] text-ink-secondary leading-[1.65]">
                Select your Gemini model and thinking depth below, then describe one topic or
                several connected threads. Scouts research every angle without losing your core
                thesis and compile a directly editable report on the right.
              </p>
            </div>

            <div className="space-y-1">
              <div className="text-[11.5px] font-medium text-ink-muted pb-1.5">
                Suggested multi-topic briefs
              </div>
              <div className="divide-y divide-hairline border-y border-hairline">
                {STARTER_PROMPTS.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => {
                      setDraft(item.prompt);
                      setFormError(null);
                    }}
                    className="w-full text-left py-3.5 px-2 -mx-2 rounded-xl hover:bg-desk transition-colors group flex items-start gap-3.5"
                  >
                    <span className="font-mono text-[11px] tabular-nums text-ink-faint pt-0.5 shrink-0">
                      {item.index}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] font-semibold text-ink">{item.label}</span>
                        <ArrowUpRight
                          className="w-3.5 h-3.5 text-ink-faint group-hover:text-ink group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all shrink-0"
                          aria-hidden="true"
                        />
                      </div>
                      <p className="text-[12px] text-ink-secondary line-clamp-2 leading-relaxed">
                        {item.prompt}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-6 max-w-xl mx-auto">
            {messages.map((msg) => {
              const isEditingThis = editingMsgId === msg.id;
              const isCopiedThis = copiedMsgId === msg.id;
              const isBusyThis = actionBusyId === msg.id;
              const isMsgRunning =
                msg.stage === 'planning' ||
                msg.stage === 'researching' ||
                msg.stage === 'synthesizing' ||
                msg.stage === 'auditing';

              return (
                <motion.div
                  key={msg.id}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={COUNCIL_MOTION.springSnappy}
                >
                  {msg.role === 'user' ? (
                    <div className="rounded-2xl bg-desk border border-hairline px-4 py-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
                        <span className="font-semibold text-ink">You</span>
                        <span className="font-mono tabular-nums truncate">
                          {msg.researchMode
                            ? `${RESEARCH_MODE_PROFILES[msg.researchMode].label} · `
                            : ''}
                          {msg.model ?? selectedModel}
                          {msg.thinkingLevel ? ` · ${formatEffortLabel(msg.thinkingLevel)}` : ''}
                        </span>
                      </div>

                      {isEditingThis ? (
                        <div className="space-y-2.5 pt-0.5">
                          <label htmlFor={`edit-msg-${msg.id}`} className="sr-only">
                            Edit message
                          </label>
                          <textarea
                            id={`edit-msg-${msg.id}`}
                            rows={3}
                            value={editDraft}
                            onChange={(e) => setEditDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                e.preventDefault();
                                void handleSaveEdit(msg.id);
                              } else if (e.key === 'Escape') {
                                handleCancelEdit();
                              }
                            }}
                            autoFocus
                            className="w-full resize-y rounded-xl border border-hairline-strong bg-paper px-3 py-2 text-[13px] text-ink leading-relaxed focus:outline-none focus:border-ink"
                          />
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] text-ink-muted">
                              {isOrchestrating
                                ? 'Saving will stop the current run and restart with this prompt.'
                                : 'Resending updates the Council from this turn.'}
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={handleCancelEdit}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-medium text-ink-secondary hover:text-ink hover:bg-recessed rounded-lg transition-colors"
                              >
                                <X className="w-3 h-3" aria-hidden="true" />
                                Cancel
                              </button>
                              <motion.button
                                type="button"
                                whileTap={COUNCIL_MOTION.tactileTap}
                                disabled={isBusyThis}
                                onClick={() => void handleSaveEdit(msg.id)}
                                className="btn-ink inline-flex items-center gap-1 px-3 py-1.5 text-[11.5px] font-medium rounded-lg disabled:opacity-50"
                              >
                                <ArrowUp className="w-3 h-3" aria-hidden="true" />
                                Save &amp; Resend
                              </motion.button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <>
                          <p className="text-[13.5px] text-ink leading-[1.65] whitespace-pre-wrap">
                            {msg.text}
                          </p>
                          <div className="pt-1 flex items-center gap-3 text-[11.5px] text-ink-muted">
                            <button
                              type="button"
                              onClick={() => void handleCopyMessage(msg)}
                              aria-label="Copy message"
                              className="inline-flex items-center gap-1 hover:text-ink transition-colors"
                            >
                              {isCopiedThis ? (
                                <>
                                  <Check className="w-3 h-3 text-signal-done" aria-hidden="true" />
                                  <span className="text-signal-done font-medium">Copied</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" aria-hidden="true" />
                                  <span>Copy</span>
                                </>
                              )}
                            </button>

                            <button
                              type="button"
                              onClick={() => handleBeginEdit(msg)}
                              aria-label="Edit and resend message"
                              className="inline-flex items-center gap-1 hover:text-ink transition-colors"
                            >
                              <Pencil className="w-3 h-3" aria-hidden="true" />
                              <span>Edit</span>
                            </button>

                            <button
                              type="button"
                              disabled={isBusyThis}
                              onClick={() => void handleRetry(msg.id)}
                              aria-label="Retry message"
                              className="inline-flex items-center gap-1 hover:text-ink transition-colors disabled:opacity-50"
                            >
                              <RotateCw
                                className={`w-3 h-3 ${isBusyThis ? 'animate-spin' : ''}`}
                                aria-hidden="true"
                              />
                              <span>Retry</span>
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  ) : (
                    <div className="px-0.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
                        <span className="font-semibold text-ink">Council Chair</span>
                        <span className="font-mono tabular-nums truncate">
                          {msg.researchMode
                            ? `${RESEARCH_MODE_PROFILES[msg.researchMode].label} · `
                            : ''}
                          {msg.model ?? selectedModel}
                          {msg.thinkingLevel ? ` · ${formatEffortLabel(msg.thinkingLevel)}` : ''}
                        </span>
                      </div>

                      <div
                        className={`text-[13.5px] leading-[1.7] space-y-2.5 ${
                          msg.stage === 'error'
                            ? 'text-signal-error'
                            : msg.stage === 'stopped'
                              ? 'text-ink-muted'
                              : 'text-ink-secondary'
                        }`}
                      >
                        {msg.text.split('\n\n').map((para, idx) => (
                          <p key={idx} className="whitespace-pre-wrap">
                            {renderInlineChatProse(para)}
                          </p>
                        ))}
                      </div>

                      {isMsgRunning && (
                        <div className="pt-1.5 space-y-2">
                          <div className="h-1 w-full bg-recessed rounded-full overflow-hidden">
                            <motion.div
                              className="h-full bg-accent rounded-full"
                              initial={{ width: '15%' }}
                              animate={{
                                width:
                                  msg.stage === 'planning'
                                    ? '22%'
                                    : msg.stage === 'researching'
                                      ? '56%'
                                      : msg.stage === 'synthesizing'
                                        ? '82%'
                                        : '95%',
                              }}
                              transition={COUNCIL_MOTION.springDrawer}
                            />
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted font-mono tabular-nums">
                            <span>
                              {msg.stage === 'planning'
                                ? '01 / Planning tracks'
                                : msg.stage === 'researching'
                                  ? '02 / Scouts & deep-read'
                                  : msg.stage === 'synthesizing'
                                    ? '03 / Writing report & visuals'
                                    : '04 / Adversarial citation audit'}
                            </span>
                            <div className="flex items-center gap-2.5">
                              <span>{session?.evidence.length ?? 0} src</span>
                              {elapsedSec > 0 && <span>{elapsedSec}s</span>}
                              {onOpenOverview && (
                                <button
                                  type="button"
                                  onClick={onOpenOverview}
                                  className="inline-flex items-center gap-1 text-accent hover:underline font-sans font-medium"
                                >
                                  <GitBranch className="w-3 h-3" aria-hidden="true" />
                                  Inspect Sub-Agents
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      )}

                      <TopicPlanCard msg={msg} />

                      {msg.id === messages[messages.length - 1]?.id && session && (
                        <LiveCouncilActivityDrawer
                          activities={session.liveActivities ?? []}
                          members={session.members}
                          isRunning={isMsgRunning}
                          onOpenOverview={onOpenOverview}
                          onOpenSubAgentChat={onOpenSubAgentChat}
                        />
                      )}

                      {msg.researchStats && (
                        <div className="pt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] text-ink-muted tabular-nums">
                          <span>{msg.researchStats.sourcesIndexed} sources</span>
                          {msg.researchStats.academicPapersIndexed &&
                          msg.researchStats.academicPapersIndexed > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-ink">
                                {msg.researchStats.academicPapersIndexed} papers
                                {msg.researchStats.citationGraphExpanded &&
                                msg.researchStats.citationGraphExpanded > 0
                                  ? ` (+${msg.researchStats.citationGraphExpanded} 1-hop)`
                                  : ''}
                              </span>
                            </>
                          ) : null}
                          <span aria-hidden="true">·</span>
                          <span>{msg.researchStats.pagesDeepRead} pages read</span>
                          {msg.researchStats.scoutRoundsCompleted &&
                          msg.researchStats.scoutRoundsCompleted > 1 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{msg.researchStats.scoutRoundsCompleted} rounds</span>
                            </>
                          ) : null}
                          {msg.researchStats.chaptersDrafted &&
                          msg.researchStats.chaptersDrafted > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{msg.researchStats.chaptersDrafted} chapters</span>
                            </>
                          ) : msg.researchStats.scoutBriefsCount &&
                            msg.researchStats.scoutBriefsCount > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{msg.researchStats.scoutBriefsCount} scout briefs</span>
                            </>
                          ) : null}
                          {msg.researchStats.gapFillRuns > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{msg.researchStats.gapFillRuns} gap checks</span>
                            </>
                          )}
                          {msg.researchStats.stormBlindSpotsCount &&
                          msg.researchStats.stormBlindSpotsCount > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{msg.researchStats.stormBlindSpotsCount} peer-review flags</span>
                            </>
                          ) : null}
                          {msg.researchStats.matrixRowsCount &&
                          msg.researchStats.matrixRowsCount > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{msg.researchStats.matrixRowsCount} matrix rows</span>
                            </>
                          ) : null}
                          {msg.researchStats.remediationApplied && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-signal-done">remediated</span>
                            </>
                          )}
                          {msg.researchStats.elapsedMs && msg.researchStats.elapsedMs > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{Math.round(msg.researchStats.elapsedMs / 1000)}s</span>
                            </>
                          ) : null}
                        </div>
                      )}

                      <div className="pt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[11.5px]">
                        <div className="flex flex-wrap items-center gap-3.5">
                          {msg.reportUpdated && (
                            <>
                              <button
                                type="button"
                                onClick={onOpenReport}
                                className="inline-flex items-center gap-1.5 font-medium text-ink hover:text-accent transition-colors"
                              >
                                <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                                Open Report
                              </button>
                              {(onOpenSubAgentChat || onOpenOverview) && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenSubAgentChat
                                      ? onOpenSubAgentChat('coordinator')
                                      : onOpenOverview?.()
                                  }
                                  className="text-ink-muted hover:text-ink transition-colors"
                                >
                                  Sub-Agents
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={onOpenBoard}
                                className="text-ink-muted hover:text-ink transition-colors"
                              >
                                Board
                              </button>
                            </>
                          )}
                        </div>

                        <div className="flex items-center gap-3 text-ink-muted">
                          <button
                            type="button"
                            onClick={() => void handleCopyMessage(msg)}
                            aria-label="Copy response"
                            className="inline-flex items-center gap-1 hover:text-ink transition-colors"
                          >
                            {isCopiedThis ? (
                              <>
                                <Check className="w-3 h-3 text-signal-done" aria-hidden="true" />
                                <span className="text-signal-done font-medium">Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" aria-hidden="true" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>

                          {isMsgRunning ? (
                            <button
                              type="button"
                              disabled={stopping}
                              onClick={() => void handleStop()}
                              aria-label="Stop generation"
                              className="inline-flex items-center gap-1 font-medium text-signal-error hover:opacity-80 transition-opacity disabled:opacity-50"
                            >
                              <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                              <span>{stopping ? 'Stopping…' : 'Stop'}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isBusyThis}
                              onClick={() => void handleRetry(msg.id)}
                              aria-label="Retry response"
                              className={`inline-flex items-center gap-1 transition-colors disabled:opacity-50 ${
                                msg.stage === 'error' || msg.stage === 'stopped'
                                  ? 'font-medium text-ink hover:text-accent'
                                  : 'hover:text-ink'
                              }`}
                            >
                              <RotateCw
                                className={`w-3 h-3 ${isBusyThis ? 'animate-spin' : ''}`}
                                aria-hidden="true"
                              />
                              <span>Retry</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </motion.div>
              );
            })}
            <div ref={feedEndRef} />
          </div>
        )}
      </div>

      <form onSubmit={handleSubmit} className="shrink-0 px-4 pb-4 pt-2 bg-paper space-y-2">
        {formError && (
          <div role="alert" className="text-[12px] text-signal-error px-1">
            {formError}
          </div>
        )}

        <div className="composer-shell rounded-2xl">
          <label htmlFor="chat-prompt-input" className="sr-only">
            Research topic or follow-up instruction
          </label>
          <textarea
            id="chat-prompt-input"
            rows={3}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              if (formError) setFormError(null);
            }}
            onKeyDown={handleKeyDown}
            placeholder={
              messages.length === 0
                ? 'Describe your topic or multi-topic research goal…'
                : 'Ask to deepen a sub-topic, add a comparison table, or refine the report…'
            }
            className="w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-[13.5px] text-ink placeholder:text-ink-faint focus:outline-none leading-relaxed"
          />

          <div className="px-3 py-2 border-t border-hairline bg-desk/70 flex items-center justify-between gap-2">
            <div
              role="group"
              aria-label="Research speed and depth mode"
              data-testid="research-mode-toggle"
              data-research-mode={researchMode}
              className="inline-flex items-center rounded-lg border border-hairline bg-recessed p-0.5 shrink-0"
            >
              {(
                [
                  {
                    id: 'fast' as const,
                    label: 'Fast',
                    Icon: Zap,
                    testId: 'research-mode-fast',
                  },
                  {
                    id: 'deep' as const,
                    label: 'Deep',
                    Icon: Compass,
                    testId: 'research-mode-deep',
                  },
                ] as const
              ).map(({ id, label, Icon, testId }) => {
                const isActive = researchMode === id;
                const profile = RESEARCH_MODE_PROFILES[id];
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => onChangeResearchMode(id)}
                    title={`${profile.badge} (${profile.estimatedTurnaround}): ${profile.shortDescription}`}
                    data-testid={testId}
                    className={`relative inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-medium rounded-md transition-colors whitespace-nowrap ${
                      isActive ? 'text-paper' : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    {isActive && (
                      <motion.span
                        layoutId="chat-research-mode-pill"
                        transition={COUNCIL_MOTION.springSnappy}
                        className="absolute inset-0 rounded-md bg-ink shadow-xs"
                        aria-hidden="true"
                      />
                    )}
                    <Icon className="w-3 h-3 relative z-10" aria-hidden="true" />
                    <span className="relative z-10">{label}</span>
                  </button>
                );
              })}
            </div>
            <span className="text-[11px] font-mono tabular-nums text-ink-muted truncate">
              {researchMode === 'fast'
                ? `${RESEARCH_MODE_PROFILES.fast.estimatedTurnaround} · 2-round scouts + scholarly DBs`
                : `${RESEARCH_MODE_PROFILES.deep.estimatedTurnaround} · 3 rounds + citation graph + chapters`}
            </span>
          </div>

          <div className="px-3 pb-3 pt-2 border-t border-hairline flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <CustomSelect
                id="gemini-model-select"
                ariaLabel="Research model"
                value={selectedModel}
                options={modelOptions}
                direction="up"
                minMenuWidth="w-72"
                onChange={onChangeModel}
              />

              {reasoningState.visible && reasoningState.interactive ? (
                <CustomSelect
                  id="gemini-thinking-select"
                  ariaLabel="Thinking level"
                  prefix="Think:"
                  value={reasoningState.effectiveValue as ThinkingLevelOption}
                  options={thinkingOptions}
                  direction="up"
                  minMenuWidth="w-56"
                  onChange={onChangeThinking}
                />
              ) : reasoningState.mode === 'fixed' && reasoningState.badgeLabel ? (
                <span
                  data-testid="fixed-thinking-badge"
                  title="This model uses fixed internal reasoning that cannot be overridden"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-hairline bg-desk text-[11.5px] font-mono text-ink-muted whitespace-nowrap select-none"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-accent" aria-hidden="true" />
                  {reasoningState.badgeLabel}
                </span>
              ) : null}
            </div>

            <div className="flex items-center gap-1.5 ml-auto shrink-0">
              {onUploadVaultFiles && (
                <>
                  <input
                    ref={chatFileInputRef}
                    type="file"
                    multiple
                    accept={VAULT_ACCEPT_ATTRIBUTE}
                    className="hidden"
                    onChange={(e) => {
                      const files = e.target.files ? Array.from(e.target.files) : [];
                      if (files.length > 0) {
                        void onUploadVaultFiles(files).catch((err) => {
                          setFormError(
                            err instanceof Error ? err.message : 'Unable to attach file.',
                          );
                        });
                      }
                      e.target.value = '';
                    }}
                  />
                  <motion.button
                    type="button"
                    whileTap={COUNCIL_MOTION.tactileTap}
                    disabled={vaultUploading}
                    onClick={() => {
                      if (isDraftNewChat || !session) {
                        onOpenVault?.();
                      } else {
                        chatFileInputRef.current?.click();
                      }
                    }}
                    aria-label="Attach reports or data to Knowledge Vault"
                    title={
                      vaultDocumentCount > 0
                        ? `Attach files to Knowledge Vault (${vaultDocumentCount} indexed)`
                        : 'Attach PDF, DOCX, XLSX, PPTX, image, CSV, or Markdown to Knowledge Vault'
                    }
                    className={`inline-flex items-center gap-1 px-2 py-2 rounded-lg border transition-colors text-[11.5px] font-mono tabular-nums ${
                      vaultDocumentCount > 0
                        ? 'border-hairline-strong text-ink bg-desk hover:bg-paper'
                        : 'border-hairline text-ink-muted hover:text-ink bg-desk hover:bg-paper'
                    }`}
                    data-testid="chat-attach-vault-btn"
                  >
                    {vaultUploading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" aria-hidden="true" />
                    ) : (
                      <Paperclip className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    {vaultDocumentCount > 0 && <span>{vaultDocumentCount}</span>}
                  </motion.button>
                </>
              )}

              <motion.button
                type="button"
                whileTap={COUNCIL_MOTION.tactileTap}
                onClick={() => setShowSearchSettings((v) => !v)}
                aria-expanded={showSearchSettings}
                aria-label="Search engine and model options"
                title="Search engine & model customization"
                className={`p-2 rounded-lg border transition-colors ${
                  showSearchSettings || selectedProvider !== 'auto'
                    ? 'border-ink text-ink bg-recessed'
                    : 'border-hairline text-ink-muted hover:text-ink bg-desk hover:bg-paper'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              </motion.button>

              {isOrchestrating ? (
                <motion.button
                  type="button"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  disabled={stopping}
                  onClick={() => void handleStop()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[12.5px] font-medium rounded-xl bg-signal-error text-paper hover:opacity-90 transition-opacity disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                  <span>{stopping ? 'Stopping…' : 'Stop'}</span>
                </motion.button>
              ) : (
                <motion.button
                  type="submit"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  disabled={submitting}
                  className="btn-ink inline-flex items-center gap-1.5 px-3.5 py-2 text-[12.5px] font-medium rounded-xl disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      Starting
                    </>
                  ) : (
                    <>
                      <span>{messages.length === 0 ? 'Research' : 'Send'}</span>
                      <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
                    </>
                  )}
                </motion.button>
              )}
            </div>
          </div>

          <AnimatePresence initial={false}>
            {showSearchSettings && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                transition={COUNCIL_MOTION.springSnappy}
                className="overflow-hidden"
              >
                <div className="px-3.5 py-2.5 border-t border-hairline bg-desk rounded-b-2xl flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-ink-secondary">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-ink">Search Mesh:</span>
                    <CustomSelect
                      id="chat-provider-select"
                      ariaLabel="Search engine routing"
                      value={selectedProvider}
                      options={PROVIDER_OPTIONS}
                      direction="up"
                      minMenuWidth="w-64"
                      onChange={onChangeProvider}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={onOpenModelSettings}
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium text-ink hover:text-accent transition-colors whitespace-nowrap"
                  >
                    <span>
                      Customize models ({shownCount}/{catalogTotal})
                    </span>
                    <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </form>
    </section>
  );
});

