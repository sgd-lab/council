import { memo, useMemo } from 'react';
import { Plus, RefreshCw, Hash } from 'lucide-react';
import type { CouncilMember, CouncilSession, CouncilSummary } from '../council/types';
import { ChessPieceIcon, getStateMeta } from './ChessPieceIcon';

interface LeftRosterRailProps {
  session: CouncilSession;
  summaries: CouncilSummary[];
  selectedChannel: string;
  onSelectSession: (id: string) => void;
  onSelectPiece: (member: CouncilMember) => void;
  onSelectChannel: (channel: string) => void;
  onOpenSpawnModal: () => void;
  onRunMonitorTick: () => void;
  monitorBusy: boolean;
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
  monitorBusy,
}: LeftRosterRailProps) {
  const commandPieces = session.members.filter(
    (m) => m.role === 'coordinator' || m.role === 'strategist',
  );
  const activeWorkers = session.members.filter(
    (m) =>
      m.role === 'scout' ||
      m.role === 'author' ||
      m.role === 'auditor' ||
      m.role === 'extractor',
  );
  const observers = session.members.filter(
    (m) => m.role === 'monitor' || m.role === 'narrator',
  );

  const renderPieceRow = (member: CouncilMember) => {
    const stateMeta = getStateMeta(member.state);
    const nowText = session.view.now?.[member.name];
    return (
      <button
        key={member.name}
        type="button"
        onClick={() => onSelectPiece(member)}
        aria-label={`Inspect ${member.name} (${stateMeta.label})`}
        className={`w-full text-left px-3 py-2 flex items-start gap-2.5 border-b border-[#E2E8F0] last:border-b-0 transition-colors hover:bg-paper focus-visible:outline-2 focus-visible:outline-[#2563EB] ${
          member.state === 'killed' ? 'opacity-55' : ''
        }`}
      >
        <span className={`mt-0.5 shrink-0 ${stateMeta.textClass}`}>
          <ChessPieceIcon piece={member.chessPiece} className="w-4 h-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="text-[13px] font-medium text-[#0F172A] truncate">
              {member.name}
            </span>
            <span className={`text-[11px] font-mono tabular-nums whitespace-nowrap shrink-0 ${stateMeta.textClass}`}>
              {stateMeta.glyph} {stateMeta.label}
            </span>
          </span>
          <span className="block text-[11px] text-[#64748B] truncate mt-0.5">
            {nowText || member.title}
          </span>
        </span>
      </button>
    );
  };

  const channelCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const msg of session.board) {
      counts.set(msg.channel, (counts.get(msg.channel) ?? 0) + 1);
    }
    return counts;
  }, [session.board]);

  return (
    <aside
      aria-label="Council roster and channels"
      className="w-full lg:w-[272px] shrink-0 bg-[#F8FAFC] border-r border-[#E2E8F0] flex flex-col overflow-y-auto"
    >

      <div className="p-4 border-b border-[#E2E8F0]">
        <label
          htmlFor="council-session-select"
          className="block text-[11px] font-medium text-[#64748B] mb-1.5"
        >
          Active Workspace
        </label>
        <select
          id="council-session-select"
          value={session.id}
          onChange={(e) => onSelectSession(e.target.value)}
          className="w-full bg-paper border border-[#E2E8F0] rounded px-2.5 py-1.5 text-[13px] font-medium text-[#0F172A] focus:outline-none focus:border-[#2563EB]"
        >
          {summaries.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>
        <div className="mt-2 flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-[#64748B]">
          <span>Head #{session.boardSeq}</span>
          <span aria-hidden="true">·</span>
          <span>{session.sections.length} sections</span>
          <span aria-hidden="true">·</span>
          <span>{session.evidence.length} sources</span>
        </div>
      </div>

      <div className="p-4 border-b border-[#E2E8F0]">
        <div className="flex items-center justify-between gap-2 mb-2.5">
          <h2 className="text-[12px] font-semibold text-[#0F172A]">Chess Roster</h2>
          <button
            type="button"
            onClick={onOpenSpawnModal}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2563EB] hover:text-cobalt whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            Spawn Piece
          </button>
        </div>

        <div className="border border-[#E2E8F0] rounded bg-[#F8FAFC] overflow-hidden">
          {commandPieces.map(renderPieceRow)}
          {activeWorkers.map(renderPieceRow)}
        </div>

        <div className="mt-3">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[11px] font-medium text-[#64748B]">Daemon Observers</span>
            <button
              type="button"
              onClick={onRunMonitorTick}
              disabled={monitorBusy}
              className="inline-flex items-center gap-1 text-[11px] text-[#64748B] hover:text-[#0F172A] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`w-3 h-3 ${monitorBusy ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              Check Stall
            </button>
          </div>
          <div className="border border-[#E2E8F0] rounded bg-[#F8FAFC] overflow-hidden">
            {observers.map(renderPieceRow)}
          </div>
        </div>
      </div>

      <div className="p-4">
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-[12px] font-semibold text-[#0F172A]">Board Channels</h2>
          <span className="text-[11px] font-mono tabular-nums text-[#64748B]">
            {session.channels.length}
          </span>
        </div>

        <nav aria-label="Board channels" className="space-y-0.5">
          <button
            type="button"
            onClick={() => onSelectChannel('*')}
            className={`w-full text-left px-2.5 py-1.5 rounded text-[13px] flex items-center justify-between transition-colors ${
              selectedChannel === '*'
                ? 'bg-paper text-[#0F172A] font-medium border border-[#E2E8F0]'
                : 'text-[#64748B] hover:text-[#0F172A] hover:bg-paper/60'
            }`}
          >
            <span className="truncate">All Channels</span>
            <span className="text-[11px] font-mono tabular-nums text-[#64748B]">
              {session.board.length}
            </span>
          </button>

          {session.channels.map((ch) => {
            const count = channelCounts.get(ch.name) ?? 0;
            const active = selectedChannel === ch.name;
            return (
              <button
                key={ch.name}
                type="button"
                onClick={() => onSelectChannel(ch.name)}
                className={`w-full text-left px-2.5 py-1.5 rounded text-[13px] flex items-center justify-between gap-2 transition-colors ${
                  active
                    ? 'bg-paper text-[#0F172A] font-medium border border-[#E2E8F0]'
                    : 'text-[#64748B] hover:text-[#0F172A] hover:bg-paper/60'
                }`}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <Hash className="w-3.5 h-3.5 shrink-0 text-[#94A3B8]" aria-hidden="true" />
                  <span className={`truncate ${ch.archived ? 'line-through opacity-60' : ''}`}>
                    {ch.name}
                  </span>
                </span>
                <span className="text-[11px] font-mono tabular-nums text-[#64748B] shrink-0">
                  {count}
                </span>
              </button>
            );
          })}
        </nav>
      </div>
    </aside>
  );
});
