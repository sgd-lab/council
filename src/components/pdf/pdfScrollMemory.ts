/**
 * Per-document PDF scroll & zoom memory (#20) and power shortcut dispatch (#22).
 */

export interface PdfViewportMemory {
  page: number;
  scrollTop: number;
  zoom: number;
  updatedAt: number;
}

const KEY_PREFIX = 'council:pdf-viewport:v1:';

export function loadPdfViewportMemory(docId: string): PdfViewportMemory | null {
  if (typeof window === 'undefined' || !docId) return null;
  try {
    const raw = window.localStorage.getItem(`${KEY_PREFIX}${docId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PdfViewportMemory>;
    if (
      typeof parsed.page === 'number' &&
      Number.isFinite(parsed.page) &&
      parsed.page >= 1 &&
      typeof parsed.scrollTop === 'number' &&
      Number.isFinite(parsed.scrollTop) &&
      parsed.scrollTop >= 0 &&
      typeof parsed.zoom === 'number' &&
      Number.isFinite(parsed.zoom) &&
      parsed.zoom > 0
    ) {
      return {
        page: parsed.page,
        scrollTop: parsed.scrollTop,
        zoom: parsed.zoom,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function savePdfViewportMemory(docId: string, state: Omit<PdfViewportMemory, 'updatedAt'>): void {
  if (typeof window === 'undefined' || !docId) return;
  try {
    window.localStorage.setItem(
      `${KEY_PREFIX}${docId}`,
      JSON.stringify({ ...state, updatedAt: Date.now() }),
    );
  } catch {
    // ignore quota errors
  }
}

export interface PdfPowerShortcutHandlers {
  onNextPage: () => void;
  onPrevPage: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onFitWidth: () => void;
  onHighlight?: () => void;
  onNextCitedPassage?: () => void;
  onPrevCitedPassage?: () => void;
}

/**
 * Handles PDF reader power shortcuts (#22) when focus is outside inputs:
 * J/K next/prev page, +/-/0 zoom, W fit-width, H highlight, N/P next/prev cited passage.
 */
export function dispatchPdfPowerShortcut(
  e: KeyboardEvent,
  handlers: PdfPowerShortcutHandlers,
): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  const target = e.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable)
  ) {
    return false;
  }

  const key = e.key;
  const lower = key.toLowerCase();
  if (lower === 'j') {
    e.preventDefault();
    handlers.onNextPage();
    return true;
  }
  if (lower === 'k') {
    e.preventDefault();
    handlers.onPrevPage();
    return true;
  }
  if (key === '+' || key === '=') {
    e.preventDefault();
    handlers.onZoomIn();
    return true;
  }
  if (key === '-') {
    e.preventDefault();
    handlers.onZoomOut();
    return true;
  }
  if (key === '0') {
    e.preventDefault();
    handlers.onZoomReset();
    return true;
  }
  if (lower === 'w') {
    e.preventDefault();
    handlers.onFitWidth();
    return true;
  }
  if (lower === 'h' && handlers.onHighlight) {
    e.preventDefault();
    handlers.onHighlight();
    return true;
  }
  if (lower === 'n' && handlers.onNextCitedPassage) {
    e.preventDefault();
    handlers.onNextCitedPassage();
    return true;
  }
  if (lower === 'p' && handlers.onPrevCitedPassage) {
    e.preventDefault();
    handlers.onPrevCitedPassage();
    return true;
  }
  return false;
}
