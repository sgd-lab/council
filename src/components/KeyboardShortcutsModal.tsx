import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { KeyboardGridIcon } from './icons';
import { SHORTCUT_GROUPS } from '../design/keyboard';
import { isMacPlatform } from '../lib/keybindings';

export interface KeyboardShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

export const KeyboardShortcutsModal: React.FC<KeyboardShortcutsModalProps> = memo(
  ({ open, onClose }) => {
    const dialogRef = useRef<HTMLDivElement>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const [filterQuery, setFilterQuery] = useState('');
    const isMac = useMemo(
      () => isMacPlatform(typeof navigator !== 'undefined' ? navigator.platform : 'Win32'),
      [],
    );

    const formatKeycap = (raw: string) => {
      if (!isMac) return raw.replace(/⌘/g, 'Ctrl+').replace(/⌥/g, 'Alt+').replace(/⇧/g, 'Shift+');
      return raw.replace(/\bCtrl\+/g, '⌘').replace(/\bAlt\+/g, '⌥').replace(/\bShift\+/g, '⇧');
    };

    const filteredGroups = useMemo(() => {
      const q = filterQuery.trim().toLowerCase();
      if (!q) return SHORTCUT_GROUPS;
      return SHORTCUT_GROUPS.map((group) => ({
        ...group,
        items: group.items.filter(
          (item) =>
            item.label.toLowerCase().includes(q) ||
            (item.note && item.note.toLowerCase().includes(q)) ||
            item.keys.some((k) => k.toLowerCase().includes(q)) ||
            group.title.toLowerCase().includes(q),
        ),
      })).filter((g) => g.items.length > 0);
    }, [filterQuery]);

    useEffect(() => {
      if (!open) {
        setFilterQuery('');
        return;
      }
      const prev = document.activeElement as HTMLElement | null;
      const rafId = requestAnimationFrame(() => {
        if (searchInputRef.current) {
          searchInputRef.current.focus();
        } else {
          dialogRef.current?.focus();
        }
      });

      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault();
          e.stopImmediatePropagation();
          onClose();
          return;
        }
        if (e.key === 'Tab' && dialogRef.current) {
          const els = dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]),input:not([disabled]),textarea,select,a[href],[tabindex]:not([tabindex="-1"])',
          );
          if (!els.length) return;
          const first = els[0];
          const last = els[els.length - 1];
          if (
            e.shiftKey &&
            (document.activeElement === first || document.activeElement === dialogRef.current)
          ) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      };
      window.addEventListener('keydown', handleKeyDown, true);
      return () => {
        cancelAnimationFrame(rafId);
        window.removeEventListener('keydown', handleKeyDown, true);
        prev?.focus?.();
      };
    }, [open, onClose]);

    if (!open) return null;

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="keyboard-shortcuts-title"
        data-testid="keyboard-shortcuts-modal"
        onClick={onClose}
        className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-backdrop backdrop-blur-[2px]"
      >
        <div
          ref={dialogRef}
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-2xl rounded-2xl bg-paper border border-hairline-strong shadow-2xl overflow-hidden focus:outline-none"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-hairline bg-elevated">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-desk border border-hairline text-ink-secondary shrink-0">
                <KeyboardGridIcon className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <h2
                  id="keyboard-shortcuts-title"
                  className="font-editorial text-[19px] font-semibold tracking-[-0.02em] text-ink leading-tight"
                >
                  Keyboard Shortcuts
                </h2>
                <p className="text-[12px] text-ink-muted">
                  Muscle-memory controls across tabs, composer, library, and reader
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close keyboard shortcuts"
              className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-desk transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Live Shortcut Filter */}
          <div className="px-6 py-2.5 border-b border-hairline bg-desk/40">
            <div className="relative flex items-center">
              <Search className="w-3.5 h-3.5 text-ink-faint absolute left-2.5 pointer-events-none" aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="text"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder="Filter shortcuts by action or key…"
                aria-label="Filter keyboard shortcuts"
                className="w-full h-8 pl-8 pr-7 rounded-lg bg-paper border border-hairline text-[12.5px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent"
              />
              {filterQuery && (
                <button
                  type="button"
                  onClick={() => setFilterQuery('')}
                  aria-label="Clear shortcut filter"
                  className="absolute right-2 p-0.5 rounded text-ink-faint hover:text-ink"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {/* 2-Column Swiss-Editorial Grid */}
          <div className="p-6 grid grid-cols-1 sm:grid-cols-2 gap-6 max-h-[68vh] overflow-y-auto">
            {filteredGroups.length === 0 ? (
              <div className="sm:col-span-2 py-8 text-center text-[13px] text-ink-muted">
                No shortcuts match "{filterQuery}".
              </div>
            ) : (
              filteredGroups.map((group) => (
              <section key={group.title} className="space-y-2.5">
                <h3 className="font-mono text-[10.5px] font-medium uppercase tracking-[0.09em] text-ink-muted pb-1 border-b border-hairline">
                  {group.title}
                </h3>
                <ul className="space-y-2">
                  {group.items.map((item) => (
                    <li
                      key={`${group.title}-${item.label}`}
                      className="flex items-center justify-between gap-3 text-[12.5px]"
                    >
                      <span className="text-ink-secondary truncate">
                        {item.label}
                        {item.note && (
                          <span className="ml-1.5 text-[11px] text-ink-faint">
                            ({item.note})
                          </span>
                        )}
                      </span>
                      <span className="inline-flex items-center gap-1 shrink-0">
                        {item.keys.map((k, idx) => (
                          <React.Fragment key={k}>
                            {idx > 0 && (
                              <span className="font-mono text-[10px] text-ink-faint">/</span>
                            )}
                            <kbd className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-desk border border-hairline-strong/80 border-b-2 font-mono text-[11px] font-medium text-ink tabular-nums shadow-2xs">
                              {formatKeycap(k)}
                            </kbd>
                          </React.Fragment>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between px-6 py-3 border-t border-hairline bg-desk/60 text-[11.5px] text-ink-muted">
            <span>Tip: Press <kbd className="px-1 py-0.5 rounded bg-paper border border-hairline font-mono text-[10.5px] text-ink">?</kbd> anytime outside text inputs to reopen this sheet.</span>
            <button
              type="button"
              onClick={onClose}
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-2.5 py-1 rounded-md text-[11.5px] font-medium"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    );
  },
);

export default KeyboardShortcutsModal;
