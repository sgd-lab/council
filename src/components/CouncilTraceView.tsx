import { lazy, memo, Suspense, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Activity,
  Bot,
  Cpu,
  DollarSign,
  GitBranch,
  History,
  Loader2,
  MessageSquareText,
  Plus,
  ScrollText,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import type {
  BoardMessage,
  CouncilMember,
  CouncilSession,
  CouncilSummary,
  LlmProviderStatus,
  ModelCatalogEntry,
  ProviderKeySummary,
  SessionUsageSummary,
} from '../council/types';
import type { CouncilUsage } from '../council/client';

const OverviewView = lazy(() =>
  import('./OverviewView').then((m) => ({ default: m.OverviewView })),
);
const BoardView = lazy(() =>
  import('./BoardView').then((m) => ({ default: m.BoardView })),
);
const SubAgentChatView = lazy(() =>
  import('./SubAgentChatView').then((m) => ({ default: m.SubAgentChatView })),
);
const RunTimelineView = lazy(() =>
  import('./runs/RunTimelineView').then((m) => ({ default: m.RunTimelineView })),
);
const ResearchProtocolPanel = lazy(() =>
  import('./protocol/ResearchProtocolPanel').then((m) => ({ default: m.ResearchProtocolPanel })),
);

export type CouncilTraceSubView = 'overview' | 'board' | 'agents' | 'timeline' | 'protocol';

export interface CouncilTraceViewProps {
  session: CouncilSession;
  summaries: CouncilSummary[];
  models: ModelCatalogEntry[];
  llmProviders: LlmProviderStatus[];
  apiKeys: ProviderKeySummary[];
  vaultDocumentCount: number;
  subView: CouncilTraceSubView;
  onChangeSubView: (sub: CouncilTraceSubView) => void;
  selectedChannel: string;
  highlightedSeq: number | null;
  activeSubAgentMember: CouncilMember | null;
  usage: CouncilUsage | SessionUsageSummary | null;
  onSetBudget: (budgetUsd: number | null) => Promise<void> | void;
  onSelectSession: (id: string) => void;
  onSelectChannel: (channel: string) => void;
  onJumpToSeq: (seq: number) => void;
  onOpenPieceByName: (name: string) => void;
  onOpenSubAgentChat: (name?: string) => void;
  onOpenSettings: () => void;
  onOpenReport: () => void;
  onRelayFeedback: (feedback: string, isDefault: boolean) => Promise<void>;
  onPostMessage: (text: string, channel: string) => Promise<void>;
  onCreateChannel: (channel: string, topic: string) => Promise<void>;
  onSendDirectSubAgentMessage: (agentName: string, text: string) => Promise<void>;
  onOpenSpawnModal: () => void;
  onRunMonitorTick: () => Promise<void>;
  onRunPieceTurn: (name: string) => Promise<void>;
  onSwitchPieceModel: (name: string, model: string) => Promise<void>;
  onWakeAllPieces: () => Promise<void>;
  onRunCitationAudit: () => Promise<void>;
  onAllocateModels: () => Promise<void>;
  monitorBusy: boolean;
  auditBusy: boolean;
  wakeAllBusy: boolean;
  allocateBusy: boolean;
  onPrependOlderBoard?: (councilId: string, older: BoardMessage[]) => void;
}

function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function formatUsd(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '$0.00';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

function SubViewFallback({ label }: { label: string }) {
  return (
    <div className="flex-1 min-h-0 flex items-center justify-center bg-desk p-8">
      <div className="inline-flex items-center gap-2 rounded-xl border border-hairline bg-paper px-4 py-2 text-[12px] font-mono text-ink-muted">
        <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" />
        Loading {label}…
      </div>
    </div>
  );
}

export const CouncilTraceView = memo(function CouncilTraceView(props: CouncilTraceViewProps) {
  const {
    session,
    summaries,
    models,
    llmProviders,
    apiKeys,
    vaultDocumentCount,
    subView,
    onChangeSubView,
    selectedChannel,
    highlightedSeq,
    activeSubAgentMember,
    usage,
    onSetBudget,
    onSelectSession,
    onSelectChannel,
    onJumpToSeq,
    onOpenPieceByName,
    onOpenSubAgentChat,
    onOpenSettings,
    onOpenReport,
    onRelayFeedback,
    onPostMessage,
    onCreateChannel,
    onSendDirectSubAgentMessage,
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
    onPrependOlderBoard,
  } = props;

  const effectiveUsage = usage ?? session.usageSummary ?? null;
  const totalTokens = effectiveUsage?.totalTokens ?? 0;
  const promptTokens = effectiveUsage?.promptTokens ?? 0;
  const completionTokens = effectiveUsage?.completionTokens ?? 0;
  const cachedTokens = effectiveUsage?.cachedTokens ?? 0;
  const costUsd =
    (effectiveUsage as SessionUsageSummary | null)?.totalCostUsd ??
    (effectiveUsage as CouncilUsage | null)?.costUsd ??
    0;
  const budgetCapUsd =
    (effectiveUsage as SessionUsageSummary | null)?.budgetCapUsd ??
    (effectiveUsage as CouncilUsage | null)?.budgetUsd ??
    session.budgetCapUsd ??
    null;

  const [budgetDraft, setBudgetDraft] = useState<string>(
    budgetCapUsd != null ? String(budgetCapUsd) : '',
  );
  const [budgetSaving, setBudgetSaving] = useState(false);

  // C-37: keep budgetDraft synchronized when switching sessions or updating cap
  useEffect(() => {
    setBudgetDraft(budgetCapUsd != null ? String(budgetCapUsd) : '');
  }, [session.id, budgetCapUsd]);

  const budgetFraction = useMemo(() => {
    if (budgetCapUsd == null || budgetCapUsd <= 0) return null;
    return costUsd / budgetCapUsd;
  }, [costUsd, budgetCapUsd]);

  const topAgents = useMemo(() => {
    const byAgent = effectiveUsage?.byAgent;
    if (!byAgent) return [];
    return Object.entries(byAgent)
      .map(([name, bucket]) => ({
        name,
        tokens:
          (bucket as { totalTokens?: number; tokens?: number }).totalTokens ??
          (bucket as { tokens?: number }).tokens ??
          0,
        costUsd: bucket.costUsd ?? 0,
      }))
      .sort((a, b) => b.costUsd - a.costUsd || b.tokens - a.tokens)
      .slice(0, 4);
  }, [effectiveUsage?.byAgent]);

  const maxAgentCost = useMemo(
    () => Math.max(0.0001, ...topAgents.map((a) => a.costUsd)),
    [topAgents],
  );

  const handleBudgetSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = budgetDraft.trim();
    const parsed = trimmed === '' ? null : Number(trimmed);
    if (parsed !== null && (!Number.isFinite(parsed) || parsed < 0)) return;
    setBudgetSaving(true);
    try {
      await onSetBudget(parsed);
    } finally {
      setBudgetSaving(false);
    }
  };

  const handleClearBudget = async () => {
    setBudgetDraft('');
    setBudgetSaving(true);
    try {
      await onSetBudget(null);
    } finally {
      setBudgetSaving(false);
    }
  };

  const barColor =
    budgetFraction == null
      ? 'bg-accent'
      : budgetFraction >= 1
        ? 'bg-signal-error'
        : budgetFraction >= 0.8
          ? 'bg-amber-500'
          : 'bg-signal-done';

  const activeMembers = session.members.filter((m) => m.state !== 'killed').length;

  return (
    <div
      data-testid="council-trace"
      className="flex-1 min-h-0 flex flex-col bg-desk overflow-hidden"
    >
      {/* Unified Telemetry + Orchestration Action Bar */}
      <div className="shrink-0 border-b border-hairline bg-paper px-4 py-2.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Sub-view segmented switcher */}
          <div
            role="tablist"
            aria-label="Council Trace views"
            className="inline-flex items-center p-0.5 rounded-xl bg-desk border border-hairline"
          >
            {(
              [
                { id: 'overview', label: 'Graph & Overview', icon: GitBranch },
                { id: 'board', label: `Board (#${session.boardSeq})`, icon: MessageSquareText },
                { id: 'agents', label: `Sub-Agents (${activeMembers})`, icon: Bot },
                { id: 'timeline', label: 'Timeline', icon: History },
                { id: 'protocol', label: 'Protocol', icon: ScrollText },
              ] as const
            ).map(({ id, label, icon: Icon }) => {
              const active = subView === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onChangeSubView(id)}
                  data-testid={`trace-subtab-${id}`}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium transition-colors ${
                    active
                      ? 'bg-elevated text-ink border border-hairline-strong shadow-xs'
                      : 'text-ink-muted hover:text-ink border border-transparent'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {/* Single unified orchestration control bar */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void onWakeAllPieces()}
              disabled={wakeAllBusy}
              className="btn-subtle px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              title="Wake all eligible council pieces"
            >
              {wakeAllBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Zap className="w-3.5 h-3.5 text-accent" />
              )}
              <span>Wake All</span>
            </button>
            <button
              type="button"
              onClick={() => void onRunCitationAudit()}
              disabled={auditBusy}
              className="btn-subtle px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              title="Run adversarial citation audit pass"
            >
              {auditBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5 text-signal-done" />
              )}
              <span>Audit</span>
            </button>
            <button
              type="button"
              onClick={() => void onAllocateModels()}
              disabled={allocateBusy}
              className="btn-subtle px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              title="Auto-allocate models across sub-agents"
            >
              {allocateBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5 text-ink-muted" />
              )}
              <span>Allocate</span>
            </button>
            <button
              type="button"
              onClick={() => void onRunMonitorTick()}
              disabled={monitorBusy}
              className="btn-subtle px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              title="Run stall monitor tick"
            >
              {monitorBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Activity className="w-3.5 h-3.5 text-ink-muted" />
              )}
              <span>Monitor</span>
            </button>
            <button
              type="button"
              onClick={onOpenSpawnModal}
              className="btn-ink px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1"
              title="Spawn a new specialist piece"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Spawn</span>
            </button>
          </div>
        </div>

        {/* Live Token / USD Telemetry & Hard Budget Cap Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-hairline bg-desk px-3.5 py-2">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2">
              <Cpu className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
              <div className="text-[11.5px] font-mono tabular-nums">
                <span className="text-ink font-semibold">{formatTokens(totalTokens)}</span>
                <span className="text-ink-muted ml-1">tok</span>
                <span className="text-ink-muted/80 ml-2 text-[10.5px]">
                  ({formatTokens(promptTokens)} in · {formatTokens(completionTokens)} out
                  {cachedTokens > 0 ? ` · ${formatTokens(cachedTokens)} cached` : ''})
                </span>
              </div>
            </div>

            <div className="h-4 w-px bg-hairline hidden sm:block" />

            <div className="flex items-center gap-1.5">
              <DollarSign className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
              <span className="font-mono tabular-nums text-[12px] font-semibold text-ink">
                {formatUsd(costUsd)}
              </span>
              {budgetCapUsd != null && (
                <span className="font-mono tabular-nums text-[11px] text-ink-muted">
                  / {formatUsd(budgetCapUsd)} cap
                </span>
              )}
            </div>

            {topAgents.length > 0 && (
              <>
                <div className="h-4 w-px bg-hairline hidden md:block" />
                <div className="hidden md:flex items-center gap-2.5">
                  {topAgents.map((a) => (
                    <div key={a.name} className="flex items-center gap-1.5 text-[10.5px] font-mono">
                      <span className="text-ink-muted truncate max-w-[72px]">{a.name}</span>
                      <div className="w-10 h-1.5 rounded-full bg-recessed overflow-hidden">
                        <div
                          className="h-full bg-accent rounded-full"
                          style={{ width: `${Math.max(8, Math.min(100, (a.costUsd / maxAgentCost) * 100))}%` }}
                        />
                      </div>
                      <span className="text-ink tabular-nums">{formatUsd(a.costUsd)}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>

          {/* Budget cap control */}
          <form onSubmit={handleBudgetSubmit} className="flex items-center gap-2">
            {budgetFraction != null && (
              <div
                className="w-20 h-2 rounded-full bg-recessed overflow-hidden border border-hairline"
                title={`${Math.round(budgetFraction * 100)}% of budget used`}
              >
                <div
                  className={`h-full transition-all ${barColor}`}
                  style={{ width: `${Math.min(100, Math.round(budgetFraction * 100))}%` }}
                />
              </div>
            )}
            <label className="text-[11px] font-mono text-ink-muted" htmlFor="trace-budget-input">
              Cap $
            </label>
            <input
              id="trace-budget-input"
              type="number"
              step="0.10"
              min="0"
              value={budgetDraft}
              onChange={(e) => setBudgetDraft(e.target.value)}
              placeholder="∞"
              className="w-16 px-2 py-1 rounded-md border border-hairline bg-paper text-[11.5px] font-mono tabular-nums text-ink focus:outline-none focus:border-ink"
            />
            <button
              type="submit"
              disabled={budgetSaving}
              className="btn-subtle px-2 py-1 rounded-md text-[11px] font-medium disabled:opacity-50"
            >
              {budgetSaving ? '…' : 'Set'}
            </button>
            {budgetCapUsd != null && (
              <button
                type="button"
                onClick={() => void handleClearBudget()}
                disabled={budgetSaving}
                className="text-[11px] text-ink-muted hover:text-ink px-1"
                title="Clear budget cap"
              >
                Clear
              </button>
            )}
          </form>
        </div>
      </div>

      {/* Active sub-view */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {subView === 'overview' ? (
          <Suspense fallback={<SubViewFallback label="Orchestration Graph" />}>
            <OverviewView
              session={session}
              models={models}
              llmProviders={llmProviders}
              apiKeys={apiKeys}
              vaultDocumentCount={vaultDocumentCount}
              onJumpToSeq={onJumpToSeq}
              onOpenPieceByName={onOpenPieceByName}
              onOpenSubAgentChat={onOpenSubAgentChat}
              onOpenSources={onOpenSettings}
              onRelayFeedback={onRelayFeedback}
              onOpenSpawnModal={onOpenSpawnModal}
              onRunMonitorTick={onRunMonitorTick}
              onRunPieceTurn={onRunPieceTurn}
              onSwitchPieceModel={onSwitchPieceModel}
              onSendDirective={onPostMessage}
              onWakeAllPieces={onWakeAllPieces}
              onRunCitationAudit={onRunCitationAudit}
              onAllocateModels={onAllocateModels}
              monitorBusy={monitorBusy}
              auditBusy={auditBusy}
              wakeAllBusy={wakeAllBusy}
              allocateBusy={allocateBusy}
            />
          </Suspense>
        ) : subView === 'board' ? (
          <div className="flex-1 min-h-0 flex overflow-hidden bg-desk">
            <Suspense fallback={<SubViewFallback label="Council Board" />}>
              <BoardView
                session={session}
                summaries={summaries}
                selectedChannel={selectedChannel}
                highlightedSeq={highlightedSeq}
                onSelectSession={onSelectSession}
                onSelectChannel={onSelectChannel}
                onJumpToSeq={onJumpToSeq}
                onOpenPieceByName={onOpenPieceByName}
                onPostMessage={onPostMessage}
                onCreateChannel={onCreateChannel}
                onOpenSpawnModal={onOpenSpawnModal}
                onRunMonitorTick={onRunMonitorTick}
                onRunPieceTurn={onRunPieceTurn}
                onPrependOlderBoard={onPrependOlderBoard}
                monitorBusy={monitorBusy}
              />
            </Suspense>
          </div>
        ) : subView === 'timeline' ? (
          <Suspense fallback={<SubViewFallback label="Run Timeline" />}>
            <RunTimelineView
              councilId={session.id}
              onSessionUpdated={() => onSelectSession(session.id)}
            />
          </Suspense>
        ) : subView === 'protocol' ? (
          <Suspense fallback={<SubViewFallback label="Research Protocol" />}>
            <ResearchProtocolPanel
              councilId={session.id}
              onSessionUpdated={() => onSelectSession(session.id)}
            />
          </Suspense>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col bg-paper overflow-hidden">
            <Suspense fallback={<SubViewFallback label="Sub-Agents" />}>
              {activeSubAgentMember ? (
                <SubAgentChatView
                  member={activeSubAgentMember}
                  allMembers={session.members}
                  models={models}
                  session={session}
                  nowLine={session.view.now?.[activeSubAgentMember.name]}
                  onSelectAgent={(name) => onOpenSubAgentChat(name)}
                  onOpenReport={onOpenReport}
                  onSwitchModel={onSwitchPieceModel}
                  onRunTurn={onRunPieceTurn}
                  onSendDirectMessage={onSendDirectSubAgentMessage}
                />
              ) : (
                <SubViewFallback label="Sub-Agents" />
              )}
            </Suspense>
          </div>
        )}
      </div>
    </div>
  );
});

export default CouncilTraceView;
