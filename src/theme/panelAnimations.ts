/**
 * Panel presence, navigation animation suppression, and reduced-motion-aware
 * duration tokens for Council workspace drawers and split panes.
 */

import { createContext, useContext, useEffect, useState } from 'react';

export type PanelAnimationDurationMs = 0 | 120 | 180 | 240 | 320;

export const DEFAULT_PANEL_ANIMATION_MS: PanelAnimationDurationMs = 180;
export const PANEL_ANIMATIONS_STORAGE_KEY = 'council:panel-animation-ms';

const PanelAnimationSuppressionContext = createContext(false);
export const PanelAnimationSuppressionProvider = PanelAnimationSuppressionContext.Provider;

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

/**
 * Holds panel animations off for two frames after a route/tab change so the new view paints
 * instantly without distracting sliding transitions.
 */
export function usePanelNavigationSuppression(navigationKey: string, animated: boolean): boolean {
  const [paintedNavigationKey, setPaintedNavigationKey] = useState<string | null>(null);
  const suppressed = animated && paintedNavigationKey !== navigationKey;

  useEffect(() => {
    if (!suppressed || typeof window === 'undefined') return;
    let releaseFrame = 0;
    const paintFrame = window.requestAnimationFrame(() => {
      releaseFrame = window.requestAnimationFrame(() => setPaintedNavigationKey(navigationKey));
    });
    return () => {
      window.cancelAnimationFrame(paintFrame);
      window.cancelAnimationFrame(releaseFrame);
    };
  }, [navigationKey, suppressed]);

  return suppressed;
}

export function usePanelAnimationSettings(
  durationMs: PanelAnimationDurationMs = DEFAULT_PANEL_ANIMATION_MS,
): { active: boolean; durationMs: PanelAnimationDurationMs } {
  const prefersReducedMotion = usePrefersReducedMotion();
  const suppressed = useContext(PanelAnimationSuppressionContext);
  return {
    active: durationMs > 0 && !prefersReducedMotion && !suppressed,
    durationMs,
  };
}

/** Keeps closing panels mounted for their CSS exit transition before unmounting. */
export function usePanelPresence<T>(
  open: boolean,
  value: T | null,
  animated: boolean,
  scopeKey: string | null,
  durationMs: PanelAnimationDurationMs = DEFAULT_PANEL_ANIMATION_MS,
): { present: boolean; value: T | null } {
  const [present, setPresent] = useState(open);
  const [retained, setRetained] = useState<{ scopeKey: string | null; value: T | null } | null>(
    open ? { scopeKey, value } : null,
  );

  if (open && (retained?.scopeKey !== scopeKey || retained.value !== value)) {
    setRetained({ scopeKey, value });
  }
  if (open && !present) setPresent(true);
  if (!open && !animated && present) setPresent(false);

  useEffect(() => {
    if (open || !animated || typeof window === 'undefined') return;
    const timer = window.setTimeout(() => setPresent(false), durationMs);
    return () => window.clearTimeout(timer);
  }, [animated, durationMs, open]);

  const retainedValue = retained?.scopeKey === scopeKey ? retained.value : null;
  const visible = open || (animated && present && retained?.scopeKey === scopeKey);
  return {
    present: visible,
    value: open ? value : visible ? retainedValue : null,
  };
}
