/**
 * Keyboard navigation utilities for BoardView (J/K #seq traversal)
 * and global Cmd/Ctrl+K Command Palette shortcuts.
 */

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export function nextSeqIndex(
  currentIndex: number,
  total: number,
  direction: 'next' | 'prev',
): number {
  if (total <= 0) return -1;
  if (currentIndex < 0) return direction === 'next' ? 0 : total - 1;
  return direction === 'next'
    ? Math.min(total - 1, currentIndex + 1)
    : Math.max(0, currentIndex - 1);
}
