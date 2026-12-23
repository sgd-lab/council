/**
 * Workspace pane focus cycling (F6 / Shift+F6) and focus recovery controller.
 * Uses `data-workspace-area` and `data-workspace-order` markers on layout regions.
 */

const AREA_SELECTOR = '[data-workspace-area]';
const DIALOG_SELECTOR =
  '[role="dialog"]:not([aria-modal="false"]), [role="alertdialog"]:not([aria-modal="false"]), [aria-modal="true"], dialog[open]';
const FOCUS_BOUNDARY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open], [data-slot$="-popup"]:not([data-slot="tooltip-popup"]):not([role="tooltip"])';
const FOCUSABLE_SELECTOR =
  'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [contenteditable="true"], [tabindex]';

export type WorkspaceAreaName =
  | 'sidebar'
  | 'subagents'
  | 'conversation'
  | 'composer'
  | 'panel'
  | 'header'
  | 'content'
  | (string & {});

export interface WorkspaceAreaAttributes {
  readonly 'data-workspace-area': string;
  readonly 'data-workspace-order': number;
  readonly 'aria-label'?: string;
  readonly role?: 'region';
  readonly tabIndex: -1;
}

/** Props marking an element as a stop in the F6 / Shift+F6 pane focus cycle. */
export function workspaceAreaProps(
  name: WorkspaceAreaName,
  order: number,
  label?: string,
): WorkspaceAreaAttributes {
  return {
    'data-workspace-area': name,
    'data-workspace-order': order,
    ...(label ? { 'aria-label': label, role: 'region' as const } : {}),
    tabIndex: -1,
  };
}

export interface WorkspaceFocusTarget {
  readonly area: string;
  readonly selector?: string;
  readonly restore?: boolean;
}

export interface WorkspaceFocusController {
  focus: (name: string, restore?: boolean, selector?: string, keepScroll?: boolean) => boolean;
  move: (direction: 1 | -1, fromArea?: string, closingPalette?: boolean) => boolean;
  getLastArea: () => string | undefined;
  dispose: () => void;
}

function getWorkspaceArea(element: Element): HTMLElement | null {
  const area = element.closest<HTMLElement>(AREA_SELECTOR);
  if (area) return area;
  const root = element.getRootNode();
  if (typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot) {
    return getWorkspaceArea(root.host);
  }
  return null;
}

function isWorkspaceElementVisible(element: HTMLElement): boolean {
  if (
    !element.isConnected ||
    element.closest(
      '[hidden], [inert], [data-closed], [aria-hidden="true"], [data-slot="sidebar"][data-state="collapsed"], [data-workspace-unavailable="true"]',
    )
  ) {
    return false;
  }
  const view = element.ownerDocument.defaultView;
  if (view) {
    const style = view.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  const root = element.getRootNode();
  if (
    typeof ShadowRoot !== 'undefined' &&
    root instanceof ShadowRoot &&
    root.host instanceof HTMLElement &&
    !isWorkspaceElementVisible(root.host)
  ) {
    return false;
  }
  const rects = element.getClientRects();
  if (rects.length === 0) return false;
  return Array.from(rects).some((rect) => rect.width > 0 && rect.height > 0);
}

function scrollingAncestors(target: HTMLElement): HTMLElement[] {
  const view = target.ownerDocument.defaultView;
  if (!view) return [];
  const scrollers: HTMLElement[] = [];
  for (let element = target.parentElement; element; element = element.parentElement) {
    const { overflowY } = view.getComputedStyle(element);
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      element.scrollHeight > element.clientHeight
    ) {
      scrollers.push(element);
    }
  }
  return scrollers;
}

function isInScrollView(target: HTMLElement): boolean {
  const rect = target.getBoundingClientRect();
  return scrollingAncestors(target).every((scroller) => {
    const box = scroller.getBoundingClientRect();
    return rect.bottom > box.top && rect.top < box.bottom;
  });
}

/** Whether focus can return to `element` without surprising scrolling or hidden ancestors. */
export function canReturnFocusTo(element: HTMLElement): boolean {
  return (
    getWorkspaceArea(element) !== null &&
    isWorkspaceElementVisible(element) &&
    isInScrollView(element)
  );
}

/** Brings a restored control into view across nested scrollers without disturbing outer overflow. */
export function revealInScrollers(target: HTMLElement): void {
  for (const scroller of scrollingAncestors(target)) {
    const box = scroller.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    if (rect.top < box.top) {
      scroller.scrollTop -= box.top - rect.top;
    } else if (rect.bottom > box.bottom) {
      scroller.scrollTop += rect.bottom - box.bottom;
    }
  }
}

/** Creates a local area-focus controller for F6 / Shift+F6 cycling and lost-focus recovery. */
export function createWorkspaceFocusController(doc: Document): WorkspaceFocusController {
  const lastFocused = new Map<string, HTMLElement>();
  let lastArea: string | undefined;
  let keyboardArea: HTMLElement | undefined;
  let previousTarget: EventTarget | null = null;

  const unmarkKeyboardArea = () => {
    keyboardArea?.removeAttribute('data-workspace-keyboard-focus');
    keyboardArea = undefined;
  };

  const standsInFor = (element: HTMLElement, area: HTMLElement) =>
    element === area ||
    (element.tabIndex < 0 && element.hasAttribute('data-workspace-focus-default'));

  const markKeyboardArea = (target: HTMLElement) => {
    try {
      if (!target.matches(':focus-visible')) return;
    } catch {
      // Non-supporting environments still receive the focus ring mark.
    }
    keyboardArea = target;
    target.setAttribute('data-workspace-keyboard-focus', '');
  };

  const onFocusIn = (event: FocusEvent) => {
    if (event.target !== keyboardArea) unmarkKeyboardArea();
    const arrived = event.target !== previousTarget;
    previousTarget = event.target;
    if (!(event.target instanceof HTMLElement)) return;
    const area = getWorkspaceArea(event.target);
    const areaName = area?.dataset.workspaceArea;
    if (!area || !areaName) return;
    if (arrived && standsInFor(event.target, area)) markKeyboardArea(event.target);
    lastArea = areaName;
    const key = area.dataset.workspaceFocusKey ?? areaName;
    lastFocused.delete(key);
    const composed = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const target = composed.find((node): node is HTMLElement => node instanceof HTMLElement);
    lastFocused.set(key, target ?? event.target);
    if (lastFocused.size > 64) {
      const oldest = lastFocused.keys().next().value;
      if (oldest !== undefined) lastFocused.delete(oldest);
    }
  };

  let disposed = false;

  const onFocusOut = (event: FocusEvent) => {
    if (disposed) return;
    const lost = event.target;
    if (!(lost instanceof HTMLElement) || event.relatedTarget) return;
    const dialog = lost.closest<HTMLElement>(DIALOG_SELECTOR);
    const area = getWorkspaceArea(lost);
    const areaName = area?.dataset.workspaceArea;
    const recoveryArea = areaName === 'conversation' ? 'composer' : areaName;
    const win = doc.defaultView;
    const schedule = win?.requestAnimationFrame ?? ((cb: () => void) => setTimeout(cb, 0));
    schedule(() => {
      if (disposed) return;
      if (doc.activeElement !== doc.body || !doc.hasFocus()) return;
      if (isWorkspaceElementVisible(lost) && !lost.matches(':disabled')) return;
      if (recoveryArea && focus(recoveryArea, true, undefined, true)) return;
      if (dialog && isWorkspaceElementVisible(dialog)) {
        dialog.focus({ preventScroll: true });
        return;
      }
      focus('content');
    });
  };

  doc.addEventListener('focusin', onFocusIn);
  doc.addEventListener('focusout', onFocusOut);

  const isDisabled = (el: HTMLElement): boolean => {
    if ('disabled' in el && Boolean((el as HTMLButtonElement).disabled)) return true;
    return el.getAttribute('aria-disabled') === 'true';
  };

  const focusArea = (
    area: HTMLElement,
    restore = true,
    nested = true,
    keepScroll = false,
  ): boolean => {
    const areaName = area.dataset.workspaceArea ?? '';
    const key = area.dataset.workspaceFocusKey ?? areaName;
    const previous = restore ? lastFocused.get(key) : undefined;
    const usable = (element: HTMLElement) =>
      isWorkspaceElementVisible(element) &&
      !isDisabled(element) &&
      (!keepScroll || element === area || isInScrollView(element));
    const belongs = (element: HTMLElement) => getWorkspaceArea(element) === area && usable(element);

    const preferred = Array.from(
      area.querySelectorAll<HTMLElement>(
        '[data-workspace-focus-default], [aria-current="page"], [contenteditable="true"], textarea, input',
      ),
    ).find((element) =>
      nested && !standsInFor(element, area) ? usable(element) : belongs(element),
    );
    const fallback = Array.from(area.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).find(
      (element) => element.tabIndex >= 0 && belongs(element),
    );

    const surface = area.querySelector<HTMLElement>('[data-right-panel-surface-content]');
    const surfaceControl = surface
      ? Array.from(surface.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).find(
          (element) => belongs(element) && element.tabIndex >= 0,
        )
      : undefined;

    const isConversation = areaName === 'conversation';
    const candidates = new Set<HTMLElement | undefined>([
      previous &&
      previous !== area &&
      belongs(previous) &&
      (!isConversation || isInScrollView(previous))
        ? previous
        : undefined,
      preferred,
      surfaceControl,
      isConversation ? undefined : fallback,
      area,
    ]);

    for (const target of candidates) {
      if (!target) continue;
      target.focus({ preventScroll: true });
      const root = target.getRootNode();
      const active =
        typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot
          ? root.activeElement
          : doc.activeElement;
      if (active === target || (active && target.contains(active))) {
        if (target !== area && !isConversation && !keepScroll) {
          revealInScrollers(target);
        }
        if (standsInFor(target, area)) {
          markKeyboardArea(target);
        }
        lastArea = areaName;
        return true;
      }
    }
    return false;
  };

  const getVisibleAreas = (scope: Document | HTMLElement): HTMLElement[] =>
    Array.from(scope.querySelectorAll<HTMLElement>(AREA_SELECTOR)).filter(
      isWorkspaceElementVisible,
    );

  const focus = (name: string, restore = true, selector?: string, keepScroll = false): boolean => {
    const areas = getVisibleAreas(doc);
    const area =
      name === 'content'
        ? (areas.find((el) => el.dataset.workspaceArea === 'composer') ??
          areas.find((el) => el.matches('main')) ??
          areas.find((el) => el.dataset.workspaceArea === 'conversation') ??
          areas.find((el) => el.dataset.workspaceArea === 'panel'))
        : areas.find((el) => el.dataset.workspaceArea === name);
    if (!area) return false;
    if (selector) {
      const target = area.querySelector<HTMLElement>(selector);
      if (!target || !isWorkspaceElementVisible(target)) return false;
      target.focus({ preventScroll: true });
      return doc.activeElement === target;
    }
    return focusArea(area, restore, true, keepScroll);
  };

  const move = (direction: 1 | -1, fromArea?: string, closingPalette = false): boolean => {
    const appModal = Array.from(doc.querySelectorAll<HTMLElement>('[data-app-modal]')).find(
      isWorkspaceElementVisible,
    );
    const boundaries = Array.from(doc.querySelectorAll<HTMLElement>(FOCUS_BOUNDARY_SELECTOR)).filter(
      (boundary) => boundary !== appModal,
    );
    const activeEl = doc.activeElement;
    if (
      boundaries.some(
        (boundary) =>
          !(closingPalette && boundary.closest('[data-command-palette]')) &&
          (boundary.matches('[aria-modal="true"]') ||
            (activeEl !== null && boundary.contains(activeEl))) &&
          isWorkspaceElementVisible(boundary),
      )
    ) {
      return false;
    }

    const orderOf = (el: HTMLElement): number => {
      const raw = Number(el.dataset.workspaceOrder);
      return Number.isFinite(raw) ? raw : Number.MAX_SAFE_INTEGER;
    };
    const placeOf = (el: HTMLElement): number => {
      const outer = el.parentElement?.closest<HTMLElement>(AREA_SELECTOR);
      return outer ? placeOf(outer) : orderOf(el);
    };

    const areas = getVisibleAreas(appModal ?? doc).sort(
      (left, right) => placeOf(left) - placeOf(right) || orderOf(left) - orderOf(right),
    );
    if (areas.length === 0) return false;

    const activeArea =
      activeEl instanceof Element ? activeEl.closest<HTMLElement>(AREA_SELECTOR) : null;
    const currentId = fromArea ?? activeArea?.dataset.workspaceArea ?? lastArea;
    const activeIndex = fromArea || !activeArea ? -1 : areas.indexOf(activeArea);
    const currentIndex =
      activeIndex === -1
        ? areas.findIndex((area) => area.dataset.workspaceArea === currentId)
        : activeIndex;

    const nextIndex =
      currentIndex === -1
        ? direction === 1
          ? 0
          : areas.length - 1
        : (currentIndex + direction + areas.length) % areas.length;

    const nextArea = areas[nextIndex];
    return nextArea ? focusArea(nextArea, true, false) : false;
  };

  return {
    focus,
    move,
    getLastArea: () => lastArea,
    dispose: () => {
      disposed = true;
      unmarkKeyboardArea();
      doc.removeEventListener('focusin', onFocusIn);
      doc.removeEventListener('focusout', onFocusOut);
    },
  };
}

let sharedController: WorkspaceFocusController | null = null;
let sharedDocument: Document | null = null;

function getSharedController(): WorkspaceFocusController | null {
  if (typeof document === 'undefined') return null;
  if (sharedController && sharedDocument === document) return sharedController;
  sharedController?.dispose();
  sharedDocument = document;
  sharedController = createWorkspaceFocusController(document);
  return sharedController;
}

/** Cycle focus forward (`1`) or backward (`-1`) across visible workspace panes (F6 / Shift+F6). */
export function moveWorkspaceFocus(direction: 1 | -1, fromArea?: string): boolean {
  return getSharedController()?.move(direction, fromArea) ?? false;
}

/** Focus a named workspace area, restoring its last focused control if still valid. */
export function focusWorkspaceArea(name: WorkspaceAreaName, selector?: string): boolean {
  return getSharedController()?.focus(name, true, selector) ?? false;
}

/**
 * Pure helper to compute the next workspace area order in a cycle (for deterministic testing).
 */
export function computeNextWorkspaceAreaOrder(
  areas: ReadonlyArray<{ readonly name: string; readonly order: number; readonly visible?: boolean }>,
  currentName: string | undefined,
  direction: 1 | -1,
): string | null {
  const visible = areas
    .filter((a) => a.visible !== false)
    .slice()
    .sort((a, b) => a.order - b.order);
  if (visible.length === 0) return null;
  const currentIdx = currentName ? visible.findIndex((a) => a.name === currentName) : -1;
  const nextIdx =
    currentIdx === -1
      ? direction === 1
        ? 0
        : visible.length - 1
      : (currentIdx + direction + visible.length) % visible.length;
  return visible[nextIdx]?.name ?? null;
}
