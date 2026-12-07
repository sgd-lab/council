import { memo, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CornerUpRight,
  FileCheck2,
  FileText,
  Globe,
  Loader2,
  Play,
  Search,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type {
  AgentActivityEvent,
  AgentTurnEntry,
  BoardMessage,
  CouncilMember,
  CouncilSession,
  ModelCatalogEntry,
} from '../council/types';
import { COUNCIL_MOTION } from '../design/motion';
import { ChessPieceIcon } from './ChessPieceIcon';
import { CustomSelect, type SelectOption } from './CustomSelect';
import { SiteLogo } from './SiteLogo';

interface SubAgentChatViewProps {
  member: CouncilMember;
  allMembers: CouncilMember[];
  models: ModelCatalogEntry[];
  session?: CouncilSession;
  nowLine?: string;
  onSelectAgent: (name: string) => void;
  onOpenReport?: () => void;
  onSwitchModel?: (name: string, model: string) => Promise<void>;
  onRunTurn?: (name: string) => Promise<void>;
  onSendDirectMessage?: (agentName: string, text: string) => Promise<void>;
}

const PROVIDER_SHORT: Record<string, string> = {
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
    return `${PROVIDER_SHORT[prov] ?? prov} · ${shortName}`;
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

const HANDOFF_META: Record<
  'assigned' | 'working' | 'submitted' | 'integrated',
  { label: string; cls: string }
> = {
  assigned: { label: 'Assigned', cls: 'bg-desk text-ink-muted border-hairline' },
  working: { label: 'Working', cls: 'bg-accent-tint text-signal-active border-hairline' },
  submitted: { label: 'Report Sent', cls: 'bg-done-tint text-signal-done border-done-border' },
  integrated: { label: 'Integrated', cls: 'bg-accent-tint text-accent border-hairline' },
};

const ROLE_LABELS: Record<CouncilMember['role'], string> = {
  coordinator: 'Parent Orchestrator',
  strategist: 'Strategist Sub-Agent',
  scout: 'Research Scout Sub-Agent',
  extractor: 'Extractor Sub-Agent',
  author: 'Author Sub-Agent',
  auditor: 'Citation Auditor Sub-Agent',
  monitor: 'Health Monitor Sub-Agent',
  narrator: 'Overview Narrator',
};

function formatDuration(ms?: number): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatClock(iso?: string): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(11, 19);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

type StreamItem =
  | { kind: 'activity'; id: string; timestamp: string; event: AgentActivityEvent }
  | { kind: 'turn'; id: string; timestamp: string; turn: AgentTurnEntry }
  | { kind: 'board'; id: string; timestamp: string; msg: BoardMessage };

export const SubAgentChatView = memo(function SubAgentChatView({
  member,
  allMembers,
  models,
  session,
  nowLine,
  onSelectAgent,
  onOpenReport,
  onSwitchModel,
  onRunTurn,
  onSendDirectMessage,
}: SubAgentChatViewProps) {
  const [expandedThoughts, setExpandedThoughts] = useState<Record<string, boolean>>({});
  const [headerThoughtOpen, setHeaderThoughtOpen] = useState(false);
  const [switchingModel, setSwitchingModel] = useState(false);
  const [runningTurn, setRunningTurn] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setHeaderThoughtOpen(false);
    setSendError(null);
  }, [member.name]);

  const liveMembers = useMemo(
    () =>
      allMembers.filter(
        (m) => m.state !== 'killed' && m.role !== 'narrator' && m.role !== 'monitor',
      ),
    [allMembers],
  );

  const modelOptions = useMemo<Array<SelectOption<string>>>(() => {
    const callable = models.filter((m) => m.available);
    const list = callable.some((m) => m.id === member.model)
      ? callable
      : [
          models.find((m) => m.id === member.model) ?? {
            id: member.model,
            label: member.model,
            shortLabel: formatModelBadge(member.model),
            provider: 'gemini' as const,
            tier: 'default' as const,
            available: true,
            supportedThinkingLevels: ['AUTO'],
            defaultThinkingLevel: 'AUTO',
            quotaRemaining: 100,
            quotaResets: '',
          },
          ...callable,
        ];
    return list.map((m) => ({
      value: m.id,
      label: m.shortLabel || formatModelBadge(m.id),
      meta: m.isFree ? `${PROVIDER_SHORT[m.provider ?? 'gemini'] ?? m.provider} · Free` : PROVIDER_SHORT[m.provider ?? 'gemini'] ?? m.provider,
      description: m.id,
    }));
  }, [models, member.model]);

  const timelineItems = useMemo<StreamItem[]>(() => {
    const items: StreamItem[] = [];
    const seenKeys = new Set<string>();

    const liveActivities = session?.liveActivities ?? [];
    for (const ev of liveActivities) {
      if (ev.agentName === member.name || ev.targetAgent === member.name) {
        items.push({ kind: 'activity', id: `act-${ev.id}`, timestamp: ev.timestamp, event: ev });
        seenKeys.add(`${ev.kind}:${ev.title.slice(0, 48)}`);
      }
    }

    for (const turn of member.conversation) {
      const dedupeKey = `${turn.kind ?? turn.role}:${(turn.title ?? turn.text).slice(0, 48)}`;
      if (seenKeys.has(dedupeKey)) continue;
      items.push({ kind: 'turn', id: `turn-${turn.id}`, timestamp: turn.timestamp, turn });
    }

    const board = session?.board ?? [];
    const mentionNeedle = `@${member.name.toLowerCase()}`;
    for (const msg of board) {
      const isDirectUserMsg =
        msg.author === 'user' && msg.text.toLowerCase().includes(mentionNeedle);
      const isFromCoordinatorToAgent =
        member.name !== 'coordinator' &&
        msg.author === 'coordinator' &&
        msg.text.toLowerCase().includes(mentionNeedle);
      if (isDirectUserMsg || isFromCoordinatorToAgent) {
        items.push({ kind: 'board', id: `board-${msg.seq}`, timestamp: msg.timestamp, msg });
      }
    }

    return items.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  }, [session?.liveActivities, session?.board, member.name, member.conversation]);

  useEffect(() => {
    if (member.state === 'working' || sending) {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [timelineItems.length, member.state, sending]);

  const handleModelChange = async (nextModel: string) => {
    if (!onSwitchModel || nextModel === member.model) return;
    setSwitchingModel(true);
    try {
      await onSwitchModel(member.name, nextModel);
    } finally {
      setSwitchingModel(false);
    }
  };

  const handleRunTurn = async () => {
    if (!onRunTurn || runningTurn || member.state === 'working' || member.state === 'killed') return;
    setRunningTurn(true);
    try {
      await onRunTurn(member.name);
    } finally {
      setRunningTurn(false);
    }
  };

  const handleSubmitDirect = async (e?: FormEvent) => {
    e?.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || !onSendDirectMessage || sending) return;
    setSendError(null);
    setSending(true);
    try {
      await onSendDirectMessage(member.name, trimmed);
      setDraft('');
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Unable to send message to sub-agent.');
    } finally {
      setSending(false);
    }
  };

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmitDirect();
    }
  };

  const statusText =
    member.state === 'working'
      ? 'Running live'
      : member.state === 'stalled'
        ? 'Stalled'
        : member.state === 'killed'
          ? 'Retired'
          : 'Ready';

  const statusColor =
    member.state === 'working'
      ? 'text-signal-active'
      : member.state === 'stalled'
        ? 'text-signal-error'
        : member.state === 'killed'
          ? 'text-ink-faint'
          : 'text-signal-done';

  return (
    <section
      aria-label={`Sub-agent chat for ${member.name}`}
      data-testid="sub-agent-chat-view"
      className="flex flex-col h-full min-h-0 bg-paper"
    >
      <div className="shrink-0 border-b border-hairline bg-desk px-4 py-2 flex items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Council pieces"
          className="flex items-center gap-1.5 overflow-x-auto min-w-0 py-0.5"
        >
          {liveMembers.map((m) => {
            const active = m.name === member.name;
            const isWorking = m.state === 'working';
            const dotCls = isWorking
              ? 'bg-signal-active'
              : m.handoffStatus === 'submitted' || m.handoffStatus === 'integrated' || m.turnCount > 0
                ? 'bg-signal-done'
                : 'bg-ink-faint';
            return (
              <button
                key={m.name}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`subagent-tab-${m.name}`}
                onClick={() => onSelectAgent(m.name)}
                className={`relative inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] whitespace-nowrap shrink-0 transition-colors ${
                  active ? 'text-ink' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="subagent-switcher-pill"
                    transition={COUNCIL_MOTION.springSnappy}
                    className="absolute inset-0 rounded-lg bg-elevated border border-hairline-strong shadow-xs"
                    aria-hidden="true"
                  />
                )}
                <span className={`relative z-10 w-1.5 h-1.5 rounded-full ${dotCls}`} aria-hidden="true" />
                <ChessPieceIcon piece={m.chessPiece} className="relative z-10 w-3 h-3 shrink-0" />
                <span className="relative z-10 font-mono font-semibold">{m.name}</span>
                <span className="relative z-10 font-mono text-[10px] text-ink-muted hidden sm:inline">
                  · {formatModelBadge(m.model)}
                </span>
              </button>
            );
          })}
        </div>

        {onOpenReport && (
          <button
            type="button"
            onClick={onOpenReport}
            className="btn-subtle inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-3 h-3" aria-hidden="true" />
            <span>Report</span>
          </button>
        )}
      </div>

      <header className="shrink-0 border-b border-hairline px-5 py-3.5 bg-paper space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex items-center gap-2.5">
            <div
              className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${
                member.state === 'working'
                  ? 'radar-ring border-signal-active/45 bg-accent-tint text-signal-active'
                  : member.name === 'coordinator'
                    ? 'border-ink bg-ink text-paper'
                    : 'border-hairline bg-desk text-ink'
              }`}
            >
              <ChessPieceIcon piece={member.chessPiece} className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-mono text-[14.5px] font-semibold text-ink tracking-tight truncate">
                  {member.name}
                </h2>
                <span className="text-[11.5px] text-ink-muted truncate">
                  {ROLE_LABELS[member.role] || member.role}
                </span>
                <span className={`inline-flex items-center gap-1 text-[11px] font-mono font-medium ${statusColor}`}>
                  {member.state === 'working' && (
                    <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                  )}
                  {statusText}
                </span>
                {member.handoffStatus && (
                  <span
                    className={`inline-flex items-center px-1.5 py-0.5 rounded border font-mono text-[10px] font-medium ${HANDOFF_META[member.handoffStatus].cls}`}
                  >
                    {HANDOFF_META[member.handoffStatus].label}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[11.5px] text-ink-muted">
                <span className="truncate">{member.currentAction || nowLine || member.title}</span>
                {member.ownedSections.length > 0 && (
                  <span className="font-mono text-[10.5px] text-ink-faint">
                    · sections: {member.ownedSections.join(', ')}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onSwitchModel && member.state !== 'killed' ? (
              <CustomSelect
                ariaLabel={`Assigned model for ${member.name}`}
                value={member.model}
                options={modelOptions}
                size="sm"
                align="right"
                minMenuWidth="w-64"
                disabled={switchingModel || member.state === 'working'}
                onChange={(val) => void handleModelChange(val)}
              />
            ) : (
              <span
                data-testid="subagent-actual-model"
                className="rounded-lg border border-hairline bg-desk px-2.5 py-1 font-mono text-[11px] text-ink"
              >
                {formatModelBadge(member.model)}
              </span>
            )}

            {onRunTurn && member.state !== 'killed' && (
              <motion.button
                type="button"
                whileTap={COUNCIL_MOTION.tactileTap}
                onClick={() => void handleRunTurn()}
                disabled={runningTurn || member.state === 'working'}
                className="btn-subtle h-8 inline-flex items-center gap-1.5 px-3 text-[11.5px] font-medium rounded-lg disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {runningTurn || member.state === 'working' ? (
                  <Loader2 className="w-3 h-3 animate-spin text-accent" aria-hidden="true" />
                ) : (
                  <Play className="w-3 h-3 text-ink" aria-hidden="true" />
                )}
                <span>{member.state === 'working' ? 'Running…' : 'Wake / Run'}</span>
              </motion.button>
            )}
          </div>
        </div>

        {(member.lastSearchQuery || member.lastThought) && (
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {member.lastSearchQuery && (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-desk px-2 py-0.5 font-mono text-[10.5px] text-ink max-w-md truncate">
                <Search className="w-3 h-3 text-accent shrink-0" aria-hidden="true" />
                <span className="truncate">{member.lastSearchQuery}</span>
              </span>
            )}
            {member.lastThought && (
              <button
                type="button"
                onClick={() => setHeaderThoughtOpen((v) => !v)}
                className="inline-flex items-center gap-1 font-mono text-[10.5px] text-accent hover:underline"
              >
                <Brain className="w-3 h-3" aria-hidden="true" />
                <span>{headerThoughtOpen ? 'Hide latest thought' : 'Inspect latest thought'}</span>
              </button>
            )}
          </div>
        )}

        <AnimatePresence initial={false}>
          {headerThoughtOpen && member.lastThought && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={COUNCIL_MOTION.springDrawer}
              className="overflow-hidden"
            >
              <div className="rounded-xl border border-hairline bg-desk px-3.5 py-2.5 text-[12px] text-ink-secondary leading-relaxed whitespace-pre-wrap">
                {member.lastThought}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-7 py-5 bg-desk/50">
        <div className="max-w-3xl mx-auto space-y-3.5">
          <div className="rounded-xl border border-hairline bg-paper px-4 py-3 space-y-1">
            <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] uppercase tracking-[0.06em] text-ink-muted">
              <span>Assigned Scope &amp; Startup Brief</span>
              <span>{formatModelBadge(member.model)}</span>
            </div>
            <p className="text-[12.5px] text-ink-secondary leading-relaxed">{member.brief}</p>
          </div>

          {timelineItems.length === 0 ? (
            <div className="rounded-2xl border border-hairline bg-paper py-12 px-6 text-center space-y-2">
              <p className="font-editorial text-[17px] font-medium text-ink">
                {member.name} is standing by
              </p>
              <p className="text-[12.5px] text-ink-muted max-w-md mx-auto">
                Send a direct instruction below or trigger a research run to see this agent’s live delegations, thinking process, web searches, and delivered report.
              </p>
            </div>
          ) : (
            timelineItems.map((item) => {
              if (item.kind === 'board') {
                const isUser = item.msg.author === 'user';
                return (
                  <div
                    key={item.id}
                    className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[85%] rounded-2xl border px-4 py-3 space-y-1 ${
                        isUser
                          ? 'bg-ink text-paper border-ink'
                          : 'bg-paper text-ink border-hairline'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3 font-mono text-[10.5px] opacity-75">
                        <span>{isUser ? 'You' : `${item.msg.author} → ${member.name}`}</span>
                        <span className="tabular-nums">
                          #{item.msg.seq} · {formatClock(item.timestamp)}
                        </span>
                      </div>
                      <p className="text-[13px] leading-relaxed whitespace-pre-wrap">
                        {item.msg.text}
                      </p>
                    </div>
                  </div>
                );
              }

              if (item.kind === 'activity') {
                const ev = item.event;
                const durLabel = formatDuration(ev.durationMs);
                const isThoughtOpen =
                  expandedThoughts[item.id] ?? (ev.kind === 'thinking' && ev.status === 'running');
                const isIncomingDelegation =
                  ev.kind === 'delegation' && ev.targetAgent === member.name;

                if (isIncomingDelegation) {
                  return (
                    <div
                      key={item.id}
                      className="rounded-2xl border border-hairline bg-paper px-4 py-3.5 space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-accent">
                          <CornerUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>
                            {ev.agentName} → {member.name} · Task Delegation
                          </span>
                        </span>
                        <div className="flex items-center gap-1.5">
                          <span className="rounded border border-hairline bg-desk px-1.5 py-0.5 text-[10px] text-ink-secondary">
                            {formatModelBadge(ev.model)}
                          </span>
                          <span className="text-[10.5px] text-ink-faint tabular-nums">
                            {formatClock(ev.timestamp)}
                          </span>
                        </div>
                      </div>
                      <div className="text-[13px] font-medium text-ink">{ev.title}</div>
                      {ev.detail && (
                        <p className="text-[12.5px] text-ink-secondary leading-relaxed whitespace-pre-wrap">
                          {ev.detail}
                        </p>
                      )}
                    </div>
                  );
                }

                return (
                  <div
                    key={item.id}
                    className={`rounded-2xl border px-4 py-3.5 space-y-2 ${
                      ev.kind === 'handoff_report'
                        ? 'bg-done-tint/35 border-done-border'
                        : ev.kind === 'error'
                          ? 'bg-error-tint border-error-border'
                          : 'bg-paper border-hairline'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0 font-mono text-[11px]">
                        {ev.status === 'running' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-signal-active shrink-0" />
                        ) : ev.kind === 'thinking' ? (
                          <Brain className="w-3.5 h-3.5 text-accent shrink-0" />
                        ) : ev.kind === 'search' ? (
                          <Search className="w-3.5 h-3.5 text-accent shrink-0" />
                        ) : ev.kind === 'handoff_report' ? (
                          <FileCheck2 className="w-3.5 h-3.5 text-signal-done shrink-0" />
                        ) : ev.kind === 'synthesis' ? (
                          <Sparkles className="w-3.5 h-3.5 text-signal-done shrink-0" />
                        ) : ev.kind === 'audit' ? (
                          <ShieldCheck className="w-3.5 h-3.5 text-signal-warn shrink-0" />
                        ) : ev.kind === 'read' ? (
                          <BookOpen className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                        ) : ev.kind === 'error' ? (
                          <AlertCircle className="w-3.5 h-3.5 text-signal-error shrink-0" />
                        ) : (
                          <FileText className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                        )}
                        <span className="font-semibold text-ink">{ev.agentName}</span>
                        {ev.targetAgent && (
                          <span className="inline-flex items-center gap-1 text-ink-muted">
                            <ArrowRight className="w-3 h-3" aria-hidden="true" />
                            <span>{ev.targetAgent}</span>
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 font-mono tabular-nums shrink-0">
                        <span
                          data-testid="activity-model-badge"
                          className="rounded border border-hairline bg-desk px-1.5 py-0.5 text-[10px] font-medium text-ink-secondary"
                        >
                          {formatModelBadge(ev.model)}
                        </span>
                        {durLabel && (
                          <span className="text-[10.5px] text-ink-muted">{durLabel}</span>
                        )}
                        <span className="text-[10.5px] text-ink-faint">
                          {formatClock(ev.timestamp)}
                        </span>
                      </div>
                    </div>

                    <div className="text-[13px] font-medium text-ink leading-snug">{ev.title}</div>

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
                      <div className="flex flex-wrap items-center gap-1.5">
                        {ev.sources.map((src, idx) => (
                          <a
                            key={`${item.id}-s-${idx}`}
                            href={src.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-desk hover:bg-paper hover:border-hairline-strong px-2 py-1 text-[11px] text-ink-secondary hover:text-accent transition-colors max-w-[280px]"
                          >
                            <SiteLogo url={src.url} label={src.domain} size="xs" />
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
                              [item.id]: !isThoughtOpen,
                            }))
                          }
                          aria-expanded={isThoughtOpen}
                          className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-[11.5px] hover:bg-recessed/60 transition-colors"
                        >
                          <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                            <Brain className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                            <span>
                              {ev.status === 'running'
                                ? 'Thinking…'
                                : durLabel
                                  ? `Thought for ${durLabel}`
                                  : 'Thought process'}
                            </span>
                          </span>
                          {isThoughtOpen ? (
                            <ChevronDown className="w-3.5 h-3.5 text-ink-muted" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-ink-muted" />
                          )}
                        </button>
                        {isThoughtOpen && (
                          <div className="px-3.5 py-2.5 border-t border-hairline bg-paper text-[12px] text-ink-secondary leading-relaxed whitespace-pre-wrap">
                            {ev.thoughtText || ev.detail || 'Reasoning in progress…'}
                          </div>
                        )}
                      </div>
                    )}

                    {ev.kind === 'handoff_report' && (
                      <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums text-[11px] text-ink-secondary">
                        <CheckCircle2 className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
                        {ev.sectionSlug && <span className="text-ink font-medium">{ev.sectionSlug}</span>}
                        {typeof ev.wordCount === 'number' && (
                          <span>{ev.wordCount.toLocaleString()} words</span>
                        )}
                        {typeof ev.citationCount === 'number' && (
                          <span>{ev.citationCount} citations</span>
                        )}
                      </div>
                    )}

                    {ev.detail && ev.kind !== 'thinking' && (
                      <p className="text-[12.5px] text-ink-secondary leading-relaxed whitespace-pre-wrap">
                        {ev.detail}
                      </p>
                    )}
                  </div>
                );
              }

              const turn = item.turn;
              const isUserTurn = turn.role === 'user';
              return (
                <div
                  key={item.id}
                  className={`rounded-2xl border px-4 py-3 space-y-1.5 ${
                    isUserTurn
                      ? 'bg-desk border-hairline'
                      : 'bg-paper border-hairline'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10.5px] text-ink-muted">
                    <span className="uppercase font-medium text-ink">
                      {turn.title || turn.toolName || turn.role}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {(turn.model || member.model) && (
                        <span className="rounded border border-hairline bg-desk px-1.5 py-0.5 text-[10px]">
                          {formatModelBadge(turn.model || member.model)}
                        </span>
                      )}
                      <span className="tabular-nums">{formatClock(turn.timestamp)}</span>
                    </div>
                  </div>
                  {turn.searchQuery && (
                    <div className="inline-flex items-center gap-1.5 rounded border border-hairline bg-desk px-2 py-0.5 font-mono text-[11px] text-ink">
                      <Globe className="w-3 h-3 text-accent" aria-hidden="true" />
                      <span>{turn.searchQuery}</span>
                    </div>
                  )}
                  <p className="text-[12.5px] text-ink-secondary leading-relaxed whitespace-pre-wrap break-words">
                    {turn.text}
                  </p>
                </div>
              );
            })
          )}
          <div ref={scrollEndRef} />
        </div>
      </div>

      {onSendDirectMessage && member.state !== 'killed' && (
        <form
          onSubmit={handleSubmitDirect}
          data-testid="subagent-direct-composer"
          className="shrink-0 border-t border-hairline bg-paper px-5 py-3.5 space-y-2"
        >
          {sendError && (
            <div role="alert" className="text-[12px] text-signal-error">
              {sendError}
            </div>
          )}
          <div className="composer-shell rounded-xl flex items-end gap-2 px-3 py-2">
            <label htmlFor="subagent-chat-input" className="sr-only">
              Message {member.name} directly
            </label>
            <textarea
              id="subagent-chat-input"
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleComposerKeyDown}
              disabled={sending}
              placeholder={`Message @${member.name} directly (e.g., dig deeper into unit economics or verify a claim)…`}
              className="flex-1 resize-none bg-transparent text-[13px] text-ink placeholder:text-ink-faint focus:outline-none leading-relaxed"
            />
            <motion.button
              type="submit"
              whileTap={COUNCIL_MOTION.tactileTap}
              disabled={sending || !draft.trim()}
              className="btn-ink inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-[12px] font-medium disabled:opacity-45 shrink-0"
            >
              {sending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{sending ? 'Sending…' : 'Send'}</span>
            </motion.button>
          </div>
        </form>
      )}
    </section>
  );
});
