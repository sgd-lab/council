/**
 * `mod+shift+d` dictation shortcut hook supporting `auto`, `hold`, and `toggle` modes
 * with `HOLD_THRESHOLD_MS = 300`.
 */

import { useEffect, useRef, type RefObject } from 'react';
import { isMacPlatform } from '../lib/keybindingMatching';
import type { VoiceInputState } from './voiceInputController';

export const HOLD_THRESHOLD_MS = 300;
export type VoiceShortcutMode = 'auto' | 'hold' | 'toggle';

export const VOICE_SHORTCUT_MODE_STORAGE_KEY = 'council:voice-shortcut-mode';

export function shouldFinishDictationOnRelease(
  mode: VoiceShortcutMode,
  elapsedMs: number,
): boolean {
  return mode === 'hold' || (mode === 'auto' && elapsedMs >= HOLD_THRESHOLD_MS);
}

export function isDictationChord(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>,
  platform?: string,
): boolean {
  const isMac = isMacPlatform(
    platform ?? (typeof navigator !== 'undefined' ? navigator.platform : 'Win32'),
  );
  const modPressed = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!modPressed || !event.shiftKey || event.altKey) return false;
  return event.code === 'KeyD' || (event.key ?? '').toLowerCase() === 'd';
}

export function loadSavedVoiceShortcutMode(): VoiceShortcutMode {
  if (typeof window === 'undefined') return 'auto';
  try {
    const raw = window.localStorage.getItem(VOICE_SHORTCUT_MODE_STORAGE_KEY);
    if (raw === 'auto' || raw === 'hold' || raw === 'toggle') return raw;
  } catch {
    // ignore
  }
  return 'auto';
}

export interface UseDictationShortcutOptions {
  readonly state: VoiceInputState;
  readonly start: () => Promise<void>;
  readonly stop: () => Promise<void>;
  readonly cancel: () => void;
  readonly mode?: VoiceShortcutMode;
  readonly disabled?: boolean;
  readonly targetRef?: RefObject<HTMLElement | null>;
}

export function useDictationShortcut({
  state,
  start,
  stop,
  cancel,
  mode = 'auto',
  disabled = false,
  targetRef,
}: UseDictationShortcutOptions): string {
  const latestRef = useRef({ state, start, stop, cancel, mode, disabled, targetRef });
  latestRef.current = { state, start, stop, cancel, mode, disabled, targetRef };

  const heldRef = useRef<{ code: string; startedAt: number; mode: VoiceShortcutMode } | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const cur = latestRef.current;
      if (event.isComposing || event.keyCode === 229) return;

      const phase = cur.state.phase;
      const isBusy = phase !== 'idle' && phase !== 'error';

      if (event.key === 'Escape' && isBusy) {
        event.preventDefault();
        event.stopImmediatePropagation();
        heldRef.current = null;
        cur.cancel();
        return;
      }

      if (!isDictationChord(event)) return;
      if (cur.disabled) return;

      // When targetRef is set and not currently recording, only respond if focus is inside target.
      if (!isBusy && cur.targetRef?.current) {
        const active = document.activeElement;
        if (active && active !== document.body && !cur.targetRef.current.contains(active)) {
          return;
        }
      }

      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;

      if (phase === 'recording') {
        heldRef.current = null;
        void cur.stop();
        return;
      }
      if (phase === 'idle' || phase === 'error') {
        heldRef.current = {
          code: event.code || event.key,
          startedAt: typeof performance !== 'undefined' ? performance.now() : Date.now(),
          mode: cur.mode,
        };
        void cur.start();
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      const press = heldRef.current;
      if (!press) return;
      const isReleasedKey =
        (event.code || event.key) === press.code ||
        event.key === 'Control' ||
        event.key === 'Meta' ||
        event.key === 'Shift';
      if (!isReleasedKey) return;
      heldRef.current = null;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (shouldFinishDictationOnRelease(press.mode, now - press.startedAt)) {
        void latestRef.current.stop();
      }
    };

    const onBlur = () => {
      const press = heldRef.current;
      if (!press) return;
      heldRef.current = null;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (shouldFinishDictationOnRelease(press.mode, now - press.startedAt)) {
        void latestRef.current.stop();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const isMac =
    typeof navigator !== 'undefined' && isMacPlatform(navigator.platform);
  return isMac ? '⌘⇧D' : 'Ctrl+Shift+D';
}
