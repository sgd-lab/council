import { useMemo, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { X } from 'lucide-react';
import type { CouncilSession, MemberRole } from '../council/types';
import { roleToChessPiece } from '../council/protocol';
import { ChessPieceIcon } from './ChessPieceIcon';
import { CustomSelect, type SelectOption } from './CustomSelect';

interface SpawnPieceModalProps {
  open: boolean;
  session: CouncilSession;
  onClose: () => void;
  onSpawn: (payload: {
    name: string;
    role: MemberRole;
    brief: string;
    channels: string[];
    ownedSections?: string[];
    fork?: string;
    n?: number;
  }) => Promise<void>;
}

const ROLE_OPTIONS: Array<SelectOption<MemberRole>> = [
  { value: 'scout', label: 'Knight · Source Scout', description: 'Live web research & source harvesting' },
  { value: 'author', label: 'Rook · Section Author', description: 'Drafts owned report sections' },
  { value: 'auditor', label: 'Bishop · Citation Auditor', description: 'Verifies factual claims against sources' },
  { value: 'extractor', label: 'Pawn · Sharded Extractor', description: 'Parallel batch data extraction' },
  { value: 'strategist', label: 'Queen · Lead Strategist', description: 'High-level synthesis & counter-arguments' },
];

export function SpawnPieceModal({ open, session, onClose, onSpawn }: SpawnPieceModalProps) {
  const [name, setName] = useState('');
  const [role, setRole] = useState<MemberRole>('scout');
  const [brief, setBrief] = useState('');
  const [channel, setChannel] = useState('sources');
  const [ownedSection, setOwnedSection] = useState('');
  const [forkFrom, setForkFrom] = useState('');
  const [shardCount, setShardCount] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const channelOptions = useMemo<Array<SelectOption<string>>>(
    () =>
      session.channels
        .filter((c) => !c.archived)
        .map((c) => ({ value: c.name, label: `#${c.name}` })),
    [session.channels],
  );

  const forkOptions = useMemo<Array<SelectOption<string>>>(
    () => [
      { value: '', label: 'Start cold' },
      ...session.members.map((m) => ({ value: m.name, label: m.name })),
    ],
    [session.members],
  );

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !brief.trim()) {
      setError('Piece name and public brief are required.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await onSpawn({
        name: name.trim(),
        role,
        brief: brief.trim(),
        channels: [channel],
        ownedSections:
          role === 'author' && ownedSection.trim() ? [ownedSection.trim()] : undefined,
        fork: forkFrom || undefined,
        n: shardCount > 1 ? shardCount : undefined,
      });
      setName('');
      setBrief('');
      setOwnedSection('');
      setForkFrom('');
      setShardCount(1);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to spawn piece.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="spawn-modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#111317]/30 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="spawn-piece-title"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 6 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className="w-full max-w-lg popover-surface rounded-2xl overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-[#EEF0F3] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <ChessPieceIcon piece={roleToChessPiece(role)} className="w-4 h-4 text-[#111317]" />
                <h2 id="spawn-piece-title" className="font-editorial text-[18px] font-semibold text-[#111317]">
                  Spawn Council Piece
                </h2>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close spawn piece dialog"
                className="p-1.5 text-[#6C7486] hover:text-[#111317] hover:bg-[#F2F4F7] rounded-lg transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-6 space-y-4">
              {error && (
                <div
                  className="p-3 bg-[#FEF2F2] border border-[#FECACA] text-[12px] text-[#B91C1C] rounded-xl"
                  role="alert"
                >
                  {error}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor="spawn-piece-name" className="block text-[12px] font-medium text-[#525A6A] mb-1.5">
                    Piece Name (lowercase)
                  </label>
                  <input
                    id="spawn-piece-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. scout-eu"
                    className="w-full bg-[#F8F9FB] focus:bg-white border border-[#E4E7EC] focus:border-[#111317]/40 rounded-xl px-3 py-2 text-[13px] font-mono text-[#111317] focus:outline-none"
                  />
                </div>

                <div>
                  <div className="block text-[12px] font-medium text-[#525A6A] mb-1.5">
                    Chess Role
                  </div>
                  <CustomSelect
                    id="spawn-piece-role"
                    ariaLabel="Chess Role"
                    value={role}
                    options={ROLE_OPTIONS}
                    size="md"
                    minMenuWidth="w-64"
                    className="w-full"
                    onChange={setRole}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <div className="block text-[12px] font-medium text-[#525A6A] mb-1.5">
                    Channel
                  </div>
                  <CustomSelect
                    id="spawn-channel"
                    ariaLabel="Primary Channel"
                    value={channel}
                    options={channelOptions}
                    size="md"
                    minMenuWidth="w-44"
                    onChange={setChannel}
                  />
                </div>

                <div>
                  <div className="block text-[12px] font-medium text-[#525A6A] mb-1.5">
                    Fork Context
                  </div>
                  <CustomSelect
                    id="spawn-fork"
                    ariaLabel="Fork Warm Context"
                    value={forkFrom}
                    options={forkOptions}
                    size="md"
                    minMenuWidth="w-48"
                    onChange={setForkFrom}
                  />
                </div>

                <div>
                  <label htmlFor="spawn-shards" className="block text-[12px] font-medium text-[#525A6A] mb-1.5">
                    Shards (n)
                  </label>
                  <input
                    id="spawn-shards"
                    type="number"
                    min={1}
                    max={5}
                    value={shardCount}
                    onChange={(e) => setShardCount(Number(e.target.value) || 1)}
                    className="w-full bg-[#F8F9FB] focus:bg-white border border-[#E4E7EC] focus:border-[#111317]/40 rounded-xl px-3 py-2 text-[13px] font-mono tabular-nums focus:outline-none"
                  />
                </div>
              </div>

              {role === 'author' && (
                <div>
                  <label htmlFor="spawn-owned-section" className="block text-[12px] font-medium text-[#525A6A] mb-1.5">
                    Exclusive Section Slug
                  </label>
                  <input
                    id="spawn-owned-section"
                    type="text"
                    value={ownedSection}
                    onChange={(e) => setOwnedSection(e.target.value)}
                    placeholder="e.g. european-smr-outlook"
                    className="w-full bg-[#F8F9FB] focus:bg-white border border-[#E4E7EC] focus:border-[#111317]/40 rounded-xl px-3 py-2 text-[13px] font-mono focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label htmlFor="spawn-piece-brief" className="block text-[12px] font-medium text-[#525A6A] mb-1.5">
                  Public Startup Brief
                </label>
                <textarea
                  id="spawn-piece-brief"
                  rows={3}
                  value={brief}
                  onChange={(e) => setBrief(e.target.value)}
                  placeholder="State what this piece owns, what it must not touch, and what [done] looks like…"
                  className="w-full bg-[#F8F9FB] focus:bg-white border border-[#E4E7EC] focus:border-[#111317]/40 rounded-xl px-3.5 py-2.5 text-[13px] text-[#111317] focus:outline-none"
                />
              </div>

              <div className="pt-3 border-t border-[#EEF0F3] flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 text-[12.5px] font-medium text-[#525A6A] hover:text-[#111317] rounded-xl hover:bg-[#F2F4F7] transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="btn-ink px-4 py-2 text-[12.5px] font-medium rounded-xl disabled:opacity-50"
                >
                  {submitting ? 'Spawning…' : 'Spawn Piece'}
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
