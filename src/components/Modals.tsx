import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { X } from 'lucide-react';
import type { CouncilSession, MemberRole } from '../council/types';
import { roleToChessPiece } from '../council/protocol';
import { COUNCIL_MOTION } from '../design/motion';
import { ChessPieceIcon } from './ChessPieceIcon';
import { OptionSelect, type SelectOption } from './ui';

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
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const prevActive = document.activeElement as HTMLElement | null;
    const focusTimer = window.requestAnimationFrame(() => {
      const container = dialogRef.current;
      if (!container) return;
      const focusables = container.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      (focusables[0] ?? container).focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.cancelAnimationFrame(focusTimer);
      window.removeEventListener('keydown', onKey, true);
      prevActive?.focus?.();
    };
  }, [open]);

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
          transition={{ duration: COUNCIL_MOTION.durations.exit }}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
          className="fixed inset-0 z-[80] flex items-center justify-center bg-[var(--c-backdrop)] backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="spawn-piece-title"
        >
          <motion.div
            ref={dialogRef}
            tabIndex={-1}
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 6 }}
            transition={COUNCIL_MOTION.springSnappy}
            className="w-full max-w-lg popover-surface rounded-2xl overflow-hidden outline-none"
          >
            <div className="px-6 py-4 border-b border-hairline flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <ChessPieceIcon piece={roleToChessPiece(role)} className="w-4 h-4 text-ink" />
                <h2 id="spawn-piece-title" className="font-editorial text-[18px] font-semibold text-ink">
                  Spawn Council Piece
                </h2>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close spawn piece dialog"
                className="p-1.5 text-ink-muted hover:text-ink hover:bg-recessed rounded-lg transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-6 space-y-4 bg-paper">
              {error && (
                <div
                  className="p-3 bg-error-tint border border-error-border text-[12px] text-signal-error rounded-xl"
                  role="alert"
                >
                  {error}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor="spawn-piece-name" className="block text-[12px] font-medium text-ink-secondary mb-1.5">
                    Piece Name (lowercase)
                  </label>
                  <input
                    id="spawn-piece-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. scout-eu"
                    className="w-full bg-desk focus:bg-paper border border-hairline focus:border-accent rounded-xl px-3 py-2 text-[13px] font-mono text-ink placeholder:text-ink-faint focus:outline-none transition-colors"
                  />
                </div>

                <div>
                  <div className="block text-[12px] font-medium text-ink-secondary mb-1.5">
                    Chess Role
                  </div>
                  <OptionSelect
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
                  <div className="block text-[12px] font-medium text-ink-secondary mb-1.5">
                    Channel
                  </div>
                  <OptionSelect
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
                  <div className="block text-[12px] font-medium text-ink-secondary mb-1.5">
                    Fork Context
                  </div>
                  <OptionSelect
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
                  <label htmlFor="spawn-shards" className="block text-[12px] font-medium text-ink-secondary mb-1.5">
                    Shards (n)
                  </label>
                  <input
                    id="spawn-shards"
                    type="number"
                    min={1}
                    max={5}
                    value={shardCount}
                    onChange={(e) => setShardCount(Number(e.target.value) || 1)}
                    className="w-full bg-desk focus:bg-paper border border-hairline focus:border-accent rounded-xl px-3 py-2 text-[13px] font-mono tabular-nums text-ink focus:outline-none transition-colors"
                  />
                </div>
              </div>

              {role === 'author' && (
                <div>
                  <label htmlFor="spawn-owned-section" className="block text-[12px] font-medium text-ink-secondary mb-1.5">
                    Exclusive Section Slug
                  </label>
                  <input
                    id="spawn-owned-section"
                    type="text"
                    value={ownedSection}
                    onChange={(e) => setOwnedSection(e.target.value)}
                    placeholder="e.g. european-smr-outlook"
                    className="w-full bg-desk focus:bg-paper border border-hairline focus:border-accent rounded-xl px-3 py-2 text-[13px] font-mono text-ink placeholder:text-ink-faint focus:outline-none transition-colors"
                  />
                </div>
              )}

              <div>
                <label htmlFor="spawn-piece-brief" className="block text-[12px] font-medium text-ink-secondary mb-1.5">
                  Public Startup Brief
                </label>
                <textarea
                  id="spawn-piece-brief"
                  rows={3}
                  value={brief}
                  onChange={(e) => setBrief(e.target.value)}
                  placeholder="State what this piece owns, what it must not touch, and what [done] looks like…"
                  className="w-full bg-desk focus:bg-paper border border-hairline focus:border-accent rounded-xl px-3.5 py-2.5 text-[13px] text-ink placeholder:text-ink-faint focus:outline-none transition-colors"
                />
              </div>

              <div className="pt-3 border-t border-hairline flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 text-[12.5px] font-medium text-ink-secondary hover:text-ink rounded-xl hover:bg-recessed transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-4 py-2 text-[12.5px] font-medium rounded-xl disabled:opacity-50"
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
