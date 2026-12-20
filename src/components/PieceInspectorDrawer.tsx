import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Brain, ChevronDown, ChevronRight, Play, Search, Skull, X } from 'lucide-react';
import type { AgentTurnEntry, CouncilMember, ModelCatalogEntry } from '../council/types';
import { formatEffortLabel } from '../council/reasoningSupport';
import { COUNCIL_MOTION } from '../design/motion';
import { useVirtualRows } from './matrix/useVirtualRows';
import { ChessPieceIcon, getPieceLabel, getStateMeta } from './ChessPieceIcon';
import { CustomSelect, type SelectOption } from './CustomSelect';

const ConversationLogRow = memo(function ConversationLogRow({
  entry,
  index,
  measureRowHeight,
}: {
  entry: AgentTurnEntry;
  index: number;
  measureRowHeight: (idx: number, height: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const report = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) measureRowHeight(index, h);
    };
    report();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [index, measureRowHeight]);

  return (
    <div ref={ref} className="pb-2.5">
      <div className="border border-hairline rounded-xl p-3.5 bg-desk text-[12px]">
        <div className="flex items-center justify-between font-mono text-[11px] text-ink-muted mb-1">
          <span className="uppercase">{entry.toolName || entry.role}</span>
          <span className="tabular-nums">{entry.timestamp.slice(11, 19)}</span>
        </div>
        <div className="text-ink-secondary whitespace-pre-wrap break-words leading-relaxed">
          {entry.text}
        </div>
      </div>
    </div>
  );
});

interface PieceInspectorDrawerProps {
  member: CouncilMember | null;
  models: ModelCatalogEntry[];
  nowLine?: string;
  onClose: () => void;
  onSwitchModel: (name: string, model: string) => Promise<void>;
  onRunTurn: (name: string) => Promise<void>;
  onKillPiece: (name: string) => Promise<void>;
}

const HANDOFF_STATUS_META: Record<
  'assigned' | 'working' | 'submitted' | 'integrated',
  { label: string; cls: string }
> = {
  assigned: { label: 'Assigned', cls: 'bg-desk text-ink-muted border-hairline' },
  working: { label: 'Working', cls: 'bg-accent-tint text-signal-active border-hairline' },
  submitted: { label: 'Report Sent', cls: 'bg-done-tint text-signal-done border-done-border' },
  integrated: { label: 'Integrated', cls: 'bg-accent-tint text-accent border-hairline' },
};

export const PieceInspectorDrawer = memo(function PieceInspectorDrawer({
  member,
  models,
  nowLine,
  onClose,
  onSwitchModel,
  onRunTurn,
  onKillPiece,
}: PieceInspectorDrawerProps) {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmKill, setConfirmKill] = useState(false);
  const convVirtual = useVirtualRows({
    totalCount: member?.conversation.length ?? 0,
    estimatedRowHeight: 96,
    overscan: 5,
    defaultViewportHeight: 420,
  });

  useEffect(() => {
    convVirtual.resetMeasurements();
  }, [member?.name]);
  const [thoughtOpen, setThoughtOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setConfirmKill(false);
    setThoughtOpen(false);
    setError(null);
  }, [member?.name]);

  useEffect(() => {
    if (!member) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [member, onClose]);

  const modelOptions = useMemo<Array<SelectOption<string>>>(
    () =>
      models.map((m) => {
        const providerTag =
          m.provider === 'subq'
            ? 'SubQ'
            : m.provider === 'coarena'
              ? 'Coarena'
              : m.provider === 'crowllm'
                ? 'CrowLLM'
                : 'Gemini';
        const meta = m.isFree ? `${providerTag} · Free` : providerTag;
        const rs = m.reasoningSupport;
        const desc =
          rs?.supported && rs.mode === 'effort' && rs.levels.length > 0
            ? `Effort: ${rs.levels.map(formatEffortLabel).join(' · ')}`
            : rs?.supported && rs.mode === 'toggle'
              ? 'Thinking toggle (Off / On)'
              : rs?.supported && rs.mode === 'fixed'
                ? 'Fixed Thinking'
                : m.id;
        return { value: m.id, label: m.shortLabel, meta, description: desc };
      }),
    [models],
  );

  const handleModelChange = async (newModel: string) => {
    if (!member) return;
    setError(null);
    setBusyAction('model');
    try {
      await onSwitchModel(member.name, newModel);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Model switch failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunTurn = async () => {
    if (!member) return;
    setError(null);
    setBusyAction('run');
    try {
      await onRunTurn(member.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to wake piece.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleKill = async () => {
    if (!member) return;
    setError(null);
    setBusyAction('kill');
    try {
      await onKillPiece(member.name);
      setConfirmKill(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to retire piece.');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <AnimatePresence>
      {member && (
        <motion.div
          key="piece-drawer-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: COUNCIL_MOTION.durations.exit }}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
          className="fixed inset-0 z-40 flex justify-end bg-[var(--c-backdrop)] backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label={`Piece inspector for ${member.name}`}
          data-testid="piece-inspector-drawer"
        >
          <motion.div
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={COUNCIL_MOTION.springDrawer}
            className="w-full max-w-md bg-paper border-l border-hairline h-full flex flex-col shadow-2xl"
          >

            <div className="px-6 py-5 border-b border-hairline flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <span
                  className={`mt-1 w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${
                    member.state === 'working'
                      ? 'radar-ring border-signal-active/45 bg-accent-tint text-signal-active'
                      : 'border-hairline bg-desk ' + getStateMeta(member.state).textClass
                  }`}
                >
                  <ChessPieceIcon piece={member.chessPiece} className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-ink-muted">
                    <span>
                      {getPieceLabel(member.chessPiece)} · {getStateMeta(member.state).glyph}{' '}
                      {getStateMeta(member.state).label}
                    </span>
                    {member.handoffStatus && (
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${HANDOFF_STATUS_META[member.handoffStatus].cls}`}
                      >
                        {HANDOFF_STATUS_META[member.handoffStatus].label}
                      </span>
                    )}
                  </div>
                  <h2 className="font-editorial text-[20px] font-semibold text-ink truncate">
                    {member.name}
                  </h2>
                  <p className="text-[12.5px] text-ink-muted mt-0.5">
                    {member.currentAction || nowLine || member.title}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close piece inspector"
                className="p-1.5 text-ink-muted hover:text-ink hover:bg-recessed rounded-lg transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {error && (
                <div
                  className="p-3 border border-error-border bg-error-tint text-[12px] text-signal-error rounded-xl"
                  role="alert"
                >
                  {error}
                </div>
              )}

              {member.quotaWarning && (
                <div className="p-3 border border-warn-border bg-warn-tint text-[12px] text-signal-warn rounded-xl">
                  {member.quotaWarning}
                </div>
              )}

              {(member.lastSearchQuery || member.lastThought) && (
                <div className="space-y-2 border-b border-hairline pb-4">
                  {member.lastSearchQuery && (
                    <div className="flex items-center gap-2 rounded-xl border border-hairline bg-desk px-3 py-2 text-[11.5px] font-mono text-ink">
                      <Search className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                      <span className="truncate">{member.lastSearchQuery}</span>
                    </div>
                  )}
                  {member.lastThought && (
                    <div className="rounded-xl border border-hairline bg-desk overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setThoughtOpen((v) => !v)}
                        aria-expanded={thoughtOpen}
                        className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-[11.5px] font-medium text-ink hover:bg-recessed/60 transition-colors"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Brain className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                          Latest Thought Process
                        </span>
                        {thoughtOpen ? (
                          <ChevronDown className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                        )}
                      </button>
                      {thoughtOpen && (
                        <div className="px-3 py-2.5 border-t border-hairline bg-paper text-[12px] text-ink-secondary leading-relaxed whitespace-pre-wrap">
                          {member.lastThought}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-3 border-b border-hairline pb-5">
                <div className="space-y-1.5">
                  <div className="text-[11.5px] font-medium text-ink-muted">
                    Assigned Model
                  </div>
                  <CustomSelect
                    id="piece-model-select"
                    ariaLabel="Assigned Model"
                    value={member.model}
                    options={modelOptions}
                    size="md"
                    minMenuWidth="w-72"
                    disabled={
                      member.state === 'killed' ||
                      member.state === 'working' ||
                      busyAction === 'model'
                    }
                    onChange={handleModelChange}
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {member.state !== 'killed' &&
                    member.role !== 'narrator' &&
                    member.role !== 'monitor' && (
                      <button
                        type="button"
                        onClick={handleRunTurn}
                        disabled={member.state === 'working' || busyAction === 'run'}
                        className="btn-ink inline-flex items-center gap-1.5 px-3.5 py-2 text-[12px] font-medium rounded-xl disabled:opacity-50"
                      >
                        <Play className="w-3.5 h-3.5" aria-hidden="true" />
                        {member.state === 'working' ? 'Running Turn…' : 'Wake & Run Turn'}
                      </button>
                    )}

                  {member.state !== 'killed' && member.name !== 'coordinator' && !confirmKill && (
                    <button
                      type="button"
                      onClick={() => setConfirmKill(true)}
                      className="btn-subtle inline-flex items-center gap-1.5 px-3.5 py-2 text-[12px] font-medium text-signal-error rounded-xl"
                    >
                      <Skull className="w-3.5 h-3.5" aria-hidden="true" />
                      Retire Piece
                    </button>
                  )}

                  {confirmKill && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleKill}
                        disabled={busyAction === 'kill'}
                        className="px-3.5 py-2 text-[12px] font-medium text-paper bg-signal-error rounded-xl hover:opacity-90 transition-opacity"
                      >
                        Confirm Permanent Kill
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmKill(false)}
                        className="px-2.5 py-2 text-[12px] text-ink-muted hover:text-ink"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <dl className="grid grid-cols-2 gap-3.5 text-[12px] border-b border-hairline pb-5">
                <div>
                  <dt className="text-ink-muted">Channels</dt>
                  <dd className="font-mono text-ink mt-0.5">
                    {member.channels.map((c) => `#${c}`).join(', ') || '#main'}
                  </dd>
                </div>
                <div>
                  <dt className="text-ink-muted">Wake Mode</dt>
                  <dd className="font-mono text-ink mt-0.5">
                    {member.wakeMode} (since #{member.waitSince})
                  </dd>
                </div>
                <div>
                  <dt className="text-ink-muted">Owned Sections</dt>
                  <dd className="font-mono text-ink mt-0.5">
                    {member.ownedSections.length > 0
                      ? member.ownedSections.join(', ')
                      : 'Read-only / none'}
                  </dd>
                </div>
                <div>
                  <dt className="text-ink-muted">Turns / Last Post</dt>
                  <dd className="font-mono tabular-nums text-ink mt-0.5">
                    {member.turnCount} turns · {member.lastPostSeq ? `#${member.lastPostSeq}` : 'none'}
                  </dd>
                </div>
              </dl>

              <div>
                <h3 className="text-[12px] font-semibold text-ink mb-1.5">
                  Public Startup Brief
                </h3>
                <p className="text-[13px] text-ink-secondary leading-relaxed bg-desk border border-hairline rounded-xl p-3.5">
                  {member.brief}
                </p>
              </div>

              <div>
                <h3 className="text-[12px] font-semibold text-ink mb-2">
                  Conversation & Tool Log ({member.conversation.length})
                </h3>
                {member.conversation.length === 0 ? (
                  <p className="text-[12px] text-ink-muted">No turns recorded yet.</p>
                ) : (
                  <div
                    ref={convVirtual.containerRef}
                    onScroll={convVirtual.onScroll}
                    className="max-h-[420px] overflow-y-auto pr-1"
                  >
                    {convVirtual.topSpacerHeight > 0 && (
                      <div style={{ height: convVirtual.topSpacerHeight }} aria-hidden="true" />
                    )}
                    {convVirtual.endIndex >= convVirtual.startIndex &&
                      member.conversation
                        .slice(convVirtual.startIndex, convVirtual.endIndex + 1)
                        .map((entry, localIdx) => (
                          <ConversationLogRow
                            key={entry.id}
                            entry={entry}
                            index={convVirtual.startIndex + localIdx}
                            measureRowHeight={convVirtual.measureRowHeight}
                          />
                        ))}
                    {convVirtual.bottomSpacerHeight > 0 && (
                      <div style={{ height: convVirtual.bottomSpacerHeight }} aria-hidden="true" />
                    )}
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
});
