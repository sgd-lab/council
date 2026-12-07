import React, { memo, useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';

export interface KeyboardShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

interface ShortcutEntry {
  keys: string[];
  note?: string;
  label: string;
}

interface ShortcutGroup {
  title: string;
  items: ShortcutEntry[];
}

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'Navigation & Tabs',
    items: [
      { keys: ['⌘K', 'Ctrl+K'], label: 'Global Search' },
      { keys: ['Alt + 1–9'], label: 'Switch Open Tab' },
      { keys: ['Ctrl+Shift+T'], label: 'Reopen Closed Tab' },
      { keys: ['Middle-Click Tab'], label: 'Close Tab' },
      { keys: ['Right-Click Tab'], label: 'Pin / Close Others' },
      { keys: ['Double-Click Tab Bar'], label: 'New Tab' },
    ],
  },
  {
    title: 'Research Composer',
    items: [
      { keys: ['/'], label: 'Research Skills' },
      { keys: ['@'], label: 'Mention & Scope File/Folder' },
      { keys: ['↑'], note: 'empty box', label: 'Recall Last Prompt' },
      { keys: ['Enter'], label: 'Send' },
      { keys: ['Shift+Enter'], label: 'Newline' },
      { keys: ['Drop Files'], label: 'Upload & Auto-Scope' },
    ],
  },
  {
    title: 'Library & Reader',
    items: [
      { keys: ['Drag Card → Folder'], label: 'File Document' },
      { keys: ['Select Text in Reader'], label: 'Ask Chat About Excerpt' },
      { keys: ['Ctrl+F'], note: 'in Reader', label: 'Find in Document' },
    ],
  },
  {
    title: 'Studio & Views',
    items: [
      { keys: ['?'], label: 'Open Shortcuts' },
      { keys: ['Esc'], label: 'Close Popover / Modal' },
    ],
  },
];

export const KeyboardShortcutsModal: React.FC<KeyboardShortcutsModalProps> = memo(
  ({ open, onClose }) => {
    useEffect(() => {
      if (!open) return;
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        }
      };
      window.addEventListener('keydown', handleKeyDown);
      return () => window.removeEventListener('keydown', handleKeyDown);
    }, [open, onClose]);

    if (!open) return null;

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="keyboard-shortcuts-title"
        data-testid="keyboard-shortcuts-modal"
        onClick={onClose}
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-backdrop backdrop-blur-[2px]"
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-2xl rounded-2xl bg-paper border border-hairline-strong shadow-2xl overflow-hidden"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-hairline bg-elevated">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-desk border border-hairline text-ink-secondary shrink-0">
                <Keyboard className="w-4 h-4" />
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

          {/* 2-Column Swiss-Editorial Grid */}
          <div className="p-6 grid grid-cols-1 sm:grid-cols-2 gap-6 max-h-[75vh] overflow-y-auto">
            {SHORTCUT_GROUPS.map((group) => (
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
                              {k}
                            </kbd>
                          </React.Fragment>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between px-6 py-3 border-t border-hairline bg-desk/60 text-[11.5px] text-ink-muted">
            <span>Tip: Press <kbd className="px-1 py-0.5 rounded bg-paper border border-hairline font-mono text-[10.5px] text-ink">?</kbd> anytime outside text inputs to reopen this sheet.</span>
            <button
              type="button"
              onClick={onClose}
              className="btn-subtle px-2.5 py-1 rounded-md text-[11.5px] font-medium"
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
