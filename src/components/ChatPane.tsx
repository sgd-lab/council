import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  Compass,
  Copy,
  FileText,
  GitBranch,
  Loader2,
  Paperclip,
  Pencil,
  Plus,
  RotateCw,
  SlidersHorizontal,
  Square,
  X,
  Zap,
} from 'lucide-react';
import type {
  ChatMessage,
  CouncilSession,
  CouncilSummary,
  ModelCatalogEntry,
  ProviderRoutingMode,
  ResearchMode,
  ThinkingLevelOption,
} from '../council/types';
import { RESEARCH_MODE_PROFILES } from '../council/researchMode';
import { VAULT_ACCEPT_ATTRIBUTE } from '../council/ragCore';
import { getSupportedThinkingLevels, normalizeThinkingLevel } from '../council/protocol';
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

const THINKING_LABELS: Record<ThinkingLevelOption, string> = {
  MINIMAL: 'Minimal',
  LOW: 'Low',
  MEDIUM: 'Medium',
  HIGH: 'High',
  XHIGH: 'Extra High',
};

const THINKING_DESCRIPTIONS: Record<ThinkingLevelOption, string> = {
  MINIMAL: 'Fastest turnaround with minimal internal reasoning',
  LOW: 'Concise planning for straightforward single-track queries',
  MEDIUM: 'Balanced decomposition across 2–3 sub-topics',
  HIGH: 'Deep multi-track synthesis and thorough verification',
  XHIGH: 'Maximum reasoning depth on Gemini 4 Hydrogen / Neon',
};

const PROVIDER_OPTIONS: Array<SelectOption<ProviderRoutingMode>> = [
  { value: 'auto', label: 'Auto Research Mesh', description: 'Routes web & scholarly queries across active engines' },
  { value: 'google_search', label: 'Google Search', description: 'Built-in live search grounding' },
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
        <strong key={i} className="font-semibold text-[#111317]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={i}
          className="font-mono text-[12px] bg-[#F1F3F6] text-[#111317] px-1.5 py-0.5 rounded"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return (
        <em key={i} className="italic text-[#3F4654]">
          {part.slice(1, -1)}
        </em>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

function TopicPlanCard({ msg }: { msg: ChatMessage }) {
  const [expanded, setExpanded] = useState(msg.stage !== 'done' && msg.stage !== 'stopped');
  const plan = msg.topicPlan;
  if (!plan && !msg.thinkingSummary) return null;

  const isRunning =
    msg.stage === 'planning' ||
    msg.stage === 'researching' ||
    msg.stage === 'synthesizing' ||
    msg.stage === 'auditing';

  return (
    <div className="mt-3 rounded-xl border border-[#E4E7EC] bg-[#F8F9FB] overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-[#F2F4F7]/80 transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          <ChevronDown
            className={`w-3.5 h-3.5 text-[#6C7486] shrink-0 transition-transform duration-150 ${
              expanded ? 'rotate-0' : '-rotate-90'
            }`}
            aria-hidden="true"
          />
          <span className="text-[12px] font-medium text-[#111317] truncate">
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
        {isRunning && <Loader2 className="w-3.5 h-3.5 text-[#111317] animate-spin shrink-0" />}
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden"
          >
            <div className="px-4 pb-3.5 pt-2.5 border-t border-[#E4E7EC] space-y-3 text-[12.5px]">
              {msg.thinkingSummary && (
                <p className="text-[#525A6A] leading-relaxed">{msg.thinkingSummary}</p>
              )}

              {plan?.mainThesis && (
                <div className="py-2.5 border-y border-[#E4E7EC] space-y-0.5">
                  <div className="text-[11px] font-medium text-[#6C7486]">Main Thesis Anchor</div>
                  <div className="font-editorial text-[13.5px] text-[#111317] leading-snug">
                    {plan.mainThesis}
                  </div>
                </div>
              )}

              {plan && plan.branches.length > 0 && (
                <ol className="divide-y divide-[#E4E7EC]/80">
                  {plan.branches.map((branch, idx) => (
                    <li key={branch.id} className="py-2.5 first:pt-0 last:pb-0 space-y-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="font-medium text-[#111317]">
                          <span className="font-mono text-[11px] text-[#8A92A4] mr-1.5 tabular-nums">
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          {branch.topic}
                        </span>
                        <span
                          className={`text-[11px] font-mono tabular-nums shrink-0 ${
                            branch.status === 'synthesized'
                              ? 'text-[#15803D]'
                              : branch.status === 'researching'
                                ? 'text-[#1D4ED8]'
                                : 'text-[#6C7486]'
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
                      <div className="text-[11.5px] text-[#6C7486] pl-5">
                        {branch.subtopics.join(' · ')}
                      </div>
                      {branch.researchQuestions && branch.researchQuestions.length > 0 && (
                        <ul className="pl-5 pt-1 space-y-0.5 text-[11.5px] text-[#525A6A]">
                          {branch.researchQuestions.map((question, qIdx) => (
                            <li key={qIdx} className="leading-snug flex items-baseline gap-1.5">
                              <span className="font-mono text-[10px] text-[#8A92A4] shrink-0 tabular-nums">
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
}

export function ChatPane({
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

  // Per-message Copy, Edit, Retry & Stop states
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  const feedEndRef = useRef<HTMLDivElement>(null);
  const chatFileInputRef = useRef<HTMLInputElement>(null);

  const activeModelObj = models.find((m) => m.id === selectedModel);
  const supportedLevels =
    activeModelObj?.supportedThinkingLevels ?? getSupportedThinkingLevels(selectedModel);
  const activeThinking = normalizeThinkingLevel(selectedModel, selectedThinking);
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

  const sessionOptions = useMemo<Array<SelectOption<string>>>(() => {
    const base: Array<SelectOption<string>> = [
      { value: '__new__', label: 'New Research Chat', description: 'Start a fresh multi-topic inquiry' },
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
    const list =
      models.length > 0
        ? models
        : [
            {
              id: 'gemini-4-hydrogen',
              provider: 'gemini' as const,
              shortLabel: 'Gemini 4 Hydrogen',
              label: 'Gemini 4 Hydrogen',
              quotaNote: 'Default Gemini 4 reasoning',
              quotaRemaining: 100,
              requiresPaidKey: false,
              supportedThinkingLevels: ['LOW', 'MEDIUM', 'HIGH', 'XHIGH'] as ThinkingLevelOption[],
              defaultThinkingLevel: 'HIGH' as ThinkingLevelOption,
            },
          ];
    return list.map((m) => ({
      value: m.id,
      label: m.shortLabel,
      description: m.quotaNote,
      meta: m.provider === 'coarena' ? 'Coarena.ai' : undefined,
    }));
  }, [models]);

  const thinkingOptions = useMemo<Array<SelectOption<ThinkingLevelOption>>>(
    () =>
      supportedLevels.map((lvl) => ({
        value: lvl,
        label: THINKING_LABELS[lvl],
        description: THINKING_DESCRIPTIONS[lvl],
      })),
    [supportedLevels],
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
    <section
      aria-label="Research chat"
      className="h-full flex flex-col bg-white min-w-0"
    >
      {/* Clean Session Switcher Bar */}
      <div className="h-12 shrink-0 border-b border-[#E4E7EC] px-4 flex items-center justify-between gap-2 bg-white">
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

        <button
          type="button"
          onClick={onStartNewChat}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium text-[#525A6A] hover:text-[#111317] hover:bg-[#F2F4F7] rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          New
        </button>
      </div>

      {/* Scrollable Chat Stream */}
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-6">
        {messages.length === 0 ? (
          <div className="h-full flex flex-col justify-center max-w-md mx-auto py-4 space-y-8">
            <div className="space-y-2.5">
              <h1 className="font-editorial text-[28px] sm:text-[32px] font-medium tracking-[-0.025em] text-[#111317] leading-[1.15]">
                What should the Council investigate?
              </h1>
              <p className="text-[13.5px] text-[#525A6A] leading-[1.65]">
                Select your Gemini model and thinking depth below, then describe one topic or several connected threads. Scouts research every angle without losing your core thesis and compile a directly editable report on the right.
              </p>
            </div>

            <div className="space-y-1">
              <div className="text-[11.5px] font-medium text-[#6C7486] pb-1.5">
                Suggested multi-topic briefs
              </div>
              <div className="divide-y divide-[#EEF0F3] border-y border-[#EEF0F3]">
                {STARTER_PROMPTS.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => {
                      setDraft(item.prompt);
                      setFormError(null);
                    }}
                    className="w-full text-left py-3.5 px-2 -mx-2 rounded-xl hover:bg-[#F7F8FA] transition-colors group flex items-start gap-3.5"
                  >
                    <span className="font-mono text-[11px] tabular-nums text-[#8A92A4] pt-0.5 shrink-0">
                      {item.index}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] font-semibold text-[#111317]">
                          {item.label}
                        </span>
                        <ArrowUpRight
                          className="w-3.5 h-3.5 text-[#98A0B2] group-hover:text-[#111317] group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all shrink-0"
                          aria-hidden="true"
                        />
                      </div>
                      <p className="text-[12px] text-[#525A6A] line-clamp-2 leading-relaxed">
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
                  transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                >
                  {msg.role === 'user' ? (
                    <div className="rounded-2xl bg-[#F5F6F8] border border-[#E4E7EC]/90 px-4 py-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[#6C7486]">
                        <span className="font-semibold text-[#111317]">You</span>
                        <span className="font-mono tabular-nums truncate">
                          {msg.researchMode ? `${RESEARCH_MODE_PROFILES[msg.researchMode].label} · ` : ''}
                          {msg.model ?? selectedModel}
                          {msg.thinkingLevel ? ` · ${THINKING_LABELS[msg.thinkingLevel]}` : ''}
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
                            className="w-full resize-y rounded-xl border border-[#111317]/25 bg-white px-3 py-2 text-[13px] text-[#111317] leading-relaxed focus:outline-none focus:border-[#111317]"
                          />
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] text-[#6C7486]">
                              {isOrchestrating
                                ? 'Saving will stop the current run and restart with this prompt.'
                                : 'Resending updates the Council from this turn.'}
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={handleCancelEdit}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-medium text-[#525A6A] hover:text-[#111317] hover:bg-[#E4E7EC]/60 rounded-lg transition-colors"
                              >
                                <X className="w-3 h-3" aria-hidden="true" />
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={isBusyThis}
                                onClick={() => void handleSaveEdit(msg.id)}
                                className="btn-ink inline-flex items-center gap-1 px-3 py-1.5 text-[11.5px] font-medium rounded-lg disabled:opacity-50"
                              >
                                <ArrowUp className="w-3 h-3" aria-hidden="true" />
                                Save &amp; Resend
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <>
                          <p className="text-[13.5px] text-[#111317] leading-[1.65] whitespace-pre-wrap">
                            {msg.text}
                          </p>
                          <div className="pt-1 flex items-center gap-3 text-[11.5px] text-[#6C7486]">
                            <button
                              type="button"
                              onClick={() => void handleCopyMessage(msg)}
                              aria-label="Copy message"
                              className="inline-flex items-center gap-1 hover:text-[#111317] transition-colors"
                            >
                              {isCopiedThis ? (
                                <>
                                  <Check className="w-3 h-3 text-[#15803D]" aria-hidden="true" />
                                  <span className="text-[#15803D] font-medium">Copied</span>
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
                              className="inline-flex items-center gap-1 hover:text-[#111317] transition-colors"
                            >
                              <Pencil className="w-3 h-3" aria-hidden="true" />
                              <span>Edit</span>
                            </button>

                            <button
                              type="button"
                              disabled={isBusyThis}
                              onClick={() => void handleRetry(msg.id)}
                              aria-label="Retry message"
                              className="inline-flex items-center gap-1 hover:text-[#111317] transition-colors disabled:opacity-50"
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
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[#6C7486]">
                        <span className="font-semibold text-[#111317]">Council Chair</span>
                        <span className="font-mono tabular-nums truncate">
                          {msg.researchMode ? `${RESEARCH_MODE_PROFILES[msg.researchMode].label} · ` : ''}
                          {msg.model ?? selectedModel}
                          {msg.thinkingLevel ? ` · ${THINKING_LABELS[msg.thinkingLevel]}` : ''}
                        </span>
                      </div>

                      <div
                        className={`text-[13.5px] leading-[1.7] space-y-2.5 ${
                          msg.stage === 'error'
                            ? 'text-[#B91C1C]'
                            : msg.stage === 'stopped'
                              ? 'text-[#525A6A]'
                              : 'text-[#262B35]'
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
                          <div className="h-1 w-full bg-[#EEF0F3] rounded-full overflow-hidden">
                            <motion.div
                              className="h-full bg-[#111317] rounded-full"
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
                              transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
                            />
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6C7486] font-mono tabular-nums">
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
                                  className="inline-flex items-center gap-1 text-[#1D4ED8] hover:underline font-sans font-medium"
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

                      {msg.researchStats && (
                        <div className="pt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] text-[#6C7486] tabular-nums">
                          <span>{msg.researchStats.sourcesIndexed} sources</span>
                          {msg.researchStats.academicPapersIndexed && msg.researchStats.academicPapersIndexed > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-[#111317]">
                                {msg.researchStats.academicPapersIndexed} papers
                                {msg.researchStats.citationGraphExpanded && msg.researchStats.citationGraphExpanded > 0
                                  ? ` (+${msg.researchStats.citationGraphExpanded} 1-hop)`
                                  : ''}
                              </span>
                            </>
                          ) : null}
                          <span aria-hidden="true">·</span>
                          <span>{msg.researchStats.pagesDeepRead} pages read</span>
                          {msg.researchStats.scoutRoundsCompleted && msg.researchStats.scoutRoundsCompleted > 1 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{msg.researchStats.scoutRoundsCompleted} rounds</span>
                            </>
                          ) : null}
                          {msg.researchStats.chaptersDrafted && msg.researchStats.chaptersDrafted > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{msg.researchStats.chaptersDrafted} chapters</span>
                            </>
                          ) : msg.researchStats.scoutBriefsCount && msg.researchStats.scoutBriefsCount > 0 ? (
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
                          {msg.researchStats.stormBlindSpotsCount && msg.researchStats.stormBlindSpotsCount > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{msg.researchStats.stormBlindSpotsCount} peer-review flags</span>
                            </>
                          ) : null}
                          {msg.researchStats.matrixRowsCount && msg.researchStats.matrixRowsCount > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{msg.researchStats.matrixRowsCount} matrix rows</span>
                            </>
                          ) : null}
                          {msg.researchStats.remediationApplied && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-[#15803D]">remediated</span>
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

                      {/* Assistant Message Controls: Open Report, Sub-Agents, Board, Copy, Stop / Retry */}
                      <div className="pt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[11.5px]">
                        <div className="flex flex-wrap items-center gap-3.5">
                          {msg.reportUpdated && (
                            <>
                              <button
                                type="button"
                                onClick={onOpenReport}
                                className="inline-flex items-center gap-1.5 font-medium text-[#111317] hover:text-[#1D4ED8] transition-colors"
                              >
                                <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                                Open Report
                              </button>
                              {onOpenOverview && (
                                <button
                                  type="button"
                                  onClick={onOpenOverview}
                                  className="text-[#6C7486] hover:text-[#111317] transition-colors"
                                >
                                  Sub-Agents
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={onOpenBoard}
                                className="text-[#6C7486] hover:text-[#111317] transition-colors"
                              >
                                Board
                              </button>
                            </>
                          )}
                        </div>

                        <div className="flex items-center gap-3 text-[#6C7486]">
                          <button
                            type="button"
                            onClick={() => void handleCopyMessage(msg)}
                            aria-label="Copy response"
                            className="inline-flex items-center gap-1 hover:text-[#111317] transition-colors"
                          >
                            {isCopiedThis ? (
                              <>
                                <Check className="w-3 h-3 text-[#15803D]" aria-hidden="true" />
                                <span className="text-[#15803D] font-medium">Copied</span>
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
                              className="inline-flex items-center gap-1 font-medium text-[#B91C1C] hover:text-[#991B1B] transition-colors disabled:opacity-50"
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
                                  ? 'font-medium text-[#111317] hover:text-[#1D4ED8]'
                                  : 'hover:text-[#111317]'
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

      {/* Elevated Tactile Bottom Composer */}
      <form onSubmit={handleSubmit} className="shrink-0 px-4 pb-4 pt-2 bg-white space-y-2">
        {formError && (
          <div role="alert" className="text-[12px] text-[#B91C1C] px-1">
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
            className="w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-[13.5px] text-[#111317] placeholder:text-[#8A92A4] focus:outline-none leading-relaxed"
          />

          {/* Row 1: Dedicated Fast / Deep Research Mode Bar */}
          <div className="px-3 py-2 border-t border-[#F2F4F7] bg-[#FAFBFC]/70 flex items-center justify-between gap-2">
            <div
              role="group"
              aria-label="Research speed and depth mode"
              data-testid="research-mode-toggle"
              data-research-mode={researchMode}
              className="inline-flex items-center rounded-lg border border-[#E4E7EC] bg-[#EFF1F5] p-0.5 shrink-0"
            >
              <button
                type="button"
                aria-pressed={researchMode === 'fast'}
                onClick={() => onChangeResearchMode('fast')}
                title={`${RESEARCH_MODE_PROFILES.fast.badge} (${RESEARCH_MODE_PROFILES.fast.estimatedTurnaround}): ${RESEARCH_MODE_PROFILES.fast.shortDescription}`}
                data-testid="research-mode-fast"
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-medium rounded-md transition-colors whitespace-nowrap ${
                  researchMode === 'fast'
                    ? 'bg-[#111317] text-white shadow-[0_1px_2px_rgba(17,19,23,0.16)]'
                    : 'text-[#525A6A] hover:text-[#111317]'
                }`}
              >
                <Zap className="w-3 h-3" aria-hidden="true" />
                Fast
              </button>
              <button
                type="button"
                aria-pressed={researchMode === 'deep'}
                onClick={() => onChangeResearchMode('deep')}
                title={`${RESEARCH_MODE_PROFILES.deep.badge} (${RESEARCH_MODE_PROFILES.deep.estimatedTurnaround}): ${RESEARCH_MODE_PROFILES.deep.shortDescription}`}
                data-testid="research-mode-deep"
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-medium rounded-md transition-colors whitespace-nowrap ${
                  researchMode === 'deep'
                    ? 'bg-[#111317] text-white shadow-[0_1px_2px_rgba(17,19,23,0.16)]'
                    : 'text-[#525A6A] hover:text-[#111317]'
                }`}
              >
                <Compass className="w-3 h-3" aria-hidden="true" />
                Deep
              </button>
            </div>
            <span className="text-[11px] font-mono tabular-nums text-[#6C7486] truncate">
              {researchMode === 'fast'
                ? `${RESEARCH_MODE_PROFILES.fast.estimatedTurnaround} · 2-round scouts + scholarly DBs`
                : `${RESEARCH_MODE_PROFILES.deep.estimatedTurnaround} · 3 rounds + citation graph + chapters`}
            </span>
          </div>

          {/* Row 2: Model, Thinking & Submit Controls */}
          <div className="px-3 pb-3 pt-2 border-t border-[#F2F4F7] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <CustomSelect
                id="gemini-model-select"
                ariaLabel="Gemini model"
                value={selectedModel}
                options={modelOptions}
                direction="up"
                minMenuWidth="w-64"
                onChange={onChangeModel}
              />

              <CustomSelect
                id="gemini-thinking-select"
                ariaLabel="Thinking level"
                prefix="Think:"
                value={activeThinking}
                options={thinkingOptions}
                direction="up"
                minMenuWidth="w-64"
                onChange={onChangeThinking}
              />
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
                          setFormError(err instanceof Error ? err.message : 'Unable to attach file.');
                        });
                      }
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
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
                        ? 'border-[#CBD5E1] text-[#111317] bg-[#F8F9FB] hover:bg-white'
                        : 'border-[#E4E7EC] text-[#6C7486] hover:text-[#111317] bg-[#F8F9FB] hover:bg-white'
                    }`}
                    data-testid="chat-attach-vault-btn"
                  >
                    {vaultUploading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1D4ED8]" aria-hidden="true" />
                    ) : (
                      <Paperclip className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    {vaultDocumentCount > 0 && <span>{vaultDocumentCount}</span>}
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => setShowSearchSettings((v) => !v)}
                aria-expanded={showSearchSettings}
                aria-label="Search engine and model options"
                title="Search engine & model customization"
                className={`p-2 rounded-lg border transition-colors ${
                  showSearchSettings || selectedProvider !== 'auto'
                    ? 'border-[#111317] text-[#111317] bg-[#F2F4F7]'
                    : 'border-[#E4E7EC] text-[#6C7486] hover:text-[#111317] bg-[#F8F9FB] hover:bg-white'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              </button>

              {isOrchestrating ? (
                <button
                  type="button"
                  disabled={stopping}
                  onClick={() => void handleStop()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[12.5px] font-medium rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] text-white transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                  <span>{stopping ? 'Stopping…' : 'Stop'}</span>
                </button>
              ) : (
                <button
                  type="submit"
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
                </button>
              )}
            </div>
          </div>

          <AnimatePresence initial={false}>
            {showSearchSettings && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.14 }}
                className="overflow-hidden"
              >
                <div className="px-3.5 py-2.5 border-t border-[#EEF0F3] bg-[#F8F9FB] rounded-b-2xl flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[#525A6A]">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-[#111317]">Search Mesh:</span>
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
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#111317] hover:text-[#1D4ED8] transition-colors whitespace-nowrap"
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
}
