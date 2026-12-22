import type { LegendListRef } from '@legendapp/list/react';
import { useCallback, useEffect, useRef, type RefObject } from 'react';

/**
 * Attaches to a `@legendapp/list/react` `LegendList` ref and notifies `onChange`
 * whenever layout size or scroll edge status changes without a DOM scroll event.
 */
export function useLegendListRef(
  listRef: RefObject<LegendListRef | null>,
  onChange: () => void,
) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const cleanupRef = useRef<(() => void) | null>(null);

  const notify = useCallback(() => {
    onChangeRef.current();
  }, []);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  return useCallback(
    (list: LegendListRef | null) => {
      cleanupRef.current?.();
      cleanupRef.current = null;
      listRef.current = list;
      if (!list) return;
      const state = list.getState();
      const stops = [
        state.listen('totalSize', notify),
        state.listen('headerSize', notify),
        state.listen('footerSize', notify),
        state.listen('isAtStart', notify),
        state.listen('isAtEnd', notify),
      ];
      notify();
      cleanupRef.current = () => {
        for (const stop of stops) stop();
      };
    },
    [listRef, notify],
  );
}
