import { memo, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Hash,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { SentinelEyeIcon } from './icons';
import type { CouncilMember, CouncilSession, CouncilSummary } from '../council/types';
import { COUNCIL_MOTION } from '../design/motion';
import { ChessPieceIcon, getStateMeta, MemberStateIcon } from './ChessPieceIcon';
import { AnimatedCounter } from './AnimatedCounter';
import { OptionSelect } from './ui';

interface LeftRosterRailProps {
  session: CouncilSession;
  summaries?: CouncilSummary[];
  selectedChannel: string;
  onSelectSession?: (id: string) => void;
  onSelectPiece: (member: CouncilMember) => void;
  onSelectChannel: (channel: string) => void;
  onOpenSpawnModal?: () => void;
  onRunMonitorTick?: () => void;
  onRunPieceTurn?: (name: string) => Promise<void>;
  monitorBusy?: boolean;
  defaultCollapsed?: boolean;
}

export const LeftRosterRail = memo(function LeftRosterRail({
  session,
  summaries,
  selectedChannel,
  onSelectSession,
  onSelectPiece,
  onSelectChannel,
  onOpenSpawnModal,
  onRunMonitorTick,
  onRunPieceTurn,
  monitorBusy = false,
  defaultCollapsed = false,
}: LeftRosterRailProps) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [wakingName, setWakingName] = useState<string | null>(null);

  const { commandPieces, activeWorkers, observers, channelCounts } = useMemo(() => {
    const cmd: CouncilMember[] = [];
    const workers: CouncilMember[] = [];
    const obs: CouncilMember[] = [];
    for (const m of session.members) {
      if (m.role === 'coordinator' || m.role === 'strategist') cmd.push(m);
      else if (m.role === 'monitor' || m.role === 'narrator') obs.push(m);
      else workers.push(m);
    }
    const counts = new Map<string, number>();
    for (const msg of session.board) {
      counts.set(msg.channel, (counts.get(msg.channel) ?? 0) + 1);
    }
    return { commandPieces: cmd, activeWorkers: workers, observers: obs, channelCounts: counts };
  }, [session.members, session.board]);

  const handleWake = async (member: CouncilMember) => {
    if (!onRunPieceTurn || member.state === 'working' || member.state === 'killed') return;
    setWakingName(member.name);
    try {
      await onRunPieceTurn(member.name);
    } finally {
      setWakingName(null);
    }
  };

  const allLivingPieces = [...commandPieces, ...activeWorkers];

  const renderPieceRow = (member: CouncilMember) => {
    const stateMeta = getStateMeta(member.state);
    const nowText = session.view.now?.[member.name];
    const isWorking = member.state === 'working';
    const canWake =
      Boolean(onRunPieceTurn) &&
      member.state !== 'killed' &&
      member.state !== 'working' &&
      member.role !== 'monitor' &&
      member.role !== 'narrator';

    return (
      <div
        key={member.name}
        className={`group relative border-b border-hairline last:border-b-0 transition-colors hover:bg-paper ${
          member.state === 'killed' ? 'opacity-55' : ''
        }`}
      >
        <button
          type="button"
          onClick={() => onSelectPiece(member)}
          aria-label={`Inspect ${member.name} (${stateMeta.label})`}
          className="w-full text-left px-3 py-2.5 flex items-start gap-2.5 focus-visible:outline-2 focus-visible:outline-accent"
        >
          <span
            className={`mt-0.5 w-6 h-6 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
              isWorking
                ? 'radar-ring border-signal-active/45 bg-accent-tint text-signal-active'
                : 'border-hairline bg-paper ' + stateMeta.textClass
            }`}
          >
            <ChessPieceIcon piece={member.chessPiece} className="w-3.5 h-3.5" />
          </span>

          <span className="min-w-0 flex-1">
            <span className="flex items-baseline justify-between gap-1.5">
              <span className="text-[12.5px] font-semibold font-mono text-ink truncate">
                {member.name}
              </span>
              <span
                className={`inline-flex items-center gap-1 text-[10.5px] font-mono tabular-nums whitespace-nowrap shrink-0 transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 ${stateMeta.textClass}`}
              >
                <MemberStateIcon state={member.state} className="w-2.5 h-2.5 shrink-0" />
                {stateMeta.label}
              </span>
            </span>
            <span
              className={`block text-[11px] truncate mt-0.5 ${
                isWorking ? 'text-accent font-medium' : 'text-ink-muted'
              }`}
            >
              {nowText || member.title}
            </span>
          </span>
        </button>

        <div className="pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 absolute right-2 top-2 flex items-center gap-1 bg-elevated border border-hairline-strong rounded-md px-1 py-0.5 shadow-sm">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectPiece(member);
            }}
            aria-label={`Inspect ${member.name}`}
            title="Inspect piece"
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] font-medium text-ink-secondary hover:text-ink hover:bg-recessed transition-colors"
          >
            <SentinelEyeIcon className="w-3 h-3" aria-hidden="true" />
            <span>Inspect</span>
          </button>
          {canWake && (
            <button
              type="button"
              disabled={wakingName === member.name}
              onClick={(e) => {
                e.stopPropagation();
                void handleWake(member);
              }}
              aria-label={`Wake ${member.name}`}
              title="Wake piece for live turn"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] font-medium text-accent hover:bg-accent-tint transition-colors disabled:opacity-50"
            >
              <Play className="w-2.5 h-2.5 fill-current" aria-hidden="true" />
              <span>{wakingName === member.name ? '…' : 'Wake'}</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <motion.aside
      aria-label="Council roster and channels"
      data-testid="left-roster-rail"
      animate={{ width: collapsed ? 58 : 264 }}
      transition={COUNCIL_MOTION.springDrawer}
      className="hidden md:flex shrink-0 bg-desk border-r border-hairline flex-col overflow-hidden select-none"
    >

      <div className="h-11 px-2.5 border-b border-hairline flex items-center justify-between gap-2 shrink-0 bg-paper/60">
        {!collapsed && (
          <div className="min-w-0 flex items-center gap-2 pl-1">
            <span className="text-[11px] font-mono uppercase tracking-[0.07em] text-ink-muted truncate">
              Roster · #<AnimatedCounter value={session.boardSeq} />
            </span>
          </div>
        )}
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          aria-label={collapsed ? 'Expand chess roster rail' : 'Collapse chess roster rail'}
          title={collapsed ? 'Expand roster rail' : 'Collapse to mini-rail'}
          data-testid="roster-rail-toggle"
          className={`p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-recessed transition-colors ${
            collapsed ? 'mx-auto' : ''
          }`}
        >
          {collapsed ? (
            <PanelLeftOpen className="w-4 h-4" aria-hidden="true" />
          ) : (
            <PanelLeftClose className="w-4 h-4" aria-hidden="true" />
          )}
        </button>
      </div>

      {collapsed ? (
        <div className="flex-1 overflow-y-auto py-3 flex flex-col items-center gap-2">
          {allLivingPieces.map((member) => {
            const stateMeta = getStateMeta(member.state);
            const isWorking = member.state === 'working';
            return (
              <motion.button
                key={member.name}
                type="button"
                whileTap={COUNCIL_MOTION.tactileTap}
                onClick={() => onSelectPiece(member)}
                title={`${member.name} · ${stateMeta.label}${session.view.now?.[member.name] ? ` — ${session.view.now[member.name]}` : ''}`}
                aria-label={`Inspect ${member.name} (${stateMeta.label})`}
                className={`w-9 h-9 rounded-xl border flex items-center justify-center transition-colors ${
                  isWorking
                    ? 'radar-ring border-signal-active/50 bg-accent-tint text-signal-active'
                    : 'border-hairline bg-paper hover:border-hairline-strong ' + stateMeta.textClass
                } ${member.state === 'killed' ? 'opacity-45' : ''}`}
              >
                <ChessPieceIcon piece={member.chessPiece} className="w-4 h-4" />
              </motion.button>
            );
          })}

          {onOpenSpawnModal && (
            <motion.button
              type="button"
              whileTap={COUNCIL_MOTION.tactileTap}
              onClick={onOpenSpawnModal}
              title="Spawn Council Piece"
              aria-label="Spawn Council Piece"
              className="mt-1 w-9 h-9 rounded-xl border border-dashed border-hairline-strong text-ink-muted hover:text-accent hover:border-accent flex items-center justify-center transition-colors"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
            </motion.button>
          )}

          <div className="w-6 h-[1px] bg-hairline my-1" aria-hidden="true" />

          <button
            type="button"
            onClick={() => onSelectChannel('*')}
            title={`All Channels (${session.board.length})`}
            aria-label="All Channels"
            className={`w-9 h-9 rounded-xl flex items-center justify-center font-mono text-[11px] font-semibold transition-colors ${
              selectedChannel === '*'
                ? 'bg-ink text-paper'
                : 'text-ink-muted hover:text-ink hover:bg-recessed'
            }`}
          >
            All
          </button>

          {session.channels.slice(0, 6).map((ch) => {
            const active = selectedChannel === ch.name;
            return (
              <button
                key={ch.name}
                type="button"
                onClick={() => onSelectChannel(ch.name)}
                title={`#${ch.name} (${channelCounts.get(ch.name) ?? 0})`}
                aria-label={`Channel #${ch.name}`}
                className={`w-9 h-9 rounded-xl flex items-center justify-center font-mono text-[11px] font-semibold transition-colors ${
                  active
                    ? 'bg-ink text-paper'
                    : 'text-ink-muted hover:text-ink hover:bg-recessed'
                }`}
              >
                #{ch.name.slice(0, 1).toUpperCase()}
              </button>
            );
          })}
        </div>
      ) : (

        <div className="flex-1 overflow-y-auto">
          {summaries && summaries.length > 1 && onSelectSession && (
            <div className="p-3.5 border-b border-hairline">
              <label
                htmlFor="council-session-select"
                className="block text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted mb-1.5"
              >
                Active Workspace
              </label>
              <OptionSelect
                id="council-session-select"
                ariaLabel="Active workspace"
                value={session.id}
                onChange={onSelectSession}
                fullWidth
                size="sm"
                minMenuWidth="w-60"
                searchable={summaries.length > 6}
                searchPlaceholder="Find workspace…"
                options={summaries.map((s) => ({
                  value: s.id,
                  label: s.title,
                }))}
              />
              <div className="mt-2 flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-ink-muted">
                <span><AnimatedCounter value={session.sections.length} /> sections</span>
                <span aria-hidden="true">·</span>
                <span><AnimatedCounter value={session.evidence.length} /> sources</span>
              </div>
            </div>
          )}

          <div className="p-3.5 border-b border-hairline">
            <div className="flex items-center justify-between gap-2 mb-2">
              <h2 className="text-[11px] font-mono uppercase tracking-[0.06em] font-semibold text-ink-muted">
                Chess Roster ({allLivingPieces.filter((m) => m.state !== 'killed').length})
              </h2>
              {onOpenSpawnModal && (
                <button
                  type="button"
                  onClick={onOpenSpawnModal}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:text-accent-bright whitespace-nowrap shrink-0 transition-colors"
                >
                  <Plus className="w-3 h-3" aria-hidden="true" />
                  Spawn
                </button>
              )}
            </div>

            <div className="border border-hairline rounded-xl bg-paper/70 overflow-hidden">
              {allLivingPieces.map(renderPieceRow)}
            </div>

            {observers.length > 0 && (
              <div className="mt-3">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-faint">
                    Observers
                  </span>
                  {onRunMonitorTick && (
                    <button
                      type="button"
                      onClick={onRunMonitorTick}
                      disabled={monitorBusy}
                      className="inline-flex items-center gap-1 text-[11px] text-ink-muted hover:text-ink disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${monitorBusy ? 'council-spinner-step' : ''}`}
                        aria-hidden="true"
                      />
                      Check Stall
                    </button>
                  )}
                </div>
                <div className="border border-hairline rounded-xl bg-paper/70 overflow-hidden">
                  {observers.map(renderPieceRow)}
                </div>
              </div>
            )}
          </div>

          <div className="p-3.5">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-[11px] font-mono uppercase tracking-[0.06em] font-semibold text-ink-muted">
                Channels
              </h2>
              <span className="text-[11px] font-mono tabular-nums text-ink-faint">
                {session.channels.length}
              </span>
            </div>

            <nav aria-label="Board channels" className="space-y-0.5">
              {[
                { name: '*', label: 'All Channels', count: session.board.length, archived: false },
                ...session.channels.map((ch) => ({
                  name: ch.name,
                  label: ch.name,
                  count: channelCounts.get(ch.name) ?? 0,
                  archived: Boolean(ch.archived),
                })),
              ].map((ch) => {
                const active = selectedChannel === ch.name;
                return (
                  <button
                    key={ch.name}
                    type="button"
                    onClick={() => onSelectChannel(ch.name)}
                    className={`relative w-full text-left px-2.5 py-1.5 rounded-lg text-[12.5px] flex items-center justify-between gap-2 transition-colors ${
                      active ? 'text-ink font-semibold' : 'text-ink-muted hover:text-ink hover:bg-paper/60'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="roster-active-channel"
                        transition={COUNCIL_MOTION.springSnappy}
                        className="absolute inset-0 rounded-lg bg-paper border border-hairline-strong shadow-xs"
                        aria-hidden="true"
                      />
                    )}
                    <span className="relative z-10 flex items-center gap-1.5 min-w-0">
                      {ch.name !== '*' && (
                        <Hash className="w-3.5 h-3.5 shrink-0 text-ink-faint" aria-hidden="true" />
                      )}
                      <span className={`truncate ${ch.archived ? 'line-through opacity-60' : ''}`}>
                        {ch.label}
                      </span>
                    </span>
                    <AnimatePresence mode="popLayout" initial={false}>
                      <motion.span
                        key={ch.count}
                        initial={{ opacity: 0.4, y: -3 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: 3 }}
                        transition={{ duration: 0.16 }}
                        className="relative z-10 text-[11px] font-mono tabular-nums text-ink-muted shrink-0"
                      >
                        {ch.count}
                      </motion.span>
                    </AnimatePresence>
                  </button>
                );
              })}
            </nav>
          </div>
        </div>
      )}
    </motion.aside>
  );
});
