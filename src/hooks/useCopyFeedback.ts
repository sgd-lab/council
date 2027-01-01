import { useCallback, useEffect, useRef, useState } from 'react';

export const DEFAULT_COPY_FEEDBACK_MS = 1600;

export interface CopyFeedbackState {
  copied: boolean;
  liveMessage: string;
  copy: (text: string, label?: string) => Promise<boolean>;
  reset: () => void;
}

/**
 * Pure clipboard write helper with graceful execCommand fallback.
 */
export async function writeTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy textarea copy
  }
  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Shared copy-feedback hook (1600ms auto-reset + polite aria-live announcement)
 * for universal `Copy -> ✓ Copied` button morphs across Council.
 */
export function useCopyFeedback(
  resetMs = DEFAULT_COPY_FEEDBACK_MS,
): CopyFeedbackState {
  const [copied, setCopied] = useState(false);
  const [liveMessage, setLiveMessage] = useState('');
  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const reset = useCallback(() => {
    clearTimer();
    setCopied(false);
    setLiveMessage('');
  }, [clearTimer]);

  const copy = useCallback(
    async (text: string, label?: string) => {
      const ok = await writeTextToClipboard(text);
      if (!ok || !mountedRef.current) return ok;
      clearTimer();
      setCopied(true);
      setLiveMessage(label ? `${label} copied to clipboard` : 'Copied to clipboard');
      timerRef.current = window.setTimeout(() => {
        if (!mountedRef.current) return;
        setCopied(false);
        setLiveMessage('');
        timerRef.current = null;
      }, resetMs);
      return true;
    },
    [clearTimer, resetMs],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimer();
    };
  }, [clearTimer]);

  return { copied, liveMessage, copy, reset };
}
