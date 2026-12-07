import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  Copy,
  Download,
  Edit3,
  Eraser,
  FileText,
  Folder,
  GitBranch,
  Globe,
  Image as ImageIcon,
  Keyboard,
  Link2,
  Loader2,
  Maximize2,
  Minimize2,
  MoreVertical,
  Paperclip,
  Pencil,
  Plus,
  Quote,
  RotateCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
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
import {
  filterResearchSkills,
  getAllResearchSkills,
  type ResearchSkill,
} from '../council/researchSkills';
import { VAULT_ACCEPT_ATTRIBUTE } from '../council/ragCore';
import {
  formatEffortLabel,
  resolveComposerReasoningState,
  type ReasoningSupport,
} from '../council/reasoningSupport';
import { COUNCIL_MOTION } from '../design/motion';
import { ChessPieceIcon } from './ChessPieceIcon';
import { CustomSelect, type SelectOption } from './CustomSelect';
import { ResearchModeToggle } from './ResearchModeToggle';
import { councilClient, type LibraryCollection, type LibraryDocument } from '../council/client';
import {
  detectSmartIdentifier,
  findActiveAtMention,
  formatDocBadge,
  InlineLibraryScopePopover,
  loadComposerDraft,
  matchesDocumentQuery,
  saveComposerDraft,
} from './InlineLibraryScopePopover';

export interface ChatPaneSkillInput {
  id: string;
  slug?: string;
  slashCommand?: string;
  title?: string;
  label?: string;
  description: string;
  promptTemplate: string;
  badge?: string;
  recommendedMode?: ResearchMode;
}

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
  onRenameSession?: (id: string, title: string) => Promise<void>;
  onDeleteSession?: (id: string) => Promise<void>;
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
  scopedDocIds?: string[];
  onScopedDocIdsChange?: (ids: string[]) => void;
  onClearScopedDocs?: () => void;
  documents?: LibraryDocument[];
  collections?: LibraryCollection[];
  onOpenDocument?: (doc: LibraryDocument) => void;
  onQuickImportIdentifier?: (identifier: string) => Promise<void>;
  hideSessionDrawer?: boolean;
  onOpenImportModal?: () => void;
  onRunCitationAudit?: () => Promise<void> | void;
  onExportReport?: () => void;
  onDeleteCurrentSession?: () => Promise<void> | void;
  onOpenShortcuts?: () => void;
  onInvokeSkill?: (skill: ResearchSkill) => void;
  researchSkills?: Array<ResearchSkill | ChatPaneSkillInput>;
  quotedExcerpt?: { id: string; text: string; sectionHeading?: string } | null;
  onClearQuotedExcerpt?: () => void;
}

const LARGE_PASTE_THRESHOLD = 2500;

function formatCompactTimestamp(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}${mm}${ss}`;
}

function getImageExtension(mimeType: string): string {
  const t = mimeType.toLowerCase();
  if (t.includes('jpeg') || t.includes('jpg')) return '.jpg';
  if (t.includes('webp')) return '.webp';
  if (t.includes('gif')) return '.gif';
  if (t.includes('svg')) return '.svg';
  return '.png';
}

function extractClipboardFiles(clipboardData: DataTransfer | null | undefined): File[] {
  if (!clipboardData) return [];
  const rawFiles: File[] = [];
  if (clipboardData.items && clipboardData.items.length > 0) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) rawFiles.push(f);
      }
    }
  }
  if (rawFiles.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
    rawFiles.push(...Array.from(clipboardData.files));
  }
  if (rawFiles.length === 0) return [];

  const stamp = formatCompactTimestamp();
  return rawFiles.map((file, idx) => {
    const trimmedName = (file.name || '').trim();
    const isGenericImage =
      file.type.startsWith('image/') &&
      (!trimmedName ||
        /^image\.(png|jpe?g|webp|gif|svg)$/i.test(trimmedName) ||
        /^blob$/i.test(trimmedName));
    if (isGenericImage) {
      const ext = getImageExtension(file.type);
      const suffix = rawFiles.length > 1 ? `-${idx + 1}` : '';
      return new File([file], `pasted-image-${stamp}${suffix}${ext}`, {
        type: file.type || 'image/png',
        lastModified: Date.now(),
      });
    }
    return file;
  });
}

function isImageDocument(doc?: LibraryDocument | null): boolean {
  if (!doc) return false;
  if (doc.kind === 'image') return true;
  if (doc.mimeType?.toLowerCase().startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|svg)$/i.test(doc.filename || '');
}

function ScopedDocBadgeIcon({ doc }: { doc?: LibraryDocument }) {
  const [imgFailed, setImgFailed] = useState(false);
  if (doc && isImageDocument(doc)) {
    if (!imgFailed) {
      return (
        <img
          src={councilClient.getLibraryFileUrl(doc.id)}
          alt=""
          onError={() => setImgFailed(true)}
          className="w-4 h-4 rounded object-cover shrink-0 border border-accent/20"
        />
      );
    }
    return <ImageIcon className="w-3 h-3 shrink-0" aria-hidden="true" />;
  }
  return <FileText className="w-3 h-3 shrink-0" aria-hidden="true" />;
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
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  custom: 'Custom',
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
  elapsedSec,
  sourceCount,
  onOpenOverview,
  onOpenSubAgentChat,
}: {
  activities: LiveActivityLike[];
  members: CouncilMember[];
  isRunning: boolean;
  elapsedSec?: number;
  sourceCount?: number;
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

  const recent = activities.slice(-12);
  const runningCount = activities.filter((a) => a.status === 'running').length;
  const searchCount = activities.filter((a) => a.kind === 'search').length;
  const totalDurationMs = activities.reduce((acc, a) => acc + (a.durationMs ?? 0), 0);
  const workedLabel =
    elapsedSec && elapsedSec > 0
      ? `Worked for ${elapsedSec}s`
      : totalDurationMs > 0
        ? `Worked for ${Math.max(1, Math.round(totalDurationMs / 1000))}s`
        : null;

  return (
    <div data-testid="chat-live-activity-drawer" className="mt-2">
      <div className="flex items-center justify-between gap-2 py-1">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="group inline-flex items-center gap-2 min-w-0 text-left text-[12.5px] text-ink-muted hover:text-ink transition-colors"
        >
          {isRunning || runningCount > 0 ? (
            <Loader2 className="w-3.5 h-3.5 text-accent animate-spin shrink-0" aria-hidden="true" />
          ) : (
            <Brain className="w-3.5 h-3.5 text-ink-muted group-hover:text-accent shrink-0 transition-colors" aria-hidden="true" />
          )}
          <span className="font-medium text-ink-secondary group-hover:text-ink truncate">
            {isRunning || runningCount > 0
              ? 'Thinking and looking up sources…'
              : 'Thought and looked up sources'}
          </span>
          {(workedLabel || (sourceCount && sourceCount > 0) || searchCount > 0) && (
            <span className="font-mono tabular-nums text-[11px] text-ink-faint shrink-0">
              {[
                workedLabel,
                sourceCount && sourceCount > 0
                  ? `${sourceCount} src`
                  : searchCount > 0
                    ? `${searchCount} search`
                    : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          )}
          <ChevronDown
            className={`w-3.5 h-3.5 text-ink-faint shrink-0 transition-transform duration-150 ${
              expanded ? 'rotate-0' : '-rotate-90'
            }`}
            aria-hidden="true"
          />
        </button>

        {onOpenOverview && (
          <button
            type="button"
            onClick={onOpenOverview}
            className="inline-flex items-center gap-0.5 text-[11px] font-medium text-ink-muted hover:text-accent transition-colors shrink-0"
          >
            <span>Trace</span>
            <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
          </button>
        )}
      </div>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={COUNCIL_MOTION.springDrawer}
            className="overflow-hidden"
          >
            <div className="ml-1.5 pl-4 py-2 border-l border-hairline space-y-3">
              {liveRoster.length > 0 && (
                <div
                  data-testid="chat-subagent-roster-strip"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {liveRoster.map((m) => {
                    const isWorking = m.state === 'working';
                    const dotClass = isWorking
                      ? 'bg-signal-active'
                      : m.handoffStatus === 'submitted' ||
                          m.handoffStatus === 'integrated' ||
                          m.turnCount > 0
                        ? 'bg-signal-done'
                        : 'bg-ink-faint';
                    return (
                      <button
                        key={m.name}
                        type="button"
                        onClick={() => onOpenSubAgentChat?.(m.name)}
                        data-testid={`chat-subagent-chip-${m.name}`}
                        title={`Open ${m.name} chat (${m.model})`}
                        className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-desk/70 hover:bg-desk hover:border-hairline-strong px-2.5 py-0.5 text-[11px] transition-colors max-w-full"
                      >
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} aria-hidden="true" />
                        <ChessPieceIcon piece={m.chessPiece} className="w-3 h-3 text-ink-secondary shrink-0" />
                        <span className="font-mono font-medium text-ink shrink-0">{m.name}</span>
                        <span className="font-mono text-[10px] text-ink-muted truncate max-w-[125px]">
                          {formatModelBadge(m.model)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {recent.length > 0 && (
                <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
                  {recent.map((ev) => {
                    const isThoughtOpen = Boolean(expandedThoughtIds[ev.id]);
                    const durSec =
                      typeof ev.durationMs === 'number' && ev.durationMs > 0
                        ? `${(ev.durationMs / 1000).toFixed(1)}s`
                        : null;

                    return (
                      <div key={ev.id} className="space-y-1 text-[12px]">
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
                              <Brain className="w-3 h-3 text-ink-muted shrink-0" aria-hidden="true" />
                            ) : (
                              <GitBranch className="w-3 h-3 text-ink-muted shrink-0" aria-hidden="true" />
                            )}
                            <button
                              type="button"
                              onClick={() => onOpenSubAgentChat?.(ev.agentName)}
                              className="font-mono text-[11px] font-medium text-ink hover:text-accent hover:underline truncate"
                            >
                              {ev.agentName}
                            </button>
                            {ev.targetAgent && (
                              <button
                                type="button"
                                onClick={() => onOpenSubAgentChat?.(ev.targetAgent!)}
                                className="font-mono text-[11px] text-ink-muted hover:text-accent hover:underline truncate"
                              >
                                → {ev.targetAgent}
                              </button>
                            )}
                            <span className="text-ink-secondary truncate">{ev.title}</span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {ev.model && (
                              <span
                                data-testid="activity-model-badge"
                                title={ev.model}
                                className="font-mono text-[10px] text-ink-faint max-w-[140px] truncate"
                              >
                                {formatModelBadge(ev.model)}
                              </span>
                            )}
                            <span className="font-mono tabular-nums text-[10px] text-ink-faint shrink-0">
                              {ev.status === 'running' ? 'live' : durSec ?? ev.kind.replace('_', ' ')}
                            </span>
                          </div>
                        </div>

                        {ev.searchQuery && (
                          <div className="flex flex-wrap items-center gap-1.5 pl-4">
                            <span className="inline-flex items-center gap-1 rounded-full bg-desk px-2 py-0.5 font-mono text-[10.5px] text-ink-secondary">
                              <Search className="w-2.5 h-2.5 text-ink-faint" aria-hidden="true" />
                              {ev.searchQuery}
                            </span>
                            {ev.provider && (
                              <span className="font-mono text-[10px] text-ink-faint">
                                via {ev.provider}
                              </span>
                            )}
                          </div>
                        )}

                        {ev.sources && ev.sources.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1 pl-4">
                            {ev.sources.slice(0, 4).map((src, idx) => (
                              <a
                                key={`${ev.id}-src-${idx}`}
                                href={src.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded-full bg-desk px-2 py-0.5 font-mono text-[10px] text-ink-secondary hover:text-accent transition-colors max-w-[175px] truncate"
                              >
                                <Globe className="w-2.5 h-2.5 shrink-0 text-ink-faint" aria-hidden="true" />
                                <span className="truncate">{src.domain}</span>
                              </a>
                            ))}
                          </div>
                        )}

                        {ev.thoughtText && (
                          <div className="pl-4">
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
                                ? 'Hide reasoning'
                                : durSec
                                  ? `Reasoning (${durSec})`
                                  : 'Show reasoning'}
                            </button>
                            {isThoughtOpen && (
                              <p className="mt-1 pl-2.5 border-l-2 border-hairline text-[11.5px] text-ink-secondary leading-relaxed whitespace-pre-wrap">
                                {ev.thoughtText}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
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
  onRenameSession,
  onDeleteSession,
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
  scopedDocIds = [],
  onScopedDocIdsChange,
  onClearScopedDocs,
  documents = [],
  collections = [],
  onOpenDocument,
  onQuickImportIdentifier,
  hideSessionDrawer = false,
  onOpenImportModal,
  onRunCitationAudit,
  onExportReport,
  onDeleteCurrentSession,
  onOpenShortcuts,
  onInvokeSkill,
  researchSkills,
  quotedExcerpt = null,
  onClearQuotedExcerpt,
}: ChatPaneProps) {
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false);
  const [sessionSearch, setSessionSearch] = useState('');
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [sessionActionBusy, setSessionActionBusy] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [copiedChatMd, setCopiedChatMd] = useState(false);
  const [inlineRenaming, setInlineRenaming] = useState(false);
  const [inlineRenameDraft, setInlineRenameDraft] = useState('');
  const [confirmDeleteCurrent, setConfirmDeleteCurrent] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [plusMenuView, setPlusMenuView] = useState<'menu' | 'scope'>('menu');
  const [skillActiveIndex, setSkillActiveIndex] = useState(0);
  const [mentionActiveIndex, setMentionActiveIndex] = useState(0);
  const [cursorPos, setCursorPos] = useState(0);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [dismissedIdentifier, setDismissedIdentifier] = useState<string | null>(null);
  const [importingIdentifier, setImportingIdentifier] = useState(false);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [pastingUploadLabel, setPastingUploadLabel] = useState<string | null>(null);
  const [largePaste, setLargePaste] = useState<{ text: string; charCount: number } | null>(null);
  const [savingLargePaste, setSavingLargePaste] = useState(false);

  const sessionMenuRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const plusMenuRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    if (!sessionMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (sessionMenuRef.current && !sessionMenuRef.current.contains(e.target as Node)) {
        setSessionMenuOpen(false);
        setRenamingSessionId(null);
        setConfirmDeleteId(null);
      }
    };
    window.addEventListener('mousedown', onDocClick);
    return () => window.removeEventListener('mousedown', onDocClick);
  }, [sessionMenuOpen]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
        setConfirmDeleteCurrent(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMoreMenuOpen(false);
        setConfirmDeleteCurrent(false);
      }
    };
    window.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [moreMenuOpen]);

  useEffect(() => {
    if (!plusMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (plusMenuRef.current && !plusMenuRef.current.contains(e.target as Node)) {
        setPlusMenuOpen(false);
        setPlusMenuView('menu');
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPlusMenuOpen(false);
        setPlusMenuView('menu');
      }
    };
    window.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [plusMenuOpen]);

  const draftStorageKey = isDraftNewChat || !session ? 'draft' : session.id;
  const filteredSummaries = useMemo(() => {
    const q = sessionSearch.trim().toLowerCase();
    if (!q) return summaries;
    return summaries.filter((s) => s.title.toLowerCase().includes(q) || s.id.toLowerCase().includes(q));
  }, [summaries, sessionSearch]);
  const [draft, setDraft] = useState<string>(() => loadComposerDraft(draftStorageKey));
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
    setLargePaste(null);
    setDraft(loadComposerDraft(draftStorageKey));
  }, [draftStorageKey]);

  useEffect(() => {
    if (!quotedExcerpt?.id) return;
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  }, [quotedExcerpt?.id]);

  useEffect(() => {
    saveComposerDraft(draftStorageKey, draft);
  }, [draftStorageKey, draft]);

  useEffect(() => {
    if (activeModelObj?.reasoningSupport && reasoningState.resetNeeded) {
      onChangeThinking('AUTO');
    }
  }, [activeModelObj?.id, activeModelObj?.reasoningSupport, reasoningState.resetNeeded, onChangeThinking]);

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

  const handleCopyChatAsMarkdown = async () => {
    if (!session || isDraftNewChat) return;
    const lines: string[] = [`# ${session.title || 'Research Session'}`, ''];
    for (const m of messages) {
      const speaker = m.role === 'user' ? 'You' : 'Council Chair';
      lines.push(`**${speaker}:**`, '', m.text.trim(), '', '---', '');
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n').trim());
      setCopiedChatMd(true);
      window.setTimeout(() => setCopiedChatMd(false), 1800);
    } catch {
      setFormError('Clipboard copy was blocked by your browser.');
    }
  };

  const handleQuoteMessage = (msg: ChatMessage) => {
    const collapsed = msg.text.replace(/\s+/g, ' ').trim();
    const snippet = collapsed.length > 220 ? `${collapsed.slice(0, 220).trimEnd()}…` : collapsed;
    const quotePrefix = `> ${snippet}\n\n`;
    setDraft((prev) => {
      const base = prev.trimStart();
      return base ? `${quotePrefix}${base}` : quotePrefix;
    });
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        const end = el.value.length;
        el.setSelectionRange(end, end);
      }
    });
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

  const buildQuotedExcerptPrompt = (
    excerpt: { text: string; sectionHeading?: string },
    instruction: string,
  ) => {
    const section = excerpt.sectionHeading?.trim();
    return `Regarding this passage from the report${section ? ` (${section})` : ''}:\n\n> "${excerpt.text.trim()}"\n\n${instruction}`;
  };

  const handleQuotedQuickAction = async (
    mode: 'explain' | 'verify' | 'simplify' | 'challenge',
  ) => {
    if (!quotedExcerpt || submitting || isOrchestrating) return;
    const instructions: Record<typeof mode, string> = {
      explain:
        "Explain this passage clearly and simply, grounding every point in the report's cited evidence.",
      verify:
        'Adversarially verify this claim against the underlying primary sources and evidence ledger. Highlight any unsupported leaps, missing caveats, or exact source confirmations.',
      simplify:
        'Provide a concise plain-language breakdown of this passage—key takeaways, jargon translated, and why it matters.',
      challenge:
        'Surface counter-evidence, methodological limitations, alternative interpretations, or blind spots that challenge this passage.',
    };
    const fullPrompt = buildQuotedExcerptPrompt(quotedExcerpt, instructions[mode]);
    setFormError(null);
    onClearQuotedExcerpt?.();
    try {
      await onSendPrompt(fullPrompt);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to send prompt.');
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned) {
      setFormError('Enter a topic or multi-topic research question first.');
      return;
    }
    const finalPrompt = quotedExcerpt
      ? buildQuotedExcerptPrompt(quotedExcerpt, cleaned)
      : cleaned;
    setFormError(null);
    setDraft('');
    setLargePaste(null);
    saveComposerDraft(draftStorageKey, '');
    if (quotedExcerpt) {
      onClearQuotedExcerpt?.();
    }
    try {
      await onSendPrompt(finalPrompt);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to send prompt.');
      setDraft(cleaned);
    }
  };

  const handleComposerPaste = (e: ClipboardEvent<HTMLElement>) => {
    if (e.target instanceof HTMLInputElement) return;
    const files = extractClipboardFiles(e.clipboardData);
    if (files.length > 0 && onUploadVaultFiles) {
      e.preventDefault();
      setFormError(null);
      setPastingUploadLabel(
        files.length === 1
          ? `Uploading pasted file (${files[0].name})…`
          : `Uploading ${files.length} pasted files…`,
      );
      void onUploadVaultFiles(files)
        .catch((err) => {
          setFormError(
            err instanceof Error ? err.message : 'Unable to upload pasted file.',
          );
        })
        .finally(() => {
          setPastingUploadLabel(null);
        });
      return;
    }

    const pastedText = e.clipboardData?.getData('text/plain') ?? '';
    if (pastedText.length >= LARGE_PASTE_THRESHOLD && onUploadVaultFiles) {
      setLargePaste({ text: pastedText, charCount: pastedText.length });
    }
  };

  const handleSaveLargePasteAsMd = async () => {
    if (!largePaste || !onUploadVaultFiles || savingLargePaste) return;
    setSavingLargePaste(true);
    setFormError(null);
    const filename = `pasted-notes-${formatCompactTimestamp()}.md`;
    const file = new File([largePaste.text], filename, { type: 'text/markdown' });
    const textToRemove = largePaste.text;
    try {
      await onUploadVaultFiles([file]);
      setDraft((prev) =>
        prev.replace(textToRemove, '').replace(/\n{3,}/g, '\n\n').trim(),
      );
      setLargePaste(null);
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Unable to save pasted notes to library.',
      );
    } finally {
      setSavingLargePaste(false);
    }
  };

  const allSkills = useMemo<ResearchSkill[]>(() => {
    if (researchSkills && researchSkills.length > 0) {
      return researchSkills.map((s) => {
        if ('slug' in s && 'title' in s && 'category' in s && 'builtIn' in s) {
          return s as ResearchSkill;
        }
        const item = s as ChatPaneSkillInput;
        const rawSlug = item.slug || item.slashCommand || item.label || item.title || item.id;
        return {
          id: item.id,
          slug: rawSlug.replace(/^\/+/, '').toLowerCase(),
          title: item.title || item.label || item.id,
          description: item.description,
          category: 'custom',
          promptTemplate: item.promptTemplate,
          builtIn: false,
          recommendedMode: item.recommendedMode,
          badge: item.badge,
        };
      });
    }
    return getAllResearchSkills();
  }, [researchSkills, draft]);
  const slashQuery = useMemo(() => {
    if (!draft.startsWith('/')) return null;
    if (draft.includes('\n')) return null;
    return draft.slice(1);
  }, [draft]);
  const matchedSkills = useMemo(
    () => (slashQuery !== null ? filterResearchSkills(slashQuery, allSkills) : []),
    [slashQuery, allSkills],
  );
  const skillsPopoverOpen = slashQuery !== null && matchedSkills.length > 0;

  useEffect(() => {
    setSkillActiveIndex(0);
  }, [slashQuery]);

  // Library lookups for scoped chips & @ mention autocomplete
  const docsById = useMemo(() => new Map(documents.map((d) => [d.id, d])), [documents]);
  const collectionNameById = useMemo(
    () => new Map(collections.map((c) => [c.id, c.name])),
    [collections],
  );

  type ChatMentionItem =
    | { kind: 'folder'; id: string; label: string; docIds: string[]; count: number }
    | { kind: 'doc'; id: string; label: string; badge: string; doc: LibraryDocument };

  const activeAtMention = useMemo(() => {
    if (skillsPopoverOpen || !onScopedDocIdsChange) return null;
    return findActiveAtMention(draft, cursorPos);
  }, [draft, cursorPos, skillsPopoverOpen, onScopedDocIdsChange]);

  const matchedMentions = useMemo<ChatMentionItem[]>(() => {
    if (!activeAtMention) return [];
    const q = activeAtMention.query.trim().toLowerCase();
    const items: ChatMentionItem[] = [];

    for (const col of collections) {
      if (!q || col.name.toLowerCase().includes(q)) {
        const docIds = documents
          .filter((d) => d.collectionIds?.includes(col.id))
          .map((d) => d.id);
        if (docIds.length > 0) {
          items.push({
            kind: 'folder',
            id: col.id,
            label: col.name,
            docIds,
            count: docIds.length,
          });
        }
      }
      if (items.length >= 2) break;
    }

    for (const doc of documents) {
      if (matchesDocumentQuery(doc, q, collectionNameById)) {
        items.push({
          kind: 'doc',
          id: doc.id,
          label: doc.title || doc.filename,
          badge: formatDocBadge(doc),
          doc,
        });
      }
      if (items.length >= 5) break;
    }

    return items.slice(0, 5);
  }, [activeAtMention, collections, documents, collectionNameById]);

  const mentionPopoverOpen = activeAtMention !== null && matchedMentions.length > 0;

  useEffect(() => {
    setMentionActiveIndex(0);
  }, [activeAtMention?.query]);

  const handleSelectMention = (item: ChatMentionItem) => {
    if (!activeAtMention || !onScopedDocIdsChange) return;
    const idsToAdd = item.kind === 'folder' ? item.docIds : [item.id];
    onScopedDocIdsChange(Array.from(new Set([...scopedDocIds, ...idsToAdd])));

    const before = draft.slice(0, activeAtMention.start);
    const after = draft.slice(activeAtMention.end);
    const nextText =
      before.endsWith(' ') && after.startsWith(' ')
        ? `${before}${after.slice(1)}`
        : `${before}${after}`;
    setDraft(nextText);
    const nextCursor = before.length;
    setCursorPos(nextCursor);
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextCursor, nextCursor);
    });
  };

  // Smart DOI / arXiv paste detector
  const detectedIdentifier = useMemo(() => {
    const found = detectSmartIdentifier(draft);
    if (!found || found.raw === dismissedIdentifier) return null;
    return found;
  }, [draft, dismissedIdentifier]);

  // Drag-and-drop file upload & auto-scope
  const handleDragEnter = (e: DragEvent<HTMLElement>) => {
    if (!onUploadVaultFiles || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (e: DragEvent<HTMLElement>) => {
    if (!onUploadVaultFiles || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: DragEvent<HTMLElement>) => {
    if (!onUploadVaultFiles || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    if (!onUploadVaultFiles) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
    if (files.length > 0) {
      void onUploadVaultFiles(files).catch((err) => {
        setFormError(err instanceof Error ? err.message : 'Unable to upload dropped files.');
      });
    }
  };

  // Auto-resize composer textarea cleanly up to 200px (or 420px when expanded)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const cap = composerExpanded ? 420 : 200;
    const minH = composerExpanded ? 180 : 44;
    el.style.height = 'auto';
    el.style.height = `${Math.min(cap, Math.max(minH, el.scrollHeight))}px`;
  }, [draft, composerExpanded]);

  const draftWordCount = useMemo(() => {
    const trimmed = draft.trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  }, [draft]);
  const draftTokenEst = Math.round(draftWordCount * 1.3);
  const showExpandToggle =
    composerExpanded || draft.length >= 120 || draft.split('\n').length > 2;

  const recentTopSummaries = useMemo(
    () =>
      [...summaries]
        .sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''))
        .slice(0, 5),
    [summaries],
  );

  const handleSelectSkill = (skill: ResearchSkill) => {
    if (skill.recommendedMode && skill.recommendedMode !== researchMode) {
      onChangeResearchMode(skill.recommendedMode);
    }
    if (onInvokeSkill) {
      setDraft('');
      onInvokeSkill(skill);
      return;
    }
    setDraft(skill.promptTemplate);
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const handleScrollFeed = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollToBottom(distFromBottom > 120);
  };

  const scrollToBottom = () => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  };

  const handleInlineRenameSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const clean = inlineRenameDraft.trim();
    if (!clean || !session || !onRenameSession) {
      setInlineRenaming(false);
      return;
    }
    setSessionActionBusy(true);
    try {
      await onRenameSession(session.id, clean);
    } finally {
      setSessionActionBusy(false);
      setInlineRenaming(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionPopoverOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionActiveIndex((prev) => (prev + 1) % matchedMentions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionActiveIndex((prev) => (prev - 1 + matchedMentions.length) % matchedMentions.length);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const chosen = matchedMentions[mentionActiveIndex] ?? matchedMentions[0];
        if (chosen) handleSelectMention(chosen);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setCursorPos(0);
        return;
      }
    }

    if (skillsPopoverOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSkillActiveIndex((prev) => (prev + 1) % matchedSkills.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSkillActiveIndex((prev) => (prev - 1 + matchedSkills.length) % matchedSkills.length);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const chosen = matchedSkills[skillActiveIndex] ?? matchedSkills[0];
        if (chosen) handleSelectSkill(chosen);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setDraft('');
        return;
      }
    }

    // Up-Arrow prompt recall when composer is empty
    if (e.key === 'ArrowUp' && draft.trim() === '' && messages.length > 0) {
      const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
      if (lastUserMsg?.text) {
        e.preventDefault();
        setDraft(lastUserMsg.text);
        window.requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (el) {
            el.setSelectionRange(lastUserMsg.text.length, lastUserMsg.text.length);
          }
        });
        return;
      }
    }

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
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="h-full flex flex-col bg-paper min-w-0 relative"
    >
      {/* Calm Glowing Drag-and-Drop Overlay */}
      <AnimatePresence>
        {isDraggingFiles && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            data-testid="chat-drop-overlay"
            className="absolute inset-0 z-50 pointer-events-none flex items-center justify-center bg-paper/85 backdrop-blur-[2px] p-6"
          >
            <div className="rounded-2xl border-2 border-dashed border-accent bg-elevated/95 px-6 py-5 shadow-[var(--shadow-popover)] text-center space-y-2 max-w-xs">
              <div className="w-10 h-10 rounded-full bg-accent-tint text-accent flex items-center justify-center mx-auto">
                <Upload className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="text-[13.5px] font-semibold text-ink">
                Drop files to upload &amp; scope to this chat
              </div>
              <p className="text-[11.5px] text-ink-muted">
                PDF, DOCX, XLSX, CSV, or Markdown indexed immediately
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {/* Clean, quiet ChatGPT/Claude/Anara top bar */}
      <div className="h-11 shrink-0 border-b border-hairline px-3.5 flex items-center justify-between gap-2 bg-paper">
        <div ref={sessionMenuRef} className="relative min-w-0 flex-1 max-w-[340px]">
          {inlineRenaming && session ? (
            <form
              onSubmit={(e) => void handleInlineRenameSubmit(e)}
              className="flex items-center gap-1"
            >
              <input
                type="text"
                autoFocus
                value={inlineRenameDraft}
                onChange={(e) => setInlineRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setInlineRenaming(false);
                }}
                aria-label="Rename research session"
                className="flex-1 min-w-0 px-2 py-1 text-[12.5px] font-medium rounded-lg bg-desk border border-accent text-ink focus:outline-none"
              />
              <button
                type="submit"
                disabled={sessionActionBusy}
                aria-label="Save session title"
                className="p-1 rounded-md bg-ink text-paper hover:opacity-90"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setInlineRenaming(false)}
                aria-label="Cancel rename"
                className="p-1 rounded-md text-ink-muted hover:text-ink"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </form>
          ) : (
            <button
              type="button"
              id="session-select"
              aria-label={hideSessionDrawer ? 'Session details and rename' : 'Switch research session'}
              aria-expanded={sessionMenuOpen}
              onClick={() => setSessionMenuOpen((v) => !v)}
              className="group inline-flex items-center gap-1.5 max-w-full px-2 py-1 rounded-lg hover:bg-recessed/70 text-[13px] font-medium text-ink transition-colors"
            >
              <span className="truncate">
                {isDraftNewChat ? 'New Research' : session?.title || 'Untitled Research'}
              </span>
              <ChevronDown
                className="w-3.5 h-3.5 text-ink-faint group-hover:text-ink-muted shrink-0 transition-colors"
                aria-hidden="true"
              />
            </button>
          )}

          {sessionMenuOpen && (
            <div className="absolute left-0 top-full mt-1.5 w-80 max-w-[90vw] z-40 popover-surface rounded-xl overflow-hidden">
              {hideSessionDrawer ? (
                <div className="p-2.5 space-y-2">
                  <div className="px-1 space-y-1">
                    <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-faint">
                      Active Session
                    </div>
                    <div className="text-[13px] font-semibold text-ink leading-snug">
                      {isDraftNewChat ? 'New Research Draft' : session?.title || 'Untitled Research'}
                    </div>
                    {session && !isDraftNewChat && (
                      <div className="text-[11px] font-mono tabular-nums text-ink-muted">
                        {session.evidence.length} sources · {session.members.length} pieces
                        {session.citations.length > 0 ? ` · ${session.citations.length} citations` : ''}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {session && !isDraftNewChat && onRenameSession && (
                      <button
                        type="button"
                        onClick={() => {
                          setSessionMenuOpen(false);
                          setInlineRenameDraft(session.title);
                          setInlineRenaming(true);
                        }}
                        className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-desk hover:bg-recessed text-[12px] font-medium text-ink transition-colors"
                      >
                        <Edit3 className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                        <span>Rename</span>
                      </button>
                    )}
                    {!isDraftNewChat && (
                      <button
                        type="button"
                        onClick={() => {
                          setSessionMenuOpen(false);
                          onStartNewChat();
                        }}
                        className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-desk hover:bg-recessed text-[12px] font-medium text-ink transition-colors"
                      >
                        <Plus className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                        <span>New Chat</span>
                      </button>
                    )}
                  </div>

                  {recentTopSummaries.length > 0 && (
                    <div className="pt-1.5 border-t border-hairline space-y-0.5">
                      <div className="px-1.5 pb-1 text-[10px] font-mono uppercase tracking-[0.06em] text-ink-faint">
                        Recent Sessions
                      </div>
                      {recentTopSummaries.map((s) => {
                        const isCurrent = !isDraftNewChat && session?.id === s.id;
                        return (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => {
                              setSessionMenuOpen(false);
                              onSelectSession(s.id);
                            }}
                            className={`w-full text-left px-2 py-1.5 rounded-lg transition-colors flex items-center justify-between gap-2 ${
                              isCurrent
                                ? 'bg-recessed text-ink font-medium'
                                : 'text-ink-secondary hover:bg-desk hover:text-ink'
                            }`}
                          >
                            <span className="truncate text-[12px]">{s.title}</span>
                            <span className="font-mono text-[10px] text-ink-faint shrink-0 tabular-nums">
                              {s.wordCount > 0 ? `${s.wordCount}w` : s.status}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <div className="p-2 border-b border-hairline flex items-center gap-1.5 bg-desk">
                    <Search className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                    <input
                      type="text"
                      autoFocus
                      value={sessionSearch}
                      onChange={(e) => setSessionSearch(e.target.value)}
                      placeholder="Search sessions…"
                      className="flex-1 min-w-0 bg-transparent text-[12px] text-ink placeholder:text-ink-muted focus:outline-none"
                    />
                    {sessionSearch && (
                      <button
                        type="button"
                        onClick={() => setSessionSearch('')}
                        className="text-ink-muted hover:text-ink"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  <div className="max-h-72 overflow-y-auto p-1.5 space-y-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSessionMenuOpen(false);
                        onStartNewChat();
                      }}
                      className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-[12px] transition-colors ${
                        isDraftNewChat
                          ? 'bg-elevated text-ink font-medium'
                          : 'text-ink-secondary hover:bg-desk hover:text-ink'
                      }`}
                    >
                      <Plus className="w-3.5 h-3.5 text-accent shrink-0" />
                      <span>New Research Chat</span>
                    </button>

                    {filteredSummaries.length === 0 ? (
                      <div className="px-3 py-4 text-center text-[11.5px] text-ink-muted">
                        No matching sessions
                      </div>
                    ) : (
                      filteredSummaries.map((s) => {
                        const active = !isDraftNewChat && session?.id === s.id;
                        const isRenaming = renamingSessionId === s.id;
                        const isConfirmingDel = confirmDeleteId === s.id;

                        return (
                          <div
                            key={s.id}
                            className={`group rounded-lg px-2.5 py-1.5 transition-colors ${
                              active ? 'bg-elevated border border-hairline-strong' : 'hover:bg-desk border border-transparent'
                            }`}
                          >
                            {isRenaming ? (
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  const clean = renameDraft.trim();
                                  if (!clean || !onRenameSession) {
                                    setRenamingSessionId(null);
                                    return;
                                  }
                                  setSessionActionBusy(true);
                                  void onRenameSession(s.id, clean).finally(() => {
                                    setSessionActionBusy(false);
                                    setRenamingSessionId(null);
                                  });
                                }}
                                className="flex items-center gap-1"
                              >
                                <input
                                  type="text"
                                  autoFocus
                                  value={renameDraft}
                                  onChange={(e) => setRenameDraft(e.target.value)}
                                  className="flex-1 min-w-0 px-1.5 py-0.5 text-[12px] rounded bg-paper border border-accent text-ink focus:outline-none"
                                />
                                <button
                                  type="submit"
                                  disabled={sessionActionBusy}
                                  className="p-1 rounded bg-ink text-paper"
                                  aria-label="Save title"
                                >
                                  <Check className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRenamingSessionId(null)}
                                  className="p-1 text-ink-muted hover:text-ink"
                                  aria-label="Cancel rename"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </form>
                            ) : isConfirmingDel ? (
                              <div className="flex items-center justify-between gap-2 text-[11.5px]">
                                <span className="text-signal-error truncate">Delete session?</span>
                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    disabled={sessionActionBusy}
                                    onClick={() => {
                                      if (!onDeleteSession) return;
                                      setSessionActionBusy(true);
                                      void onDeleteSession(s.id).finally(() => {
                                        setSessionActionBusy(false);
                                        setConfirmDeleteId(null);
                                      });
                                    }}
                                    className="px-2 py-0.5 rounded bg-signal-error text-white text-[11px] font-medium"
                                  >
                                    Delete
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="px-1.5 py-0.5 text-ink-muted hover:text-ink text-[11px]"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSessionMenuOpen(false);
                                    onSelectSession(s.id);
                                  }}
                                  className="flex-1 min-w-0 text-left"
                                >
                                  <div className="text-[12px] font-medium text-ink truncate">
                                    {s.title}
                                  </div>
                                  <div className="text-[10.5px] font-mono text-ink-muted">
                                    {s.wordCount} words · {s.memberCount} pieces
                                    {s.totalCostUsd != null && s.totalCostUsd > 0
                                      ? ` · $${s.totalCostUsd.toFixed(2)}`
                                      : ''}
                                  </div>
                                </button>
                                <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
                                  {onRenameSession && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setRenamingSessionId(s.id);
                                        setRenameDraft(s.title);
                                        setConfirmDeleteId(null);
                                      }}
                                      aria-label={`Rename ${s.title}`}
                                      className="p-1 rounded text-ink-muted hover:text-ink hover:bg-paper"
                                    >
                                      <Edit3 className="w-3 h-3" />
                                    </button>
                                  )}
                                  {onDeleteSession && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setConfirmDeleteId(s.id);
                                        setRenamingSessionId(null);
                                      }}
                                      aria-label={`Delete ${s.title}`}
                                      className="p-1 rounded text-ink-muted hover:text-signal-error hover:bg-paper"
                                    >
                                      <Trash2 className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {/* Right: compact + (New chat) and ⋮ (More menu) */}
        <div className="flex items-center gap-0.5 shrink-0">
          <motion.button
            type="button"
            whileTap={COUNCIL_MOTION.tactileTap}
            onClick={onStartNewChat}
            title="New research chat"
            aria-label="New research chat"
            className="p-1.5 text-ink-secondary hover:text-ink hover:bg-recessed rounded-lg transition-colors"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
          </motion.button>

          <div ref={moreMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setMoreMenuOpen((v) => !v)}
              aria-expanded={moreMenuOpen}
              aria-haspopup="menu"
              aria-label="Chat options"
              title="More options"
              data-testid="chat-more-menu-btn"
              className={`p-1.5 rounded-lg transition-colors ${
                moreMenuOpen
                  ? 'bg-recessed text-ink'
                  : 'text-ink-secondary hover:text-ink hover:bg-recessed'
              }`}
            >
              <MoreVertical className="w-4 h-4" aria-hidden="true" />
            </button>

            <AnimatePresence>
              {moreMenuOpen && (
                <motion.div
                  role="menu"
                  data-testid="chat-more-menu"
                  initial={COUNCIL_MOTION.popoverSpring.initial}
                  animate={COUNCIL_MOTION.popoverSpring.animate}
                  exit={COUNCIL_MOTION.popoverSpring.exit}
                  transition={COUNCIL_MOTION.popoverSpring.transition}
                  className="absolute right-0 top-9 z-40 w-60 popover-surface rounded-xl p-1.5 space-y-0.5"
                >
                  {/* Always visible workspace & composer actions */}
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="chat-more-scope-docs"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      if (onScopedDocIdsChange) {
                        setPlusMenuView('scope');
                        setPlusMenuOpen(true);
                      } else {
                        onOpenVault?.();
                      }
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <BookOpen className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                      <span className="truncate">Scope Library Docs</span>
                    </span>
                    {scopedDocIds.length > 0 && (
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-accent-tint text-accent shrink-0">
                        {scopedDocIds.length}
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    data-testid="chat-more-import"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      if (onOpenImportModal) onOpenImportModal();
                      else onOpenVault?.();
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                  >
                    <Upload className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                    <span>Import DOI / Zotero / BibTeX</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    data-testid="chat-more-search-mesh"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setShowSearchSettings((v) => !v);
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                  >
                    <span className="inline-flex items-center gap-2">
                      <SlidersHorizontal className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                      <span>Search Mesh &amp; Models</span>
                    </span>
                    {showSearchSettings && (
                      <span className="font-mono text-[10px] text-accent">open</span>
                    )}
                  </button>

                  {onOpenShortcuts && (
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="chat-more-shortcuts"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onOpenShortcuts();
                      }}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Keyboard className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                        <span>Keyboard Shortcuts</span>
                      </span>
                      <kbd className="kbd-keycap">?</kbd>
                    </button>
                  )}

                  {draft.trim().length > 0 && (
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="chat-more-clear-draft"
                      onClick={() => {
                        setDraft('');
                        saveComposerDraft(draftStorageKey, '');
                        setMoreMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                    >
                      <Eraser className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                      <span>Clear Draft</span>
                    </button>
                  )}

                  {/* Active session actions */}
                  {session && !isDraftNewChat && (
                    <>
                      <div className="my-1 border-t border-hairline" />

                      {onRunCitationAudit && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            void onRunCitationAudit();
                          }}
                          className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                        >
                          <ShieldCheck className="w-3.5 h-3.5 text-signal-done shrink-0" aria-hidden="true" />
                          <span>Run Citation Audit</span>
                        </button>
                      )}

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          if (onExportReport) onExportReport();
                          else onOpenReport();
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                      >
                        <Download className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                        <span>Export Report</span>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        data-testid="chat-more-copy-md"
                        onClick={() => void handleCopyChatAsMarkdown()}
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                      >
                        {copiedChatMd ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-signal-done shrink-0" aria-hidden="true" />
                            <span className="text-signal-done font-medium">Copied Markdown</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                            <span>Copy Chat as Markdown</span>
                          </>
                        )}
                      </button>

                      {onRenameSession && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            setInlineRenameDraft(session.title);
                            setInlineRenaming(true);
                          }}
                          className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                        >
                          <Edit3 className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                          <span>Rename Session</span>
                        </button>
                      )}

                      {(onDeleteCurrentSession || onDeleteSession) && (
                        <>
                          <div className="my-1 border-t border-hairline" />
                          {confirmDeleteCurrent ? (
                            <div className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11.5px]">
                              <span className="text-signal-error font-medium">Delete?</span>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={sessionActionBusy}
                                  onClick={() => {
                                    setSessionActionBusy(true);
                                    const prom = onDeleteCurrentSession
                                      ? Promise.resolve(onDeleteCurrentSession())
                                      : onDeleteSession
                                        ? onDeleteSession(session.id)
                                        : Promise.resolve();
                                    void prom.finally(() => {
                                      setSessionActionBusy(false);
                                      setConfirmDeleteCurrent(false);
                                      setMoreMenuOpen(false);
                                    });
                                  }}
                                  className="px-2 py-0.5 rounded bg-signal-error text-white text-[11px] font-medium"
                                >
                                  Yes
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteCurrent(false)}
                                  className="px-1.5 py-0.5 text-ink-muted hover:text-ink text-[11px]"
                                >
                                  No
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => setConfirmDeleteCurrent(true)}
                              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[12px] text-signal-error hover:bg-error-tint transition-colors text-left"
                            >
                              <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>Delete Session</span>
                            </button>
                          )}
                        </>
                      )}
                    </>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>

      {/* Centered, airy conversation column */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScrollFeed}
        className="flex-1 min-h-0 overflow-y-auto px-5 py-6"
      >
        {messages.length === 0 ? (
          <div className="h-full flex flex-col justify-center max-w-xl mx-auto py-4 space-y-8">
            <div className="space-y-2.5">
              <h1 className="font-editorial text-[28px] sm:text-[32px] font-medium tracking-[-0.025em] text-ink leading-[1.15]">
                What should the Council investigate?
              </h1>
              <p className="text-[13.5px] text-ink-secondary leading-[1.65]">
                Select your model and reasoning depth below, then describe one topic or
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
          <div className="space-y-7 max-w-3xl mx-auto">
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
                    <div className="ml-auto max-w-[88%] rounded-2xl bg-desk border border-hairline px-4 py-3.5 space-y-2 shadow-[0_1px_2px_var(--c-shadow-sm)]">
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
                          elapsedSec={elapsedSec}
                          sourceCount={session.evidence.length}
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

                          {!isMsgRunning && msg.text.trim().length > 0 && (
                            <button
                              type="button"
                              onClick={() => handleQuoteMessage(msg)}
                              aria-label="Quote and follow up"
                              title="Quote this response in your follow-up"
                              data-testid={`chat-quote-msg-${msg.id}`}
                              className="inline-flex items-center gap-1 hover:text-ink transition-colors"
                            >
                              <Quote className="w-3 h-3" aria-hidden="true" />
                              <span>Quote</span>
                            </button>
                          )}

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

      {/* Floating circular scroll-to-bottom button above composer */}
      <AnimatePresence>
        {showScrollToBottom && (
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 8, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.92 }}
            transition={COUNCIL_MOTION.springSnappy}
            onClick={scrollToBottom}
            aria-label="Scroll to latest message"
            data-testid="chat-scroll-to-bottom-btn"
            className="absolute bottom-[132px] left-1/2 -translate-x-1/2 z-20 w-8 h-8 rounded-full popover-surface flex items-center justify-center text-ink-secondary hover:text-ink transition-colors"
          >
            <ArrowDown className="w-4 h-4" aria-hidden="true" />
          </motion.button>
        )}
      </AnimatePresence>

      {/* Clean Centered Pill Composer */}
      <form
        onSubmit={handleSubmit}
        className="shrink-0 px-4 pb-4 pt-2 bg-paper"
      >
        <div className="max-w-3xl mx-auto space-y-2 relative">
          {formError && (
            <div role="alert" className="text-[12px] text-signal-error px-1">
              {formError}
            </div>
          )}

          {/* Hidden file input for + popover Upload files */}
          {onUploadVaultFiles && (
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
          )}

          {/* Smart DOI / arXiv Paste Detector Chip */}
          <AnimatePresence>
            {detectedIdentifier && onQuickImportIdentifier && (
              <motion.div
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 4 }}
                transition={COUNCIL_MOTION.springSnappy}
                data-testid="chat-smart-identifier-chip"
                className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-desk border border-accent/40 text-[12px]"
              >
                <button
                  type="button"
                  disabled={importingIdentifier}
                  onClick={() => {
                    setImportingIdentifier(true);
                    void onQuickImportIdentifier(detectedIdentifier.raw)
                      .then(() => {
                        setDismissedIdentifier(detectedIdentifier.raw);
                      })
                      .catch((err) => {
                        setFormError(
                          err instanceof Error ? err.message : 'Unable to import identifier.',
                        );
                      })
                      .finally(() => setImportingIdentifier(false));
                  }}
                  className="inline-flex items-center gap-2 text-left text-ink hover:text-accent transition-colors min-w-0 flex-1 disabled:opacity-60"
                >
                  {importingIdentifier ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-accent shrink-0" />
                  ) : (
                    <Link2 className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                  )}
                  <span className="truncate">
                    Detected {detectedIdentifier.kind}{' '}
                    <strong className="font-mono font-semibold">
                      {detectedIdentifier.label}
                    </strong>{' '}
                    — Import to Library &amp; Scope
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setDismissedIdentifier(detectedIdentifier.raw)}
                  aria-label="Dismiss detected identifier"
                  className="p-0.5 rounded text-ink-muted hover:text-ink shrink-0"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Live @ File & Folder Mention Autocomplete Popover */}
          <AnimatePresence>
            {mentionPopoverOpen && (
              <motion.div
                initial={COUNCIL_MOTION.popoverSpring.initial}
                animate={COUNCIL_MOTION.popoverSpring.animate}
                exit={COUNCIL_MOTION.popoverSpring.exit}
                transition={COUNCIL_MOTION.popoverSpring.transition}
                data-testid="chat-at-mention-popover"
                role="listbox"
                aria-label="Scope library file or folder"
                className="absolute left-0 right-0 bottom-full mb-2 z-40 popover-surface rounded-2xl p-1.5"
              >
                <div className="px-2.5 py-1 flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-faint">
                  <span>Scope Library File or Folder</span>
                  <span>↑↓ Navigate · Enter to scope</span>
                </div>
                {matchedMentions.map((item, idx) => {
                  const isActive = idx === mentionActiveIndex;
                  return (
                    <button
                      key={`${item.kind}-${item.id}`}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      onMouseEnter={() => setMentionActiveIndex(idx)}
                      onClick={() => handleSelectMention(item)}
                      className={`w-full text-left px-3 py-2 rounded-xl transition-colors flex items-center justify-between gap-2 ${
                        isActive ? 'bg-recessed text-ink' : 'hover:bg-desk text-ink-secondary'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {item.kind === 'folder' ? (
                          <Folder className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                        ) : (
                          <FileText className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                        )}
                        <span className="text-[12.5px] font-medium text-ink truncate">
                          {item.label}
                        </span>
                      </div>
                      <span className="shrink-0 px-1.5 py-0.5 rounded-md bg-desk border border-hairline font-mono text-[10px] text-ink-muted">
                        {item.kind === 'folder' ? `Folder · ${item.count}` : item.badge}
                      </span>
                    </button>
                  );
                })}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Live / Research Skills Popover */}
          <AnimatePresence>
            {skillsPopoverOpen && (
              <motion.div
                initial={COUNCIL_MOTION.popoverSpring.initial}
                animate={COUNCIL_MOTION.popoverSpring.animate}
                exit={COUNCIL_MOTION.popoverSpring.exit}
                transition={COUNCIL_MOTION.popoverSpring.transition}
                data-testid="chat-skills-popover"
                role="listbox"
                aria-label="Research skills"
                className="absolute left-0 right-0 bottom-full mb-2 z-40 popover-surface rounded-2xl p-1.5 max-h-72 overflow-y-auto"
              >
                <div className="px-2.5 py-1 flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-faint">
                  <span>Research Skills</span>
                  <span>↑↓ Navigate · Enter to use</span>
                </div>
                {matchedSkills.map((skill, idx) => {
                  const isActive = idx === skillActiveIndex;
                  return (
                    <button
                      key={skill.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      onMouseEnter={() => setSkillActiveIndex(idx)}
                      onClick={() => handleSelectSkill(skill)}
                      className={`w-full text-left px-3 py-2 rounded-xl transition-colors flex items-start justify-between gap-3 ${
                        isActive ? 'bg-recessed text-ink' : 'hover:bg-desk text-ink-secondary'
                      }`}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11.5px] font-semibold text-accent">
                            /{skill.slug}
                          </span>
                          <span className="text-[12.5px] font-medium text-ink truncate">
                            {skill.title}
                          </span>
                        </div>
                        <p className="text-[11.5px] text-ink-muted line-clamp-1">
                          {skill.description}
                        </p>
                      </div>
                      {skill.badge && (
                        <span className="shrink-0 px-1.5 py-0.5 rounded-md bg-desk border border-hairline font-mono text-[10px] text-ink-muted">
                          {skill.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Pasted file upload progress indicator */}
          <AnimatePresence>
            {pastingUploadLabel && (
              <motion.div
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 4 }}
                transition={COUNCIL_MOTION.springSnappy}
                data-testid="chat-paste-uploading-chip"
                className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-desk border border-hairline text-[12px] text-ink-secondary"
              >
                <Loader2 className="w-3.5 h-3.5 animate-spin text-accent shrink-0" aria-hidden="true" />
                <span className="truncate">{pastingUploadLabel}</span>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Large Paste Smart Action Chip (>= 2,500 chars) */}
          <AnimatePresence>
            {largePaste && onUploadVaultFiles && (
              <motion.div
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 4 }}
                transition={COUNCIL_MOTION.springSnappy}
                data-testid="chat-large-paste-chip"
                className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-desk border border-accent/40 text-[12px]"
              >
                <button
                  type="button"
                  disabled={savingLargePaste}
                  onClick={() => void handleSaveLargePasteAsMd()}
                  className="inline-flex items-center gap-2 text-left text-ink hover:text-accent transition-colors min-w-0 flex-1 disabled:opacity-60"
                >
                  {savingLargePaste ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-accent shrink-0" aria-hidden="true" />
                  ) : (
                    <FileText className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                  )}
                  <span className="truncate">
                    Large paste ({largePaste.charCount.toLocaleString()} chars) — Save as .md &amp; scope
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setLargePaste(null)}
                  aria-label="Dismiss large paste suggestion"
                  className="p-0.5 rounded text-ink-muted hover:text-ink shrink-0"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          <div
            onPaste={handleComposerPaste}
            className="pill-composer rounded-2xl"
          >
            {/* Individual Removable Scoped File Pills */}
            {scopedDocIds.length > 0 && (
              <div
                data-testid="chat-scoped-docs-pill"
                className="px-3.5 pt-2.5 pb-0.5 flex flex-wrap items-center gap-1.5"
              >
                {scopedDocIds.slice(0, 3).map((docId) => {
                  const doc = docsById.get(docId);
                  const label = doc ? doc.title || doc.filename : 'Library doc';
                  return (
                    <span
                      key={docId}
                      data-testid={`chat-scoped-chip-${docId}`}
                      className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full bg-accent-tint border border-accent/30 text-[11.5px] font-medium text-accent max-w-[190px]"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (doc && onOpenDocument) onOpenDocument(doc);
                          else if (onScopedDocIdsChange) {
                            setPlusMenuView('scope');
                            setPlusMenuOpen(true);
                          } else {
                            onOpenVault?.();
                          }
                        }}
                        title={`Open ${label}`}
                        className="inline-flex items-center gap-1.5 min-w-0 hover:underline"
                      >
                        <ScopedDocBadgeIcon doc={doc} />
                        <span className="truncate">{label}</span>
                      </button>
                      {(onScopedDocIdsChange || onClearScopedDocs) && (
                        <button
                          type="button"
                          onClick={() => {
                            if (onScopedDocIdsChange) {
                              onScopedDocIdsChange(scopedDocIds.filter((id) => id !== docId));
                            } else {
                              onClearScopedDocs?.();
                            }
                          }}
                          aria-label={`Remove ${label} from scope`}
                          className="p-0.5 rounded-full hover:bg-paper/60 transition-colors shrink-0"
                        >
                          <X className="w-3 h-3" aria-hidden="true" />
                        </button>
                      )}
                    </span>
                  );
                })}

                {scopedDocIds.length > 3 && (
                  <button
                    type="button"
                    onClick={() => {
                      if (onScopedDocIdsChange) {
                        setPlusMenuView('scope');
                        setPlusMenuOpen(true);
                      } else {
                        onOpenVault?.();
                      }
                    }}
                    className="px-2 py-0.5 rounded-full bg-desk border border-hairline text-[11px] font-mono text-ink-secondary hover:text-ink hover:border-hairline-strong transition-colors"
                  >
                    +{scopedDocIds.length - 3} more
                  </button>
                )}

                {onClearScopedDocs && scopedDocIds.length > 1 && (
                  <button
                    type="button"
                    data-testid="chat-clear-scoped-docs-btn"
                    onClick={onClearScopedDocs}
                    aria-label="Clear library document scope"
                    className="text-[11px] text-ink-muted hover:text-signal-error transition-colors px-1"
                  >
                    Clear
                  </button>
                )}
              </div>
            )}

            {/* Selected from Report Excerpt Card */}
            <AnimatePresence>
              {quotedExcerpt && (
                <motion.div
                  key={quotedExcerpt.id}
                  initial={{ opacity: 0, y: -4, height: 0 }}
                  animate={{ opacity: 1, y: 0, height: 'auto' }}
                  exit={{ opacity: 0, y: -4, height: 0 }}
                  transition={COUNCIL_MOTION.springSnappy}
                  className="overflow-hidden"
                >
                  <div className="px-3 pt-2.5 pb-0.5">
                    <div
                      data-testid="chat-quoted-excerpt-card"
                      className="relative overflow-hidden bg-desk border border-hairline rounded-xl pl-3.5 pr-2.5 py-2 space-y-1.5"
                    >
                      <span
                        aria-hidden="true"
                        className="absolute inset-y-0 left-0 w-[2.5px] bg-accent"
                      />
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Quote className="w-3 h-3 text-accent shrink-0" aria-hidden="true" />
                          <span className="text-[11px] font-medium text-ink shrink-0">
                            Selected from Report
                          </span>
                          {quotedExcerpt.sectionHeading && (
                            <span className="px-1.5 py-0.5 rounded-md bg-paper border border-hairline font-mono text-[10px] text-ink-muted truncate max-w-[180px]">
                              {quotedExcerpt.sectionHeading}
                            </span>
                          )}
                        </div>
                        {onClearQuotedExcerpt && (
                          <button
                            type="button"
                            onClick={onClearQuotedExcerpt}
                            aria-label="Clear selected report excerpt"
                            data-testid="chat-quoted-excerpt-clear"
                            className="p-0.5 rounded-md text-ink-muted hover:text-ink hover:bg-recessed transition-colors shrink-0"
                          >
                            <X className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                      <p className="font-editorial text-[12.5px] text-ink-secondary leading-snug line-clamp-3">
                        {quotedExcerpt.text}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {[
                          { mode: 'explain' as const, label: 'Explain simply' },
                          { mode: 'verify' as const, label: 'Verify claim' },
                          { mode: 'simplify' as const, label: 'Simplify' },
                          { mode: 'challenge' as const, label: 'Counter-evidence' },
                        ].map((action) => (
                          <button
                            key={action.mode}
                            type="button"
                            disabled={submitting || isOrchestrating}
                            data-testid={`chat-quoted-excerpt-action-${action.mode}`}
                            onClick={() => void handleQuotedQuickAction(action.mode)}
                            className="px-2 py-0.5 rounded-full bg-paper border border-hairline text-[11px] font-medium text-ink-secondary hover:text-accent hover:border-accent/40 transition-colors disabled:opacity-45"
                          >
                            {action.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Main input row: Left + circular menu + Auto-resizing textarea */}
            <div className="flex items-start gap-2 px-3 pt-2.5 pb-1.5">
              <div ref={plusMenuRef} className="relative pt-1 shrink-0">
                <motion.button
                  type="button"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  onClick={() => {
                    setPlusMenuOpen((v) => {
                      if (v) setPlusMenuView('menu');
                      return !v;
                    });
                  }}
                  aria-expanded={plusMenuOpen}
                  aria-haspopup="menu"
                  aria-label="Add files, sources, or research skills"
                  data-testid="chat-attach-vault-btn"
                  title="Upload files, import DOI/Zotero, scope docs, or run a skill"
                  className={`w-8 h-8 rounded-full border flex items-center justify-center transition-colors relative ${
                    plusMenuOpen
                      ? 'bg-ink text-paper border-ink'
                      : 'bg-desk border-hairline text-ink-secondary hover:text-ink hover:border-hairline-strong'
                  }`}
                >
                  {vaultUploading ? (
                    <Loader2 className="w-4 h-4 animate-spin text-accent" aria-hidden="true" />
                  ) : (
                    <Plus className="w-4 h-4" aria-hidden="true" />
                  )}
                  {scopedDocIds.length > 0 && !vaultUploading && (
                    <span
                      title={`${scopedDocIds.length} scoped doc${scopedDocIds.length === 1 ? '' : 's'}`}
                      className="absolute -top-1 -right-1 min-w-[15px] h-[15px] px-1 rounded-full bg-accent text-[9px] font-mono font-semibold text-white flex items-center justify-center"
                    >
                      {scopedDocIds.length}
                    </span>
                  )}
                </motion.button>

                <AnimatePresence>
                  {plusMenuOpen && (
                    <motion.div
                      initial={COUNCIL_MOTION.popoverSpring.initial}
                      animate={COUNCIL_MOTION.popoverSpring.animate}
                      exit={COUNCIL_MOTION.popoverSpring.exit}
                      transition={COUNCIL_MOTION.popoverSpring.transition}
                      className="absolute left-0 bottom-10 z-40"
                    >
                      {plusMenuView === 'scope' && onScopedDocIdsChange ? (
                        <InlineLibraryScopePopover
                          documents={documents}
                          collections={collections}
                          scopedDocIds={scopedDocIds}
                          onScopedDocIdsChange={onScopedDocIdsChange}
                          onBack={() => setPlusMenuView('menu')}
                          onClose={() => {
                            setPlusMenuOpen(false);
                            setPlusMenuView('menu');
                          }}
                          onOpenFullLibrary={onOpenVault}
                          onOpenDocument={onOpenDocument}
                        />
                      ) : (
                        <div
                          role="menu"
                          data-testid="chat-plus-popover"
                          className="w-64 popover-surface rounded-xl p-1.5 space-y-0.5"
                        >
                          {onUploadVaultFiles && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setPlusMenuOpen(false);
                                chatFileInputRef.current?.click();
                              }}
                              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                            >
                              <Paperclip className="w-4 h-4 text-ink-muted shrink-0" aria-hidden="true" />
                              <div className="min-w-0">
                                <div className="font-medium leading-tight">Upload files</div>
                                <div className="text-[11px] text-ink-muted">PDF, DOCX, XLSX, CSV, MD</div>
                              </div>
                            </button>
                          )}

                          {(onOpenImportModal || onOpenVault) && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setPlusMenuOpen(false);
                                if (onOpenImportModal) onOpenImportModal();
                                else onOpenVault?.();
                              }}
                              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                            >
                              <Upload className="w-4 h-4 text-ink-muted shrink-0" aria-hidden="true" />
                              <div className="min-w-0">
                                <div className="font-medium leading-tight">Import DOI / Zotero / BibTeX</div>
                                <div className="text-[11px] text-ink-muted">Pull papers directly to Library</div>
                              </div>
                            </button>
                          )}

                          {(onScopedDocIdsChange || onOpenVault) && (
                            <button
                              type="button"
                              role="menuitem"
                              data-testid="chat-scope-library-docs-btn"
                              onClick={() => {
                                if (onScopedDocIdsChange) {
                                  setPlusMenuView('scope');
                                } else {
                                  setPlusMenuOpen(false);
                                  onOpenVault?.();
                                }
                              }}
                              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                            >
                              <BookOpen className="w-4 h-4 text-ink-muted shrink-0" aria-hidden="true" />
                              <div className="min-w-0">
                                <div className="font-medium leading-tight">Scope library docs</div>
                                <div className="text-[11px] text-ink-muted">
                                  {vaultDocumentCount > 0
                                    ? `${vaultDocumentCount} indexed in library`
                                    : 'Ground chat in your files'}
                                </div>
                              </div>
                            </button>
                          )}

                          <div className="my-1 border-t border-hairline" />

                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setPlusMenuOpen(false);
                              setDraft('/');
                              window.requestAnimationFrame(() => textareaRef.current?.focus());
                            }}
                            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                          >
                            <Sparkles className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
                            <div className="min-w-0">
                              <div className="font-medium leading-tight">Use a Research Skill (/)</div>
                              <div className="text-[11px] text-ink-muted">Audit, Matrix, Peer Review…</div>
                            </div>
                          </button>
                        </div>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              <label htmlFor="chat-prompt-input" className="sr-only">
                Research topic or follow-up instruction
              </label>
              <textarea
                ref={textareaRef}
                id="chat-prompt-input"
                rows={1}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  setCursorPos(e.target.selectionStart ?? e.target.value.length);
                  if (formError) setFormError(null);
                }}
                onClick={(e) => {
                  setCursorPos(e.currentTarget.selectionStart ?? draft.length);
                }}
                onKeyUp={(e) => {
                  setCursorPos(e.currentTarget.selectionStart ?? draft.length);
                }}
                onKeyDown={handleKeyDown}
                placeholder={
                  quotedExcerpt
                    ? 'Ask anything about this report excerpt…'
                    : 'Ask anything, type / for skills, or @ to scope a file…'
                }
                className={`flex-1 min-w-0 resize-none bg-transparent py-1.5 text-[14px] text-ink placeholder:text-ink-faint focus:outline-none leading-relaxed transition-[max-height] duration-150 ${
                  composerExpanded ? 'max-h-[420px]' : 'max-h-[200px]'
                }`}
              />
            </div>

            {/* Bottom compact control row inside the pill */}
            <div className="px-3 pb-2.5 pt-1 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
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
                    className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full border border-hairline bg-desk text-[11px] font-mono text-ink-muted whitespace-nowrap select-none"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-accent" aria-hidden="true" />
                    {reasoningState.badgeLabel}
                  </span>
                ) : null}

                {/* Zero-lag Fast | Deep mode pill */}
                <ResearchModeToggle
                  value={researchMode}
                  onChange={onChangeResearchMode}
                  testId="research-mode-toggle"
                  fastTestId="research-mode-fast"
                  deepTestId="research-mode-deep"
                />
              </div>

              <div className="flex items-center gap-1.5 ml-auto shrink-0">
                {draftWordCount >= 20 && (
                  <span
                    data-testid="chat-word-token-estimator"
                    title={`Estimated ${draftWordCount} words (~${draftTokenEst} tokens)`}
                    className="font-mono text-[10.5px] tabular-nums text-ink-faint select-none px-1 hidden sm:inline"
                  >
                    {draftWordCount}w · ~{draftTokenEst} tok
                  </span>
                )}

                {showExpandToggle && (
                  <button
                    type="button"
                    onClick={() => setComposerExpanded((v) => !v)}
                    aria-label={composerExpanded ? 'Collapse composer' : 'Expand composer'}
                    title={composerExpanded ? 'Collapse composer height' : 'Expand composer for long briefs'}
                    data-testid="chat-composer-expand-btn"
                    className={`w-7 h-7 rounded-full border flex items-center justify-center transition-colors ${
                      composerExpanded
                        ? 'border-ink text-ink bg-recessed'
                        : 'border-transparent text-ink-muted hover:text-ink hover:bg-recessed'
                    }`}
                  >
                    {composerExpanded ? (
                      <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" />
                    ) : (
                      <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                  </button>
                )}

                <motion.button
                  type="button"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  onClick={() => setShowSearchSettings((v) => !v)}
                  aria-expanded={showSearchSettings}
                  aria-label="Search engine and model options"
                  title="Search engine & model customization"
                  className={`w-8 h-8 rounded-full border flex items-center justify-center transition-colors ${
                    showSearchSettings || selectedProvider !== 'auto'
                      ? 'border-ink text-ink bg-recessed'
                      : 'border-transparent text-ink-muted hover:text-ink hover:bg-recessed'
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
                    aria-label="Stop generation"
                    title={stopping ? 'Stopping…' : 'Stop generation'}
                    className="w-8 h-8 rounded-full bg-signal-error text-paper hover:opacity-90 transition-opacity disabled:opacity-50 flex items-center justify-center shrink-0"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                  </motion.button>
                ) : (
                  <motion.button
                    type="submit"
                    whileTap={COUNCIL_MOTION.tactileTap}
                    disabled={submitting || !draft.trim()}
                    aria-label={messages.length === 0 ? 'Start research' : 'Send message'}
                    title={messages.length === 0 ? 'Start research' : 'Send message'}
                    className="btn-ink w-8 h-8 rounded-full disabled:opacity-35 flex items-center justify-center shrink-0"
                  >
                    {submitting ? (
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <ArrowUp className="w-4 h-4" aria-hidden="true" />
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
        </div>
      </form>
    </section>
  );
});

