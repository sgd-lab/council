import { useEffect, useMemo, useState, type FormEvent } from 'react';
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
import { ChessPieceIcon } from './ChessPieceIcon';
import { SubAgentChatView } from './SubAgentChatView';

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
  queued: { label: 'Queued', color: 'text-[#6C7486]' },
  active: { label: 'Active', color: 'text-[#1D4ED8]' },
  blocked: { label: 'Blocked', color: 'text-[#B91C1C]' },
  review: { label: 'Review', color: 'text-[#B45309]' },
  done: { label: 'Done', color: 'text-[#15803D]' },
  failed: { label: 'Failed', color: 'text-[#B91C1C]' },
};

const ATT_SEVERITY_COLOR: Record<NarratorAttentionItem['severity'], string> = {
  high: 'text-[#B91C1C]',
  med: 'text-[#B45309]',
  low: 'text-[#6C7486]',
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

export function OverviewView({
  session,
  models = [],
  vaultDocumentCount = 0,
  onJumpToSeq,
  onRelayFeedback,
  onOpenSpawnModal,
  onRunMonitorTick,
  onRunPieceTurn,
  onSwitchPieceModel,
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

  // Keep selectedAgentName valid when switching sessions
  useEffect(() => {
    if (!session.members.some((m) => m.name === selectedAgentName)) {
      const coord = session.members.find((m) => m.name === 'coordinator');
      setSelectedAgentName(coord?.name ?? session.members[0]?.name ?? 'coordinator');
    }
  }, [session.id, session.members, selectedAgentName]);

  const selectedMember = useMemo(
    () =>
      session.members.find((m) => m.name === selectedAgentName) ??
      session.members.find((m) => m.name === 'coordinator') ??
      session.members[0] ??
      null,
    [session.members, selectedAgentName],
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
    if (session.members.some((m) => m.name === name)) {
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
            ? 'bg-white border-[#D0D5DD] shadow-[0_1px_2px_rgba(17,19,23,0.04)]'
            : 'bg-transparent border-transparent hover:bg-white/75 hover:border-[#E6E8EE]'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-5 h-5 rounded flex items-center justify-center shrink-0 ${
                active
                  ? 'bg-[#111317] text-white'
                  : 'bg-[#EEF0F3] text-[#343A46]'
              }`}
            >
              <ChessPieceIcon piece={member.chessPiece} className="w-3 h-3" />
            </span>
            <span
              className={`font-mono text-[12px] truncate ${
                active ? 'font-semibold text-[#111317]' : 'font-medium text-[#2F3643]'
              }`}
            >
              {member.name}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums text-[10.5px]">
            {isWorking ? (
              <Loader2 className="w-3 h-3 text-[#1D4ED8] animate-spin" aria-label="Working" />
            ) : hasAuditFlag ? (
              <span className="text-[#B45309] font-semibold">{flaggedCitations} flag</span>
            ) : evCount > 0 ? (
              <span className="text-[#6C7486]">{evCount} src</span>
            ) : isRoot ? (
              <span className="text-[#6C7486]">parent</span>
            ) : null}
          </div>
        </div>

        <div className="mt-1 pl-7 flex items-center justify-between gap-2">
          <span className="font-mono text-[10.5px] text-[#525A6A] truncate">
            {shortModelLabel(member.model, modelNameMap)}
          </span>
        </div>
        <div className="mt-0.5 pl-7 text-[11px] text-[#8A92A4] truncate">
          {lastStepCaption(member, view.now?.[member.name])}
        </div>
      </button>
    );
  };

  return (
    <div
      data-testid="overview-command-studio"
      className="h-full min-h-0 flex flex-col bg-white overflow-hidden"
    >
      {/* Compact Two-Row Single-Elevation Command Strip (Zero Wrapping / Zero Squeezing) */}
      <header className="shrink-0 border-b border-[#E4E7EC] bg-white px-4 sm:px-5 py-2.5 space-y-2">
        {/* Row 1: Uncluttered Title + Single-Line Tabular Telemetry */}
        <div className="flex items-baseline justify-between gap-4 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <h1 className="font-editorial text-[16.5px] sm:text-[17.5px] font-medium tracking-[-0.02em] text-[#111317] truncate">
              {view.goal.title}
            </h1>
            {workingCount > 0 && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1D4ED8] whitespace-nowrap shrink-0">
                <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                {workingCount} live
              </span>
            )}
          </div>
          <div className="hidden xl:flex items-center gap-2 text-[11px] font-mono tabular-nums text-[#6C7486] whitespace-nowrap shrink-0">
            <span className="text-[#111317] font-semibold">
              {session.researchMode === 'fast' ? 'Fast' : 'Deep'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="text-[#343A46] font-medium">
              Phase {view.phase.index}/{view.phase.total} · {view.phase.label}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="text-[#111317] font-semibold">{verifiedCitations}/{session.citations.length}</strong> verified
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {session.evidence.length} src{vaultDocumentCount > 0 ? ` (+${vaultDocumentCount} Vault)` : ''}
            </span>
            <span aria-hidden="true">·</span>
            <span>{liveMembers.length} agents</span>
            <span aria-hidden="true">·</span>
            <span>{(session.report?.wordCount ?? 0).toLocaleString()}w</span>
          </div>
        </div>

        {/* Row 2: Segmented View Switcher + Compact Action Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="Orchestration views"
            className="inline-flex items-center rounded-lg border border-[#E4E7EC] bg-[#F5F6F8] p-0.5"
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
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11.5px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    isSelected
                      ? 'bg-white text-[#111317] shadow-[0_1px_2px_rgba(17,19,23,0.06)]'
                      : 'text-[#6C7486] hover:text-[#111317]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  {tab.label}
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
                  <Loader2 className="w-3 h-3 animate-spin text-[#1D4ED8]" aria-hidden="true" />
                ) : (
                  <Cpu className="w-3 h-3 text-[#111317]" aria-hidden="true" />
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
                  <Loader2 className="w-3 h-3 animate-spin text-[#1D4ED8]" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="w-3 h-3 text-[#15803D]" aria-hidden="true" />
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
                  <Loader2 className="w-3 h-3 animate-spin text-[#1D4ED8]" aria-hidden="true" />
                ) : (
                  <Zap className="w-3 h-3 text-[#111317]" aria-hidden="true" />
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

      {/* ==================================================================== */}
      {/* TAB 1: SUB-AGENT STUDIO (Fast Master-Detail Hierarchy + Live Chat)   */}
      {/* ==================================================================== */}
      {activeTab === 'studio' && (
        <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
          {/* Left Hierarchy Rail */}
          <aside
            aria-label="Sub-agent hierarchy"
            className="w-full md:w-[244px] shrink-0 border-b md:border-b-0 md:border-r border-[#E4E7EC] bg-[#FAFBFD] flex flex-col min-h-0 max-h-[260px] md:max-h-none"
          >
            {/* Configured API Model Pool Collapsible Strip */}
            <div className="shrink-0 border-b border-[#EAECF0] px-3 py-2.5">
              <button
                type="button"
                aria-expanded={poolExpanded}
                onClick={() => setPoolExpanded((v) => !v)}
                className="w-full flex items-center justify-between gap-2 text-left text-[11.5px] font-medium text-[#343A46] hover:text-[#111317]"
              >
                <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                  <Cpu className="w-3.5 h-3.5 text-[#525A6A] shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    Configured Model Pool ({configuredModels.length})
                  </span>
                </span>
                {poolExpanded ? (
                  <ChevronDown className="w-3.5 h-3.5 text-[#8A92A4] shrink-0" aria-hidden="true" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-[#8A92A4] shrink-0" aria-hidden="true" />
                )}
              </button>

              {poolExpanded && (
                <div className="mt-2 pt-2 border-t border-[#EAECF0] space-y-1.5">
                  {configuredModels.length === 0 ? (
                    <p className="text-[11px] text-[#B45309] leading-snug">
                      No API-key models available yet. Add a Gemini or Coarena API key in Sources &amp; Models.
                    </p>
                  ) : (
                    <ul className="space-y-1">
                      {configuredModels.map((m) => (
                        <li
                          key={m.id}
                          className="flex items-center justify-between gap-2 text-[11px] font-mono text-[#343A46]"
                        >
                          <span className="truncate">{m.shortLabel || m.label}</span>
                          <span className="text-[#8A92A4] shrink-0">{m.provider || 'gemini'}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {onAllocateModels && (
                    <button
                      type="button"
                      onClick={() => void onAllocateModels()}
                      disabled={allocateBusy}
                      className="w-full mt-1.5 py-1 px-2 rounded-md border border-[#E4E7EC] bg-white hover:bg-[#F5F6F8] text-[11px] font-medium text-[#111317] inline-flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <RefreshCw className={`w-3 h-3 ${allocateBusy ? 'animate-spin' : ''}`} aria-hidden="true" />
                      Re-allocate from API pool
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Parent → Child Sub-Agent Tree */}
            <div className="flex-1 min-h-0 overflow-y-auto px-2.5 py-2.5 space-y-3">
              {coordinatorMember && (
                <div className="space-y-1">
                  <div className="px-2 text-[10.5px] font-mono uppercase tracking-[0.06em] text-[#8A92A4]">
                    Parent Orchestrator
                  </div>
                  {renderAgentTreeButton(coordinatorMember, true)}
                </div>
              )}

              {subAgentGroups.map((group) => (
                <div key={group.id} className="space-y-1">
                  <div className="px-2 text-[10.5px] font-mono uppercase tracking-[0.06em] text-[#8A92A4] flex items-center justify-between">
                    <span>{group.label}</span>
                    <span className="tabular-nums">{group.members.length}</span>
                  </div>
                  <div className="ml-2 pl-2 border-l border-[#E2E6EE] space-y-0.5">
                    {group.members.map((m) => renderAgentTreeButton(m))}
                  </div>
                </div>
              ))}
            </div>

            {/* Compact Attention Banner (when an audit flag exists) */}
            {view.attention.length > 0 && (
              <div className="shrink-0 border-t border-[#EAECF0] px-3 py-2.5 bg-[#FFFBEB]/60 space-y-1">
                <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[#B45309]">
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
                <p className="text-[11px] text-[#525A6A] line-clamp-2 leading-snug">
                  {view.attention[0].short?.title || view.attention[0].title}
                </p>
              </div>
            )}
          </aside>

          {/* Right Pane: Read-Only Live Sub-Agent Chat Stream */}
          <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-white">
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
              <div className="flex-1 flex items-center justify-center p-8 text-[13px] text-[#6C7486]">
                Select a sub-agent to inspect its live thinking, search, and handoff stream.
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 2: LIVE MAP (Clean Hierarchical Parent → Sub-Agent Topology)     */}
      {/* ==================================================================== */}
      {activeTab === 'map' && (
        <div className="flex-1 min-h-0 overflow-y-auto bg-[#F8F9FB] px-5 sm:px-8 py-6">
          <div className="max-w-5xl mx-auto space-y-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="text-[14.5px] font-semibold text-[#111317]">
                  Parent → Sub-Agent Execution Hierarchy
                </h2>
                <p className="text-[12.5px] text-[#6C7486]">
                  Click any agent to open its live read-only thinking, search, and handoff stream.
                </p>
              </div>
              <span className="font-mono text-[11.5px] tabular-nums text-[#6C7486]">
                {configuredModels.length} configured API model{configuredModels.length === 1 ? '' : 's'} · Synced #{view.as_of_seq}
              </span>
            </div>

            {/* Tier 0: Parent Coordinator */}
            {coordinatorMember && (
              <div className="flex flex-col items-center">
                <button
                  type="button"
                  onClick={() => handleOpenSubAgent(coordinatorMember.name)}
                  className="w-full max-w-md text-left rounded-xl border border-[#111317]/25 bg-white hover:border-[#111317] px-4 py-3.5 transition-colors shadow-[0_1px_2px_rgba(17,19,23,0.04)]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-7 h-7 rounded-lg bg-[#111317] text-white flex items-center justify-center shrink-0">
                        <ChessPieceIcon piece={coordinatorMember.chessPiece} className="w-3.5 h-3.5" />
                      </span>
                      <div className="min-w-0">
                        <div className="font-mono text-[13px] font-semibold text-[#111317] truncate">
                          {coordinatorMember.name}
                        </div>
                        <div className="text-[11px] text-[#6C7486]">Parent Orchestrator</div>
                      </div>
                    </div>
                    <span className="font-mono text-[11px] text-[#1D4ED8] inline-flex items-center gap-1 shrink-0">
                      Open chat
                      <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                    </span>
                  </div>
                  <div className="mt-2.5 pt-2 border-t border-[#EEF0F3] flex items-center justify-between gap-2 text-[11.5px] font-mono">
                    <span className="text-[#111317] truncate">
                      {shortModelLabel(coordinatorMember.model, modelNameMap)}
                    </span>
                    <span className="text-[#6C7486] tabular-nums shrink-0">
                      {coordinatorMember.conversation.length} steps
                    </span>
                  </div>
                </button>
                {/* Crisp vertical trunk connector */}
                <div className="w-px h-6 bg-[#CBD2DF]" aria-hidden="true" />
              </div>
            )}

            {/* Tiered Sub-Agent Lanes */}
            <div className="space-y-5">
              {subAgentGroups.map((group) => (
                <div key={group.id} className="space-y-2.5">
                  <div className="flex items-center gap-3">
                    <span className="text-[11px] font-mono uppercase tracking-[0.06em] text-[#6C7486] whitespace-nowrap">
                      {group.label}
                    </span>
                    <span className="h-px flex-1 bg-[#E4E7EC]" aria-hidden="true" />
                    <span className="text-[11px] font-mono tabular-nums text-[#8A92A4]">
                      {group.members.length} sub-agent{group.members.length === 1 ? '' : 's'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {group.members.map((m) => {
                      const evCount = evidenceCountByAgent.get(m.name) ?? 0;
                      const isWorking = m.state === 'working';
                      const handoffCount = m.conversation.filter((e) => e.kind === 'handoff').length;
                      return (
                        <button
                          key={m.name}
                          type="button"
                          onClick={() => handleOpenSubAgent(m.name)}
                          className={`text-left rounded-xl border bg-white px-4 py-3.5 transition-colors hover:border-[#111317]/60 ${
                            isWorking ? 'border-[#1D4ED8]/50' : 'border-[#E4E7EC]'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="w-6 h-6 rounded-md bg-[#F2F4F7] text-[#111317] flex items-center justify-center shrink-0">
                                <ChessPieceIcon piece={m.chessPiece} className="w-3.5 h-3.5" />
                              </span>
                              <div className="min-w-0">
                                <div className="font-mono text-[12.5px] font-semibold text-[#111317] truncate">
                                  {m.name}
                                </div>
                                <div className="text-[11px] text-[#6C7486] truncate">
                                  {m.title}
                                </div>
                              </div>
                            </div>
                            {isWorking ? (
                              <Loader2 className="w-3.5 h-3.5 text-[#1D4ED8] animate-spin shrink-0" />
                            ) : (
                              <ArrowUpRight className="w-3.5 h-3.5 text-[#8A92A4] shrink-0" aria-hidden="true" />
                            )}
                          </div>

                          <div className="mt-2.5 text-[12px] text-[#525A6A] line-clamp-2 leading-snug">
                            {lastStepCaption(m, view.now?.[m.name])}
                          </div>

                          <div className="mt-3 pt-2 border-t border-[#F2F4F7] flex items-center justify-between gap-2 font-mono text-[11px]">
                            <span className="text-[#111317] truncate">
                              {shortModelLabel(m.model, modelNameMap)}
                            </span>
                            <span className="text-[#6C7486] tabular-nums shrink-0">
                              {evCount > 0 ? `${evCount} src` : `${m.conversation.length} steps`}
                              {handoffCount > 0 ? ` · ↑${handoffCount}` : ''}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 3: EXECUTION FEED (Workstreams, Attention, Handoffs & Prefs)     */}
      {/* ==================================================================== */}
      {activeTab === 'feed' && (
        <div className="flex-1 min-h-0 overflow-y-auto bg-[#F8F9FB] px-5 sm:px-7 py-5">
          <div className="max-w-5xl mx-auto space-y-5">
            {/* Attention Queue */}
            {view.attention.length > 0 && (
              <section
                aria-labelledby="attention-heading"
                className="rounded-xl border border-[#E4E7EC] bg-white overflow-hidden"
              >
                <div className="px-5 py-3 border-b border-[#EEF0F3] flex items-baseline justify-between">
                  <h2 id="attention-heading" className="text-[13.5px] font-semibold text-[#111317]">
                    Attention Queue
                  </h2>
                  <span className="text-[11.5px] font-mono tabular-nums text-[#6C7486]">
                    {view.attention.length} open
                  </span>
                </div>
                <div className="divide-y divide-[#EEF0F3]">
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
                          <span className="text-[#6C7486]">
                            {item.refs
                              .map((r) => (r.seq ? `#${r.seq}` : r.member))
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </div>
                        <div className="text-[13.5px] font-medium text-[#111317]">
                          {item.short?.title || item.title}
                        </div>
                        <p className="text-[12.5px] text-[#525A6A]">{item.why}</p>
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
                            <ArrowUpRight className="w-3 h-3 text-[#6C7486]" aria-hidden="true" />
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Workstreams & Board Handoff Feed Split */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <section className="rounded-xl border border-[#E4E7EC] bg-white overflow-hidden">
                <div className="px-5 py-3 border-b border-[#EEF0F3] flex items-baseline justify-between">
                  <h2 className="text-[13.5px] font-semibold text-[#111317]">
                    Active Workstreams
                  </h2>
                  <span className="text-[11px] font-mono tabular-nums text-[#6C7486]">
                    {view.workstreams.length} tracks
                  </span>
                </div>
                <div className="divide-y divide-[#F2F4F7]">
                  {view.workstreams.length === 0 ? (
                    <div className="p-5 text-[12.5px] text-[#6C7486]">
                      No workstreams recorded yet.
                    </div>
                  ) : (
                    view.workstreams.map((ws) => {
                      const st = WS_STATE_STYLE[ws.state];
                      return (
                        <div key={ws.id} className="px-5 py-3 flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-[13px] font-medium text-[#111317] truncate">
                                {ws.short?.title || ws.title}
                              </span>
                              {ws.owners[0] && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenSubAgent(ws.owners[0])}
                                  className="font-mono text-[11px] text-[#1D4ED8] hover:underline whitespace-nowrap"
                                >
                                  {ws.owners[0]}
                                </button>
                              )}
                            </div>
                            <p className="text-[12px] text-[#6C7486] mt-0.5">
                              {ws.short?.line || ws.note}
                            </p>
                          </div>
                          <div className="flex items-center gap-2 font-mono tabular-nums text-[11.5px] shrink-0">
                            {ws.progress && (
                              <span className="text-[#8A92A4]">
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

              <section className="rounded-xl border border-[#E4E7EC] bg-white overflow-hidden">
                <div className="px-5 py-3 border-b border-[#EEF0F3] flex items-baseline justify-between">
                  <h2 className="text-[13.5px] font-semibold text-[#111317]">
                    Recent Inter-Agent Handoffs
                  </h2>
                  {onRunMonitorTick && (
                    <button
                      type="button"
                      onClick={() => void onRunMonitorTick()}
                      disabled={monitorBusy}
                      className="text-[11.5px] font-mono text-[#525A6A] hover:text-[#111317] disabled:opacity-50"
                    >
                      {monitorBusy ? 'Checking…' : 'Check Stalls'}
                    </button>
                  )}
                </div>
                <div className="divide-y divide-[#F2F4F7] max-h-[380px] overflow-y-auto">
                  {[...session.board].reverse().slice(0, 12).map((msg) => (
                    <div key={msg.seq} className="px-5 py-3 space-y-1">
                      <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <button
                            type="button"
                            onClick={() => handleOpenSubAgent(msg.author)}
                            className="font-semibold text-[#111317] hover:text-[#1D4ED8] truncate"
                          >
                            {msg.author}
                          </button>
                          <span className="text-[#8A92A4]">#{msg.channel}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => onJumpToSeq(msg.seq)}
                          className="text-[#1D4ED8] hover:underline tabular-nums shrink-0"
                        >
                          #{msg.seq}
                        </button>
                      </div>
                      <p className="text-[12px] text-[#525A6A] line-clamp-2 leading-relaxed">
                        {msg.text}
                      </p>
                    </div>
                  ))}
                </div>
              </section>
            </div>

            {/* Collapsible Narrator Overview Preferences */}
            <section className="rounded-xl border border-[#E4E7EC] bg-white overflow-hidden">
              <button
                type="button"
                aria-expanded={prefsOpen}
                onClick={() => setPrefsOpen((v) => !v)}
                className="w-full px-5 py-3 flex items-center justify-between gap-2 text-left hover:bg-[#FAFBFD] transition-colors"
              >
                <span className="text-[13px] font-semibold text-[#111317]">
                  Narrator Overview Preferences (prefs.md)
                </span>
                <span className="inline-flex items-center gap-2 text-[11.5px] font-mono text-[#6C7486]">
                  <span>{session.prefs.length} rule{session.prefs.length === 1 ? '' : 's'}</span>
                  {prefsOpen ? (
                    <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                </span>
              </button>

              {prefsOpen && (
                <div className="border-t border-[#EEF0F3] px-5 py-4 space-y-3">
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
                        className="flex-1 bg-[#F8F9FB] focus:bg-white border border-[#E4E7EC] focus:border-[#111317]/40 rounded-lg px-3 py-1.5 text-[12.5px] text-[#111317] placeholder:text-[#8A92A4] focus:outline-none"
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
                      <label className="inline-flex items-center gap-2 text-[11.5px] text-[#525A6A] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={saveAsDefault}
                          onChange={(e) => setSaveAsDefault(e.target.checked)}
                          className="rounded border-[#D0D5DD] accent-[#111317]"
                        />
                        Apply as default across all councils
                      </label>
                      {feedbackError && (
                        <span className="text-[11.5px] text-[#B91C1C]" role="alert">
                          {feedbackError}
                        </span>
                      )}
                    </div>
                  </form>
                  {session.prefs.length > 0 && (
                    <ul className="pt-2 border-t border-[#EEF0F3] space-y-1 text-[11.5px] font-mono text-[#343A46]">
                      {session.prefs.map((rule, idx) => (
                        <li key={idx}>- {rule}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
