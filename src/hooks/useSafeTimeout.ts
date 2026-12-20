import { useCallback, useEffect, useRef } from 'react';

export interface SafeTimeoutController {
  setSafeTimeout: (fn: () => void, ms: number) => number;
  clearSafeTimeout: (id: number | null | undefined) => void;
  clearAllTimeouts: () => void;
}

/**
 * Tracks all scheduled timeouts and clears them automatically on unmount
 * so fire-and-forget UI timers never fire setState on unmounted components (C-38).
 */
export function useSafeTimeout(): SafeTimeoutController {
  const timersRef = useRef<Set<number>>(new Set());

  const clearSafeTimeout = useCallback((id: number | null | undefined) => {
    if (typeof id !== 'number') return;
    window.clearTimeout(id);
    timersRef.current.delete(id);
  }, []);

  const clearAllTimeouts = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current.clear();
  }, []);

  const setSafeTimeout = useCallback((fn: () => void, ms: number): number => {
    const id = window.setTimeout(() => {
      timersRef.current.delete(id);
      fn();
    }, ms);
    timersRef.current.add(id);
    return id;
  }, []);

  useEffect(() => {
    return () => {
      for (const id of timersRef.current) {
        window.clearTimeout(id);
      }
      timersRef.current.clear();
    };
  }, []);

  return { setSafeTimeout, clearSafeTimeout, clearAllTimeouts };
}
