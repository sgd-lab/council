export const COHERENCE_JUMP_EVENT = 'council:coherence-jump-paragraph';

export interface CoherenceJumpTarget {
  sessionId: string;
  sectionHeading?: string;
  excerpt?: string;
  charOffset?: number;
  chapterTitle?: string;
}

let pendingJumpTarget: CoherenceJumpTarget | null = null;
let pendingJumpTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Schedules a scroll-to-paragraph jump in RichReportEditor.
 * Stores the target briefly in memory so cross-chapter session switches
 * automatically scroll to the target paragraph once the new chapter mounts.
 */
export function requestJumpToChapterParagraph(target: CoherenceJumpTarget): void {
  if (typeof window === 'undefined') return;
  pendingJumpTarget = target;
  if (pendingJumpTimer !== null) {
    clearTimeout(pendingJumpTimer);
  }
  pendingJumpTimer = setTimeout(() => {
    pendingJumpTarget = null;
    pendingJumpTimer = null;
  }, 6_000);

  window.dispatchEvent(
    new CustomEvent<CoherenceJumpTarget>(COHERENCE_JUMP_EVENT, {
      detail: target,
    }),
  );
}

export function consumePendingCoherenceJump(sessionId: string): CoherenceJumpTarget | null {
  if (!pendingJumpTarget || pendingJumpTarget.sessionId !== sessionId) {
    return null;
  }
  const next = pendingJumpTarget;
  pendingJumpTarget = null;
  if (pendingJumpTimer !== null) {
    clearTimeout(pendingJumpTimer);
    pendingJumpTimer = null;
  }
  return next;
}
