import { memo, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { COUNCIL_MOTION } from '../../design/motion';

export interface NavigationChordBinding {
  /** Second key after `G` (single lowercase letter, e.g. 'h', 'l', 'a', 's', 'r', 'm'). */
  key: string;
  label: string;
  onTrigger: () => void;
}

const DEFAULT_CHORD_TIMEOUT_MS = 800;

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export interface UseNavigationChordsOptions {
  bindings: ReadonlyArray<NavigationChordBinding>;
  disabled?: boolean;
  timeoutMs?: number;
}

/**
 * #41 — Linear-style `G` navigation chords (`G H`, `G L`, `G A`, `G S`, `G R`, `G M`)
 * with an 800ms armed state for the floating `G → …` HUD overlay.
 */
export function useNavigationChords({
  bindings,
  disabled = false,
  timeoutMs = DEFAULT_CHORD_TIMEOUT_MS,
}: UseNavigationChordsOptions): {
  armed: boolean;
  lastMatched: string | null;
} {
  const [armed, setArmed] = useState(false);
  const [lastMatched, setLastMatched] = useState<string | null>(null);
  const bindingsRef = useRef(bindings);
  bindingsRef.current = bindings;
  const timerRef = useRef<number | null>(null);
  const matchedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (disabled) {
      setArmed(false);
      return;
    }

    const clearArmedTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableElement(event.target)) return;
      const key = event.key.toLowerCase();

      if (!armed) {
        if (key === 'g' && !event.shiftKey) {
          setArmed(true);
          clearArmedTimer();
          timerRef.current = window.setTimeout(() => {
            setArmed(false);
            timerRef.current = null;
          }, timeoutMs);
        }
        return;
      }

      clearArmedTimer();
      setArmed(false);

      if (key === 'escape') return;
      const match = bindingsRef.current.find((b) => b.key.toLowerCase() === key);
      if (match) {
        event.preventDefault();
        setLastMatched(`G ${match.key.toUpperCase()} · ${match.label}`);
        if (matchedTimerRef.current !== null) {
          window.clearTimeout(matchedTimerRef.current);
        }
        matchedTimerRef.current = window.setTimeout(() => {
          setLastMatched(null);
          matchedTimerRef.current = null;
        }, 700);
        match.onTrigger();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      clearArmedTimer();
    };
  }, [armed, disabled, timeoutMs]);

  useEffect(() => {
    return () => {
      if (matchedTimerRef.current !== null) {
        window.clearTimeout(matchedTimerRef.current);
        matchedTimerRef.current = null;
      }
    };
  }, []);

  return { armed, lastMatched };
}

export interface ChordHudOverlayProps {
  armed: boolean;
  lastMatched?: string | null;
  bindings: ReadonlyArray<Pick<NavigationChordBinding, 'key' | 'label'>>;
}

export const ChordHudOverlay = memo(function ChordHudOverlay({
  armed,
  lastMatched,
  bindings,
}: ChordHudOverlayProps) {
  return (
    <AnimatePresence>
      {(armed || lastMatched) && (
        <motion.div
          key={armed ? 'armed' : 'matched'}
          initial={{ opacity: 0, y: 6, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 4, scale: 0.98 }}
          transition={COUNCIL_MOTION.springSnappy}
          role="status"
          aria-live="polite"
          data-testid="navigation-chord-hud"
          className="fixed bottom-4 right-4 z-[90] pointer-events-none rounded-xl border border-hairline-strong bg-elevated/95 backdrop-blur-md shadow-lg px-3 py-2 text-[11.5px] text-ink"
        >
          {armed ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 font-mono font-semibold text-accent">
                <kbd className="px-1.5 py-0.5 rounded bg-accent-tint border border-accent/30 text-[10.5px]">
                  G
                </kbd>
                <span>→</span>
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {bindings.map((b) => (
                  <span key={b.key} className="inline-flex items-center gap-1 text-ink-secondary">
                    <kbd className="px-1 py-0.5 rounded bg-desk border border-hairline font-mono text-[10px] text-ink">
                      {b.key.toUpperCase()}
                    </kbd>
                    <span>{b.label}</span>
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <span className="font-mono text-[11px] text-accent">{lastMatched}</span>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
});
