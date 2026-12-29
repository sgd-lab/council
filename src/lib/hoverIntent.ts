/**
 * Pointer-aware hover-intent, 2D safe-triangle corridor geometry, and
 * shared horizontal toolbar hover-group controller (Linear / macOS menu bar ergonomics).
 */

export interface Point2D {
  x: number;
  y: number;
}

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const DEFAULT_HOVER_OPEN_DELAY_MS = 110;
export const DEFAULT_HOVER_CLOSE_GRACE_MS = 140;
export const DEFAULT_SAFE_TRIANGLE_PADDING_PX = 10;

/**
 * Returns true if the interaction comes from a fine hover-capable pointer
 * (mouse / trackpad). Never triggers for touch or pen input so touch users
 * always get clean tap-to-toggle behavior.
 */
export function isFineHoverPointer(
  pointerType?: string | null,
  matchesFineHoverMedia?: boolean,
): boolean {
  if (pointerType && pointerType !== 'mouse') {
    return false;
  }
  if (typeof matchesFineHoverMedia === 'boolean') {
    return matchesFineHoverMedia;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  }
  return pointerType === 'mouse';
}

function cross2D(o: Point2D, a: Point2D, b: Point2D): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/**
 * 2D point-in-triangle check using signed cross products (inclusive of edges).
 */
export function isPointInTriangle(
  pt: Point2D,
  a: Point2D,
  b: Point2D,
  c: Point2D,
): boolean {
  const d1 = cross2D(pt, a, b);
  const d2 = cross2D(pt, b, c);
  const d3 = cross2D(pt, c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

export function isPointInRect(
  pt: Point2D,
  rect: RectLike,
  padding = 0,
): boolean {
  return (
    pt.x >= rect.left - padding &&
    pt.x <= rect.right + padding &&
    pt.y >= rect.top - padding &&
    pt.y <= rect.bottom + padding
  );
}

/**
 * Computes the two near corners of `popupRect` facing `leavePoint`
 * so a diagonal cursor path from trigger -> popup stays inside the safe corridor
 * regardless of whether the popup dropped down, flipped up, or opened right/left.
 */
export function getSafeTriangleVertices(
  leavePoint: Point2D,
  popupRect: RectLike,
  padding = DEFAULT_SAFE_TRIANGLE_PADDING_PX,
): [Point2D, Point2D, Point2D] {
  const left = popupRect.left - padding;
  const right = popupRect.right + padding;
  const top = popupRect.top - padding;
  const bottom = popupRect.bottom + padding;

  // Popup is below the leave point (drop-down)
  if (leavePoint.y <= popupRect.top) {
    return [leavePoint, { x: left, y: top }, { x: right, y: top }];
  }
  // Popup is above the leave point (drop-up flip)
  if (leavePoint.y >= popupRect.bottom) {
    return [leavePoint, { x: left, y: bottom }, { x: right, y: bottom }];
  }
  // Popup is to the right of the leave point (right submenu)
  if (leavePoint.x <= popupRect.left) {
    return [leavePoint, { x: left, y: top }, { x: left, y: bottom }];
  }
  // Popup is to the left of the leave point (left submenu)
  if (leavePoint.x >= popupRect.right) {
    return [leavePoint, { x: right, y: top }, { x: right, y: bottom }];
  }
  // Fallback when leave point overlaps popup bounds
  return [leavePoint, { x: left, y: top }, { x: right, y: bottom }];
}

/**
 * Returns true if `cursor` lies inside the popup (with tolerance) OR inside
 * the 2D safe triangle formed between `leavePoint` and the popup's near corners.
 */
export function isInSafeTriangleCorridor(
  cursor: Point2D,
  leavePoint: Point2D,
  popupRect: RectLike,
  padding = DEFAULT_SAFE_TRIANGLE_PADDING_PX,
): boolean {
  if (isPointInRect(cursor, popupRect, padding)) {
    return true;
  }
  const [a, b, c] = getSafeTriangleVertices(leavePoint, popupRect, padding);
  return isPointInTriangle(cursor, a, b, c);
}

export interface HoverMenuGroupOptions {
  initialOpenDelayMs?: number;
  closeGraceMs?: number;
}

export interface HoverMenuGroupState {
  activeId: string | null;
  pinnedId: string | null;
}

export interface HoverMenuGroupController {
  getState(): HoverMenuGroupState;
  getOpenDelayMs(menuId: string): number;
  getCloseGraceMs(): number;
  open(menuId: string, options?: { pinned?: boolean }): void;
  close(menuId?: string): void;
  togglePin(menuId: string): boolean;
  isOpen(menuId: string): boolean;
  isPinned(menuId: string): boolean;
  subscribe(listener: (state: HoverMenuGroupState) => void): () => void;
}

/**
 * Shared toolbar hover-group state machine:
 * - When no menu in the group is open, hovering uses `initialOpenDelayMs` (110ms).
 * - Once any menu in the group is open, gliding horizontally to a sibling switches
 *   with `0ms` delay (macOS menu bar / Linear behavior).
 * - Clicking a trigger locks it open (`pinnedId`) until click-outside or Escape.
 */
export function createHoverMenuGroupController(
  options: HoverMenuGroupOptions = {},
): HoverMenuGroupController {
  const initialOpenDelayMs = options.initialOpenDelayMs ?? DEFAULT_HOVER_OPEN_DELAY_MS;
  const closeGraceMs = options.closeGraceMs ?? DEFAULT_HOVER_CLOSE_GRACE_MS;

  let state: HoverMenuGroupState = {
    activeId: null,
    pinnedId: null,
  };
  const listeners = new Set<(next: HoverMenuGroupState) => void>();

  const emit = () => {
    const snapshot: HoverMenuGroupState = { ...state };
    for (const listener of listeners) {
      listener(snapshot);
    }
  };

  return {
    getState() {
      return { ...state };
    },
    getOpenDelayMs(menuId: string) {
      if (state.activeId !== null && state.activeId !== menuId) {
        return 0;
      }
      if (state.activeId === menuId) {
        return 0;
      }
      return initialOpenDelayMs;
    },
    getCloseGraceMs() {
      return closeGraceMs;
    },
    open(menuId: string, opts?: { pinned?: boolean }) {
      const nextPinned = opts?.pinned ? menuId : state.pinnedId === menuId ? menuId : null;
      if (state.activeId === menuId && state.pinnedId === nextPinned) return;
      state = {
        activeId: menuId,
        pinnedId: nextPinned,
      };
      emit();
    },
    close(menuId?: string) {
      if (menuId && state.activeId !== menuId) return;
      if (state.activeId === null && state.pinnedId === null) return;
      state = {
        activeId: null,
        pinnedId: null,
      };
      emit();
    },
    togglePin(menuId: string) {
      if (state.activeId === menuId && state.pinnedId === menuId) {
        state = { activeId: null, pinnedId: null };
        emit();
        return false;
      }
      state = { activeId: menuId, pinnedId: menuId };
      emit();
      return true;
    },
    isOpen(menuId: string) {
      return state.activeId === menuId;
    },
    isPinned(menuId: string) {
      return state.pinnedId === menuId;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
