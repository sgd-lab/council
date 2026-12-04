import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Search, X } from 'lucide-react';
import type { CouncilMember } from '../council/types';
import { COUNCIL_MOTION } from '../design/motion';
import { ChessPieceIcon } from './ChessPieceIcon';

export type CouncilTheme = 'light' | 'sepia' | 'dark';

export interface CommandPaletteAction {
  id: string;
  group: 'Views' | 'Theme' | 'Layout' | 'Chess Roster' | 'Actions';
  label: string;
  hint?: string;
  piece?: CouncilMember['chessPiece'];
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  actions: CommandPaletteAction[];
}

export function CommandPalette({ open, onClose, actions }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        a.group.toLowerCase().includes(q) ||
        (a.hint && a.hint.toLowerCase().includes(q)),
    );
  }, [actions, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
      } else if (e.key === 'Enter' && filtered[activeIdx]) {
        e.preventDefault();
        filtered[activeIdx].onSelect();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, filtered, activeIdx, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: COUNCIL_MOTION.durations.exit }}
          className="fixed inset-0 z-50 flex items-start justify-center pt-[14vh] px-4 bg-ink/25 backdrop-blur-[2px]"
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-label="Council Command Palette"
        >
          <motion.div
            initial={{ opacity: 0, y: -8, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.99 }}
            transition={{
              duration: COUNCIL_MOTION.durations.arrive,
              ease: COUNCIL_MOTION.curves.arrive,
            }}
            className="w-full max-w-[540px] popover-surface rounded-lg overflow-hidden border border-hairline-strong"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 px-3.5 py-2.5 border-b border-hairline">
              <Search className="w-4 h-4 text-ink-muted shrink-0" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActiveIdx(0);
                }}
                placeholder="Jump to view, chess piece, theme, or layout..."
                className="flex-1 bg-transparent text-[13.5px] text-ink placeholder:text-ink-faint focus:outline-none"
              />
              <button
                type="button"
                onClick={onClose}
                className="text-ink-muted hover:text-ink p-1"
                aria-label="Close command palette"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="max-h-[340px] overflow-y-auto divide-y divide-hairline/60">
              {filtered.length === 0 ? (
                <div className="px-4 py-6 text-[13px] text-ink-muted text-center">
                  No matching commands.
                </div>
              ) : (
                filtered.map((item, idx) => {
                  const selected = idx === activeIdx;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => setActiveIdx(idx)}
                      onClick={() => {
                        item.onSelect();
                        onClose();
                      }}
                      className={`w-full flex items-center justify-between gap-3 px-3.5 py-2 text-left text-[13px] transition-colors ${
                        selected ? 'bg-recessed text-ink' : 'text-ink-secondary hover:bg-desk'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        {item.piece && <ChessPieceIcon piece={item.piece} className="w-3.5 h-3.5 shrink-0" />}
                        <span className="truncate font-medium">{item.label}</span>
                      </span>
                      <span className="font-mono text-[11px] text-ink-muted shrink-0">
                        {item.hint ? `${item.group} · ${item.hint}` : item.group}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
            <div className="px-3.5 py-2 border-t border-hairline bg-desk flex items-center justify-between font-mono text-[11px] text-ink-muted">
              <span>↑↓ navigate · ↵ execute · esc close</span>
              <span>/council</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
