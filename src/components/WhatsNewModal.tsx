import { memo, useEffect, useRef } from 'react';
import {
  X,
} from 'lucide-react';
import { BrainResearchIcon } from './icons';
import {
  LATEST_RELEASE_VERSION,
  WHATS_NEW_RELEASES,
  type WhatsNewItem,
} from '../council/whatsNew';

export interface WhatsNewModalProps {
  open: boolean;
  onClose: () => void;
}

const CATEGORY_BADGE_CLASS: Record<WhatsNewItem['category'], string> = {
  Performance: 'bg-accent-tint border-accent/30 text-accent',
  Accessibility: 'bg-done-tint border-done-border text-signal-done',
  Reliability: 'bg-warn-tint border-warn-border text-signal-warn',
  Trust: 'bg-desk border-hairline-strong text-ink-secondary',
  Feature: 'bg-desk border-hairline text-ink-secondary',
};

export const WhatsNewModal = memo(function WhatsNewModal({ open, onClose }: WhatsNewModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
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
        if (e.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      prev?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="whats-new-title"
      data-testid="whats-new-modal"
      onClick={onClose}
      className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-backdrop backdrop-blur-[2px]"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-2xl bg-paper border border-hairline-strong shadow-[var(--shadow-popover)] overflow-hidden focus:outline-none"
      >
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-hairline bg-elevated">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-accent-tint border border-accent/30 text-accent shrink-0">
              <BrainResearchIcon className="w-4 h-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2
                  id="whats-new-title"
                  className="font-editorial text-[19px] font-semibold tracking-[-0.02em] text-ink leading-tight"
                >
                  What&apos;s New in Council
                </h2>
                <span className="font-mono tabular-nums text-[10.5px] px-1.5 py-0.5 rounded bg-desk border border-hairline text-ink-muted">
                  v{LATEST_RELEASE_VERSION}
                </span>
              </div>
              <p className="text-[12px] text-ink-muted">
                Recent performance, accessibility, trust, and workflow releases
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close release notes"
            className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-desk transition-colors"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-6 space-y-6 max-h-[70vh] overflow-y-auto">
          {WHATS_NEW_RELEASES.map((release, idx) => (
            <section
              key={release.version}
              className={idx > 0 ? 'pt-5 border-t border-hairline space-y-3' : 'space-y-3'}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono tabular-nums text-[12px] font-semibold text-ink px-2 py-0.5 rounded-md bg-desk border border-hairline-strong">
                    v{release.version}
                  </span>
                  <h3 className="text-[14px] font-semibold text-ink">{release.headline}</h3>
                </div>
                <span className="font-mono tabular-nums text-[11px] text-ink-muted">
                  {release.date}
                </span>
              </div>

              <ul className="space-y-2.5">
                {release.items.map((item) => (
                  <li
                    key={`${release.version}-${item.title}`}
                    className="rounded-xl border border-hairline bg-elevated/70 p-3 space-y-1"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`font-mono text-[10px] uppercase tracking-[0.06em] px-1.5 py-0.5 rounded border ${CATEGORY_BADGE_CLASS[item.category]}`}
                      >
                        {item.category}
                      </span>
                      <span className="text-[12.5px] font-semibold text-ink">{item.title}</span>
                    </div>
                    <p className="text-[12px] text-ink-secondary leading-relaxed">{item.detail}</p>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>

        <div className="flex items-center justify-between px-6 py-3 border-t border-hairline bg-desk/60">
          <span className="font-mono tabular-nums text-[11px] text-ink-muted">
            Current build v{LATEST_RELEASE_VERSION}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-3.5 py-1.5 rounded-lg text-[12px] font-medium"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
});

export default WhatsNewModal;
