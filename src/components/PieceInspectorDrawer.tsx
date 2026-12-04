import { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Play, Skull, X } from 'lucide-react';
import type { CouncilMember, ModelCatalogEntry } from '../council/types';
import { ChessPieceIcon, getPieceLabel, getStateMeta } from './ChessPieceIcon';
import { CustomSelect, type SelectOption } from './CustomSelect';

interface PieceInspectorDrawerProps {
  member: CouncilMember | null;
  models: ModelCatalogEntry[];
  nowLine?: string;
  onClose: () => void;
  onSwitchModel: (name: string, model: string) => Promise<void>;
  onRunTurn: (name: string) => Promise<void>;
  onKillPiece: (name: string) => Promise<void>;
}

export function PieceInspectorDrawer({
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
  const [error, setError] = useState<string | null>(null);

  const modelOptions = useMemo<Array<SelectOption<string>>>(
    () => models.map((m) => ({ value: m.id, label: m.shortLabel, meta: m.id })),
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
          transition={{ duration: 0.16 }}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
          className="fixed inset-0 z-40 flex justify-end bg-[#111317]/25 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label={`Piece inspector for ${member.name}`}
        >
          <motion.div
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="w-full max-w-md bg-white border-l border-[#E4E7EC] h-full flex flex-col shadow-2xl"
          >
            {/* Header */}
            <div className="px-6 py-5 border-b border-[#EEF0F3] flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <span className={`mt-1 ${getStateMeta(member.state).textClass}`}>
                  <ChessPieceIcon piece={member.chessPiece} className="w-5 h-5" />
                </span>
                <div className="min-w-0">
                  <div className="text-[11px] font-mono text-[#6C7486]">
                    {getPieceLabel(member.chessPiece)} · {getStateMeta(member.state).glyph}{' '}
                    {getStateMeta(member.state).label}
                  </div>
                  <h2 className="font-editorial text-[20px] font-semibold text-[#111317] truncate">
                    {member.name}
                  </h2>
                  <p className="text-[12.5px] text-[#6C7486] mt-0.5">
                    {nowLine || member.title}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close piece inspector"
                className="p-1.5 text-[#6C7486] hover:text-[#111317] hover:bg-[#F2F4F7] rounded-lg transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {error && (
                <div
                  className="p-3 border border-[#FECACA] bg-[#FEF2F2] text-[12px] text-[#B91C1C] rounded-xl"
                  role="alert"
                >
                  {error}
                </div>
              )}

              {member.quotaWarning && (
                <div className="p-3 border border-[#FDE68A] bg-[#FFFBEB] text-[12px] text-[#92400E] rounded-xl">
                  {member.quotaWarning}
                </div>
              )}

              <div className="space-y-3 border-b border-[#EEF0F3] pb-5">
                <div className="space-y-1.5">
                  <div className="text-[11.5px] font-medium text-[#6C7486]">
                    Assigned Gemini Model
                  </div>
                  <CustomSelect
                    id="piece-model-select"
                    ariaLabel="Assigned Gemini Model"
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
                      className="btn-subtle inline-flex items-center gap-1.5 px-3.5 py-2 text-[12px] font-medium text-[#B91C1C] rounded-xl"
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
                        className="px-3.5 py-2 text-[12px] font-medium text-white bg-[#B91C1C] rounded-xl hover:bg-[#991B1B]"
                      >
                        Confirm Permanent Kill
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmKill(false)}
                        className="px-2.5 py-2 text-[12px] text-[#6C7486] hover:text-[#111317]"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <dl className="grid grid-cols-2 gap-3.5 text-[12px] border-b border-[#EEF0F3] pb-5">
                <div>
                  <dt className="text-[#6C7486]">Channels</dt>
                  <dd className="font-mono text-[#111317] mt-0.5">
                    {member.channels.map((c) => `#${c}`).join(', ') || '#main'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#6C7486]">Wake Mode</dt>
                  <dd className="font-mono text-[#111317] mt-0.5">
                    {member.wakeMode} (since #{member.waitSince})
                  </dd>
                </div>
                <div>
                  <dt className="text-[#6C7486]">Owned Sections</dt>
                  <dd className="font-mono text-[#111317] mt-0.5">
                    {member.ownedSections.length > 0
                      ? member.ownedSections.join(', ')
                      : 'Read-only / none'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#6C7486]">Turns / Last Post</dt>
                  <dd className="font-mono tabular-nums text-[#111317] mt-0.5">
                    {member.turnCount} turns · {member.lastPostSeq ? `#${member.lastPostSeq}` : 'none'}
                  </dd>
                </div>
              </dl>

              <div>
                <h3 className="text-[12px] font-semibold text-[#111317] mb-1.5">
                  Public Startup Brief
                </h3>
                <p className="text-[13px] text-[#343A46] leading-relaxed bg-[#F8F9FB] border border-[#EEF0F3] rounded-xl p-3.5">
                  {member.brief}
                </p>
              </div>

              <div>
                <h3 className="text-[12px] font-semibold text-[#111317] mb-2">
                  Conversation & Tool Log ({member.conversation.length})
                </h3>
                {member.conversation.length === 0 ? (
                  <p className="text-[12px] text-[#6C7486]">No turns recorded yet.</p>
                ) : (
                  <div className="space-y-2.5">
                    {member.conversation.map((entry) => (
                      <div
                        key={entry.id}
                        className="border border-[#EEF0F3] rounded-xl p-3.5 bg-[#F8F9FB] text-[12px]"
                      >
                        <div className="flex items-center justify-between font-mono text-[11px] text-[#6C7486] mb-1">
                          <span className="uppercase">{entry.toolName || entry.role}</span>
                          <span className="tabular-nums">{entry.timestamp.slice(11, 19)}</span>
                        </div>
                        <div className="text-[#262B35] whitespace-pre-wrap break-words leading-relaxed">
                          {entry.text}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
