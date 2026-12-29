import { useCallback, useEffect, useRef } from 'react';

export interface HoverIntentOptions {
  /** Whether the menu/popover is currently open. */
  open: boolean;
  /** Controlled setter for open state. */
  onOpenChange: (next: boolean) => void;
  /**
   * Delay (ms) before opening on pointer hover when no sibling menu is open.
   * Defaults to 130ms (Apple/Linear hover-intent feel without accidental triggers).
   */
  openDelayMs?: number;
  /**
   * Grace period (ms) before closing when pointer leaves trigger/popup so users
   * can traverse diagonally from trigger to popup without dismissal.
   * Defaults to 240ms.
   */
  closeDelayMs?: number;
  /**
   * Optional shared menu-bar active key. When another sibling menu in the same
   * toolbar is already open, hovering this trigger scrubs open almost instantly (50ms).
   */
  siblingOpen?: boolean;
  /** Disable hover behavior (e.g. while disabled or editing). */
  disabled?: boolean;
}

function isFineHoverPointer(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

/**
 * Fine-pointer-only hover-intent controller for toolbar popovers and menus
 * (e.g. Studio Tools, Export / PDF Download, More menu).
 *
 * - Never triggers on touch/coarse pointers so mobile tap UX stays clean.
 * - Supports instant sibling scrubbing when moving across an open menu bar.
 * - Provides a generous diagonal-traversal close grace window.
 */
export function useHoverIntent({
  open,
  onOpenChange,
  openDelayMs = 130,
  closeDelayMs = 240,
  siblingOpen = false,
  disabled = false,
}: HoverIntentOptions) {
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const onPointerEnter = useCallback(() => {
    if (disabled || !isFineHoverPointer()) return;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (open) return;
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
    }
    const delay = siblingOpen ? 50 : openDelayMs;
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      onOpenChange(true);
    }, delay);
  }, [disabled, open, siblingOpen, openDelayMs, onOpenChange]);

  const onPointerLeave = useCallback(() => {
    if (disabled || !isFineHoverPointer()) return;
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (!open) return;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      onOpenChange(false);
    }, closeDelayMs);
  }, [disabled, open, closeDelayMs, onOpenChange]);

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  return {
    triggerHoverProps: {
      onPointerEnter,
      onPointerLeave,
    },
    popupHoverProps: {
      onPointerEnter: cancelClose,
      onPointerLeave,
    },
    clearTimers,
  };
}
