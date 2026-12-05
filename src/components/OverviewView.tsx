import { memo, useEffect, useMemo, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Cpu,
  GitBranch,
  Loader2,
  MessageSquareText,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import type {
  CouncilMember,
  CouncilSession,
  ModelCatalogEntry,
  NarratorAttentionItem,
  NarratorWorkstream,
} from '../council/types';
import { COUNCIL_MOTION } from '../design/motion';
import { ChessPieceIcon } from './ChessPieceIcon';
import { SubAgentChatView } from './SubAgentChatView';
import { LiveOrchestrationGraph } from './LiveOrchestrationGraph';

interface OverviewViewProps {
  session: CouncilSession;
  models?: ModelCatalogEntry[];
  vaultDocumentCount?: number;
  onJumpToSeq: (seq: number) => void;
  onOpenPieceByName: (name: string) => void;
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

type StudioTab = 'studio' | 'map' | 'feed';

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

function shortModelLabel(modelId: string, modelMap: Map<string, string>): string {
  const full = modelMap.get(modelId) || modelId;
  return full.replace(/^Coarena\s*·\s*/i, '');
}

function lastStepCaption(member: CouncilMember, nowLine?: string): string {
  if (member.state === 'working') return 'Thinking & executing…';
  const last = member.conversation[member.conversation.length - 1];
  if (last?.title) return last.title;
  if (nowLine) return nowLine;
  if (last?.text) return last.text.slice(0, 64);
  return 'Ready';
}

export const OverviewView = memo(function OverviewView({
  session,
  models = [],
  vaultDocumentCount = 0,
  onJumpToSeq,
  onOpenPieceByName,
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
  const [activeTab, setActiveTab] = useState<StudioTab>('studio');
  const [selectedAgentName, setSelectedAgentName] = useState<string>('coordinator');
  const [poolExpanded, setPoolExpanded] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [feedbackText, setFeedbackText] = useState('');
  const [saveAsDefault, setSaveAsDefault] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);

  const liveMembers = useMemo(
    () => session.members.filter((m) => m.state !== 'killed'),
    [session.members],
  );

  const memberByName = useMemo(() => {
    const map = new Map<string, CouncilMember>();
    for (const m of session.members) map.set(m.name, m);
    return map;
  }, [session.members]);

  useEffect(() => {
    if (!memberByName.has(selectedAgentName)) {
      const coord = memberByName.get('coordinator');
      setSelectedAgentName(coord?.name ?? session.members[0]?.name ?? 'coordinator');
    }
  }, [session.id, memberByName, session.members, selectedAgentName]);

  const selectedMember = useMemo(
    () =>
      memberByName.get(selectedAgentName) ??
      memberByName.get('coordinator') ??
      session.members[0] ??
      null,
    [memberByName, selectedAgentName, session.members],
  );

  const modelNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of models) map.set(m.id, m.shortLabel || m.label);
    return map;
  }, [models]);

  const configuredModels = useMemo(() => models.filter((m) => m.available), [models]);

  const coordinatorMember = useMemo(
    () => liveMembers.find((m) => m.name === 'coordinator') ?? null,
    [liveMembers],
  );

  const subAgentGroups = useMemo(() => {
    const children = liveMembers.filter((m) => m.name !== 'coordinator');
    const scouts = children.filter((m) => m.role === 'scout' || m.role === 'extractor');
    const authors = children.filter((m) => m.role === 'author' || m.role === 'strategist');
    const auditors = children.filter((m) => m.role === 'auditor');
    const observers = children.filter((m) => m.role === 'monitor' || m.role === 'narrator');
    return [
      { id: 'scouts', label: 'Research Scouts', members: scouts },
      { id: 'authors', label: 'Synthesis Authors', members: authors },
      { id: 'auditors', label: 'Citation Auditor', members: auditors },
      { id: 'observers', label: 'Council Observers', members: observers },
    ].filter((g) => g.members.length > 0);
  }, [liveMembers]);

  const evidenceCountByAgent = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ev of session.evidence) {
      counts.set(ev.retrievedBy, (counts.get(ev.retrievedBy) ?? 0) + 1);
    }
    return counts;
  }, [session.evidence]);

  const { view } = session;
  const verifiedCitations = session.citations.filter((c) => c.verdict === 'verified').length;
  const flaggedCitations = session.citations.filter(
    (c) => c.verdict === 'unsupported' || c.verdict === 'contradicted',
  ).length;
  const workingCount = liveMembers.filter((m) => m.state === 'working').length;

  const handleOpenSubAgent = (name: string) => {
    if (memberByName.has(name)) {
      setSelectedAgentName(name);
      setActiveTab('studio');
    }
  };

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

  const renderAgentTreeButton = (member: CouncilMember, isRoot = false) => {
    const active = selectedMember?.name === member.name;
    const isWorking = member.state === 'working';
    const hasAuditFlag = member.role === 'auditor' && flaggedCitations > 0;
    const evCount = evidenceCountByAgent.get(member.name) ?? 0;

    return (
      <button
        key={member.name}
        type="button"
        onClick={() => setSelectedAgentName(member.name)}
        aria-current={active ? 'true' : undefined}
        data-agent-rail-item={member.name}
        className={`w-full text-left rounded-lg px-2.5 py-2 transition-colors border ${
          active
            ? 'bg-paper border-hairline-strong shadow-xs'
            : 'bg-transparent border-transparent hover:bg-paper/75 hover:border-hairline'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-5 h-5 rounded flex items-center justify-center shrink-0 ${
                isWorking
                  ? 'radar-ring bg-accent-tint text-signal-active'
                  : active
                    ? 'bg-ink text-paper'
                    : 'bg-recessed text-ink-secondary'
              }`}
            >
              <ChessPieceIcon piece={member.chessPiece} className="w-3 h-3" />
            </span>
            <span
              className={`font-mono text-[12px] truncate ${
                active ? 'font-semibold text-ink' : 'font-medium text-ink-secondary'
              }`}
            >
              {member.name}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums text-[10.5px]">
            {isWorking ? (
              <Loader2 className="w-3 h-3 text-signal-active animate-spin" aria-label="Working" />
            ) : hasAuditFlag ? (
              <span className="text-signal-warn font-semibold">{flaggedCitations} flag</span>
            ) : evCount > 0 ? (
              <span className="text-ink-muted">{evCount} src</span>
            ) : isRoot ? (
              <span className="text-ink-muted">parent</span>
            ) : null}
          </div>
        </div>

        <div className="mt-1 pl-7 flex items-center justify-between gap-2">
          <span className="font-mono text-[10.5px] text-ink-muted truncate">
            {shortModelLabel(member.model, modelNameMap)}
          </span>
        </div>
        <div className="mt-0.5 pl-7 text-[11px] text-ink-faint truncate">
          {lastStepCaption(member, view.now?.[member.name])}
        </div>
      </button>
    );
  };

  return (
    <div
      data-testid="overview-command-studio"
      className="h-full min-h-0 flex flex-col bg-paper overflow-hidden"
    >
      {/* Compact Two-Row Single-Elevation Command Strip */}
      <header className="shrink-0 border-b border-hairline bg-paper px-4 sm:px-5 py-2.5 space-y-2">
        {/* Row 1: Title + Single-Line Tabular Telemetry */}
        <div className="flex items-baseline justify-between gap-4 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <h1 className="font-editorial text-[16.5px] sm:text-[17.5px] font-medium tracking-[-0.02em] text-ink truncate">
              {view.goal.title}
            </h1>
            {workingCount > 0 && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-signal-active whitespace-nowrap shrink-0">
                <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                {workingCount} live
              </span>
            )}
          </div>
          <div className="hidden xl:flex items-center gap-2 text-[11px] font-mono tabular-nums text-ink-muted whitespace-nowrap shrink-0">
            <span className="text-ink font-semibold">
              {session.researchMode === 'fast' ? 'Fast' : 'Deep'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="text-ink-secondary font-medium">
              Phase {view.phase.index}/{view.phase.total} · {view.phase.label}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="text-ink font-semibold">
                {verifiedCitations}/{session.citations.length}
              </strong>{' '}
              verified
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {session.evidence.length} src
              {vaultDocumentCount > 0 ? ` (+${vaultDocumentCount} Vault)` : ''}
            </span>
            <span aria-hidden="true">·</span>
            <span>{liveMembers.length} agents</span>
            <span aria-hidden="true">·</span>
            <span>{(session.report?.wordCount ?? 0).toLocaleString()}w</span>
          </div>
        </div>

        {/* Row 2: Segmented View Switcher with layoutId + Compact Action Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="Orchestration views"
            className="inline-flex items-center rounded-lg border border-hairline bg-desk p-0.5"
          >
            {(
              [
                { id: 'studio', label: 'Sub-Agent Studio', icon: MessageSquareText },
                { id: 'map', label: 'Live Map', icon: GitBranch },
                { id: 'feed', label: 'Execution Feed', icon: Activity },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const isSelected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setActiveTab(tab.id)}
                  data-testid={`overview-tab-${tab.id}`}
                  className={`relative inline-flex items-center gap-1.5 px-2.5 py-1 text-[11.5px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    isSelected ? 'text-ink' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {isSelected && (
                    <motion.span
                      layoutId="overview-studio-tab"
                      transition={COUNCIL_MOTION.springSnappy}
                      className="absolute inset-0 rounded-md bg-elevated border border-hairline-strong shadow-xs"
                      aria-hidden="true"
                    />
                  )}
                  <Icon className="relative z-10 w-3.5 h-3.5" aria-hidden="true" />
                  <span className="relative z-10">{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onAllocateModels && (
              <button
                type="button"
                onClick={() => void onAllocateModels()}
                disabled={allocateBusy}
                className="btn-subtle h-7 inline-flex items-center gap-1.5 px-2.5 text-[11.5px] font-medium rounded-lg disabled:opacity-50 whitespace-nowrap shrink-0"
                title="Pull configured API-key models and assign optimal models across all sub-agents"
              >
                {allocateBusy ? (
                  <Loader2 className="w-3 h-3 animate-spin text-accent" aria-hidden="true" />
                ) : (
                  <Cpu className="w-3 h-3 text-ink" aria-hidden="true" />
                )}
                Auto-Assign
              </button>
            )}
            {onRunCitationAudit && (
              <button
                type="button"
                onClick={() => void onRunCitationAudit()}
                disabled={auditBusy}
                className="btn-subtle h-7 inline-flex items-center gap-1.5 px-2.5 text-[11.5px] font-medium rounded-lg disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {auditBusy ? (
                  <Loader2 className="w-3 h-3 animate-spin text-accent" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="w-3 h-3 text-signal-done" aria-hidden="true" />
                )}
                Audit
              </button>
            )}
            {onWakeAllPieces && (
              <button
                type="button"
                onClick={() => void onWakeAllPieces()}
                disabled={wakeAllBusy}
                className="btn-subtle h-7 inline-flex items-center gap-1.5 px-2.5 text-[11.5px] font-medium rounded-lg disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {wakeAllBusy ? (
                  <Loader2 className="w-3 h-3 animate-spin text-accent" aria-hidden="true" />
                ) : (
                  <Zap className="w-3 h-3 text-ink" aria-hidden="true" />
                )}
                Wake All
              </button>
            )}
            {onOpenSpawnModal && (
              <button
                type="button"
                onClick={onOpenSpawnModal}
                className="btn-ink h-7 inline-flex items-center gap-1 px-2.5 text-[11.5px] font-medium rounded-lg whitespace-nowrap shrink-0"
              >
                <Plus className="w-3 h-3" aria-hidden="true" />
                Spawn
              </button>
            )}
          </div>
        </div>
      </header>

      {/* TAB 1: SUB-AGENT STUDIO */}
      {activeTab === 'studio' && (
        <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
          <aside
            aria-label="Sub-agent hierarchy"
            className="w-full md:w-[244px] shrink-0 border-b md:border-b-0 md:border-r border-hairline bg-desk flex flex-col min-h-0 max-h-[260px] md:max-h-none"
          >
            <div className="shrink-0 border-b border-hairline px-3 py-2.5">
              <button
                type="button"
                aria-expanded={poolExpanded}
                onClick={() => setPoolExpanded((v) => !v)}
                className="w-full flex items-center justify-between gap-2 text-left text-[11.5px] font-medium text-ink-secondary hover:text-ink transition-colors"
              >
                <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                  <Cpu className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    Configured Model Pool ({configuredModels.length})
                  </span>
                </span>
                {poolExpanded ? (
                  <ChevronDown className="w-3.5 h-3.5 text-ink-faint shrink-0" aria-hidden="true" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-ink-faint shrink-0" aria-hidden="true" />
                )}
              </button>

              <AnimatePresence initial={false}>
                {poolExpanded && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.16 }}
                    className="overflow-hidden"
                  >
                    <div className="mt-2 pt-2 border-t border-hairline space-y-1.5">
                      {configuredModels.length === 0 ? (
                        <p className="text-[11px] text-signal-warn leading-snug">
                          No API-key models available yet. Add a Gemini or Coarena API key in Sources &amp; Models.
                        </p>
                      ) : (
                        <ul className="space-y-1">
                          {configuredModels.map((m) => (
                            <li
                              key={m.id}
                              className="flex items-center justify-between gap-2 text-[11px] font-mono text-ink-secondary"
                            >
                              <span className="truncate">{m.shortLabel || m.label}</span>
                              <span className="text-ink-faint shrink-0">{m.provider || 'gemini'}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      {onAllocateModels && (
                        <button
                          type="button"
                          onClick={() => void onAllocateModels()}
                          disabled={allocateBusy}
                          className="btn-subtle w-full mt-1.5 py-1 px-2 rounded-md text-[11px] font-medium inline-flex items-center justify-center gap-1.5"
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${allocateBusy ? 'animate-spin' : ''}`}
                            aria-hidden="true"
                          />
                          Re-allocate from API pool
                        </button>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto px-2.5 py-2.5 space-y-3">
              {coordinatorMember && (
                <div className="space-y-1">
                  <div className="px-2 text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-faint">
                    Parent Orchestrator
                  </div>
                  {renderAgentTreeButton(coordinatorMember, true)}
                </div>
              )}

              {subAgentGroups.map((group) => (
                <div key={group.id} className="space-y-1">
                  <div className="px-2 text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-faint flex items-center justify-between">
                    <span>{group.label}</span>
                    <span className="tabular-nums">{group.members.length}</span>
                  </div>
                  <div className="ml-2 pl-2 border-l border-hairline space-y-0.5">
                    {group.members.map((m) => renderAgentTreeButton(m))}
                  </div>
                </div>
              ))}
            </div>

            {view.attention.length > 0 && (
              <div className="shrink-0 border-t border-hairline px-3 py-2.5 bg-warn-tint/70 space-y-1">
                <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-signal-warn">
                  <span className="inline-flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                    {view.attention.length} Open Review Flag
                  </span>
                  {view.attention[0].refs.find((r) => r.seq)?.seq && (
                    <button
                      type="button"
                      onClick={() =>
                        onJumpToSeq(view.attention[0].refs.find((r) => r.seq)!.seq!)
                      }
                      className="font-mono hover:underline"
                    >
                      #{view.attention[0].refs.find((r) => r.seq)!.seq}
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-ink-secondary line-clamp-2 leading-snug">
                  {view.attention[0].short?.title || view.attention[0].title}
                </p>
              </div>
            )}
          </aside>

          <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-paper">
            {selectedMember ? (
              <SubAgentChatView
                member={selectedMember}
                allMembers={session.members}
                models={models}
                nowLine={view.now?.[selectedMember.name]}
                onSelectAgent={handleOpenSubAgent}
                onSwitchModel={onSwitchPieceModel}
                onRunTurn={onRunPieceTurn}
              />
            ) : (
              <div className="flex-1 flex items-center justify-center p-8 text-[13px] text-ink-muted">
                Select a sub-agent to inspect its live thinking, search, and handoff stream.
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: LIVE MAP — Interactive LiveOrchestrationGraph with Flow Dashes & Spring Focus */}
      {activeTab === 'map' && (
        <div className="flex-1 min-h-0 overflow-y-auto bg-desk px-4 sm:px-6 py-5">
          <div className="max-w-6xl mx-auto">
            <LiveOrchestrationGraph
              session={session}
              models={models}
              onOpenPieceByName={onOpenPieceByName}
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
          </div>
        </div>
      )}

      {/* TAB 3: EXECUTION FEED */}
      {activeTab === 'feed' && (
        <div className="flex-1 min-h-0 overflow-y-auto bg-desk px-5 sm:px-7 py-5">
          <div className="max-w-5xl mx-auto space-y-5">
            {view.attention.length > 0 && (
              <section
                aria-labelledby="attention-heading"
                className="rounded-xl border border-hairline bg-paper overflow-hidden"
              >
                <div className="px-5 py-3 border-b border-hairline flex items-baseline justify-between">
                  <h2 id="attention-heading" className="text-[13.5px] font-semibold text-ink">
                    Attention Queue
                  </h2>
                  <span className="text-[11.5px] font-mono tabular-nums text-ink-muted">
                    {view.attention.length} open
                  </span>
                </div>
                <div className="divide-y divide-hairline">
                  {view.attention.map((item) => (
                    <div
                      key={item.id}
                      className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 text-[11px] font-mono">
                          <span className={`font-semibold ${ATT_SEVERITY_COLOR[item.severity]}`}>
                            {item.severity} · {item.kind}
                          </span>
                          <span className="text-ink-muted">
                            {item.refs
                              .map((r) => (r.seq ? `#${r.seq}` : r.member))
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </div>
                        <div className="text-[13.5px] font-medium text-ink">
                          {item.short?.title || item.title}
                        </div>
                        <p className="text-[12.5px] text-ink-secondary">{item.why}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {item.actions.map((act, idx) => (
                          <button
                            key={`${item.id}-act-${idx}`}
                            type="button"
                            onClick={() => {
                              if (act.type === 'board_post') {
                                onJumpToSeq(Number(act.target));
                              } else if (act.type === 'open_conv') {
                                handleOpenSubAgent(String(act.target));
                              }
                            }}
                            className="btn-subtle inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-medium rounded-lg whitespace-nowrap shrink-0"
                          >
                            {act.label}
                            <ArrowUpRight className="w-3 h-3 text-ink-muted" aria-hidden="true" />
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <section className="rounded-xl border border-hairline bg-paper overflow-hidden">
                <div className="px-5 py-3 border-b border-hairline flex items-baseline justify-between">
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
                                  onClick={() => handleOpenSubAgent(ws.owners[0])}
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
                          <div className="flex items-center gap-2 font-mono tabular-nums text-[11.5px] shrink-0">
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

              <section className="rounded-xl border border-hairline bg-paper overflow-hidden">
                <div className="px-5 py-3 border-b border-hairline flex items-baseline justify-between">
                  <h2 className="text-[13.5px] font-semibold text-ink">
                    Recent Inter-Agent Handoffs
                  </h2>
                  {onRunMonitorTick && (
                    <button
                      type="button"
                      onClick={() => void onRunMonitorTick()}
                      disabled={monitorBusy}
                      className="text-[11.5px] font-mono text-ink-muted hover:text-ink disabled:opacity-50"
                    >
                      {monitorBusy ? 'Checking…' : 'Check Stalls'}
                    </button>
                  )}
                </div>
                <div className="divide-y divide-hairline max-h-[380px] overflow-y-auto">
                  {[...session.board].reverse().slice(0, 12).map((msg) => (
                    <div key={msg.seq} className="px-5 py-3 space-y-1">
                      <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <button
                            type="button"
                            onClick={() => handleOpenSubAgent(msg.author)}
                            className="font-semibold text-ink hover:text-accent truncate"
                          >
                            {msg.author}
                          </button>
                          <span className="text-ink-faint">#{msg.channel}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => onJumpToSeq(msg.seq)}
                          className="text-accent hover:underline tabular-nums shrink-0"
                        >
                          #{msg.seq}
                        </button>
                      </div>
                      <p className="text-[12px] text-ink-secondary line-clamp-2 leading-relaxed">
                        {msg.text}
                      </p>
                    </div>
                  ))}
                </div>
              </section>
            </div>

            {/* Collapsible Narrator Overview Preferences */}
            <section className="rounded-xl border border-hairline bg-paper overflow-hidden">
              <button
                type="button"
                aria-expanded={prefsOpen}
                onClick={() => setPrefsOpen((v) => !v)}
                className="w-full px-5 py-3 flex items-center justify-between gap-2 text-left hover:bg-desk/60 transition-colors"
              >
                <span className="text-[13px] font-semibold text-ink">
                  Narrator Overview Preferences (prefs.md)
                </span>
                <span className="inline-flex items-center gap-2 text-[11.5px] font-mono text-ink-muted">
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
                              className="rounded border-hairline-strong accent-[var(--c-accent)]"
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
        </div>
      )}
    </div>
  );
});
