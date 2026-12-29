/**
 * Pure, DOM-free helpers for living atmospheric surfaces, dual-edge scroll masks,
 * and motion choreography timing. Unit-tested via `node:test`.
 */

export type EdgeFadeState = 'none' | 'left' | 'right' | 'both';

export interface PointerRectLike {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface ClampedPointerPercent {
  readonly xPct: number;
  readonly yPct: number;
}

/**
 * Projects a client pointer coordinate into a container's [0, 100] percentage space,
 * returning a calm center-top default when geometry is degenerate or non-finite.
 */
export function clampPointerPercent(
  clientX: number,
  clientY: number,
  rect: PointerRectLike,
): ClampedPointerPercent {
  if (
    !Number.isFinite(clientX) ||
    !Number.isFinite(clientY) ||
    !Number.isFinite(rect.left) ||
    !Number.isFinite(rect.top) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    rect.width <= 0 ||
    rect.height <= 0
  ) {
    return { xPct: 50, yPct: 22 };
  }

  const rawX = ((clientX - rect.left) / rect.width) * 100;
  const rawY = ((clientY - rect.top) / rect.height) * 100;

  return {
    xPct: Math.max(0, Math.min(100, Math.round(rawX * 10) / 10)),
    yPct: Math.max(0, Math.min(100, Math.round(rawY * 10) / 10)),
  };
}

/**
 * Determines which horizontal edges of a scrollable strip have clipped content
 * so CSS edge-fade masks appear only on overflowing sides.
 */
export function computeEdgeFadeState(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
  tolerancePx = 2,
): EdgeFadeState {
  if (
    !Number.isFinite(scrollLeft) ||
    !Number.isFinite(clientWidth) ||
    !Number.isFinite(scrollWidth) ||
    clientWidth <= 0 ||
    scrollWidth <= clientWidth + tolerancePx
  ) {
    return 'none';
  }

  const tol = Math.max(0, tolerancePx);
  const canScrollLeft = scrollLeft > tol;
  const canScrollRight = scrollLeft + clientWidth < scrollWidth - tol;

  if (canScrollLeft && canScrollRight) return 'both';
  if (canScrollLeft) return 'left';
  if (canScrollRight) return 'right';
  return 'none';
}

/**
 * Computes staggered card arrival delay in milliseconds (default 50ms cadence, capped at 400ms).
 */
export function computeCardStaggerDelayMs(
  index: number,
  stepMs = 50,
  maxMs = 400,
): number {
  if (!Number.isFinite(index) || index <= 0) return 0;
  if (!Number.isFinite(stepMs) || stepMs <= 0) return 0;
  const cap = Number.isFinite(maxMs) && maxMs >= 0 ? maxMs : 400;
  return Math.min(Math.floor(index) * stepMs, cap);
}

/**
 * Returns the canonical tab crossfade duration in milliseconds (150ms normal, 0ms reduced motion).
 */
export function getCrossfadeDurationMs(reducedMotion: boolean): number {
  return reducedMotion ? 0 : 150;
}
