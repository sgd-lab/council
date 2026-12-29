export type DrawerPresentation = 'drawer' | 'sheet';

export type WorkspaceSkeletonKind =
  | 'home'
  | 'chat'
  | 'studio'
  | 'library'
  | 'matrix'
  | 'settings'
  | 'pdf'
  | 'default';

export const DRAWER_DESKTOP_BREAKPOINT_PX = 1024;
export const SHEET_DISMISS_OFFSET_PX = 96;
export const SHEET_DISMISS_VELOCITY_PX = 520;
export const SHEET_FLICK_MIN_OFFSET_PX = 32;

/**
 * Resolves whether a contextual overlay renders as a desktop right-side drawer
 * (>= 1024px) or a mobile swipe-dismissible bottom sheet (< 1024px).
 */
export function resolveDrawerPresentation(viewportWidth: number): DrawerPresentation {
  if (!Number.isFinite(viewportWidth) || viewportWidth < DRAWER_DESKTOP_BREAKPOINT_PX) {
    return 'sheet';
  }
  return 'drawer';
}

/**
 * Determines whether a mobile bottom-sheet vertical drag gesture should dismiss the sheet.
 */
export function shouldDismissBottomSheetDrag(
  offsetY: number,
  velocityY: number,
): boolean {
  if (!Number.isFinite(offsetY) || !Number.isFinite(velocityY)) return false;
  if (offsetY >= SHEET_DISMISS_OFFSET_PX) return true;
  if (velocityY >= SHEET_DISMISS_VELOCITY_PX && offsetY >= SHEET_FLICK_MIN_OFFSET_PX) {
    return true;
  }
  return false;
}

/**
 * Formats byte sizes compactly for paste previews and attachment inspectors.
 */
export function formatPasteByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Sanitizes a user-edited filename for pasted files while preserving a safe extension.
 */
export function sanitizePasteFilename(rawName: string, fallbackExt = '.png'): string {
  const cleaned = rawName
    .trim()
    .replace(/[\r\n\t/\\:*?"<>|]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/-+(\.[a-z0-9]{1,8})$/i, '$1')
    .replace(/^-+|-+$/g, '');

  const normalizedExt = fallbackExt.startsWith('.') ? fallbackExt : `.${fallbackExt}`;
  if (!cleaned) {
    return `pasted-media${normalizedExt}`;
  }
  if (!/\.[a-z0-9]{1,8}$/i.test(cleaned)) {
    return `${cleaned}${normalizedExt}`;
  }
  return cleaned;
}

/**
 * Checks whether a clipboard file can be previewed inline as an image thumbnail.
 */
export function isPreviewableImageMime(mime: string, filename?: string): boolean {
  const normalizedMime = (mime || '').toLowerCase();
  if (
    normalizedMime === 'image/png' ||
    normalizedMime === 'image/jpeg' ||
    normalizedMime === 'image/jpg' ||
    normalizedMime === 'image/webp' ||
    normalizedMime === 'image/gif' ||
    normalizedMime === 'image/avif'
  ) {
    return true;
  }
  if (filename) {
    return /\.(png|jpe?g|webp|gif|avif)$/i.test(filename.trim());
  }
  return false;
}

/**
 * Maps any workspace fallback label to a layout-matched skeleton geometry across the entire app.
 */
export function classifyWorkspaceSkeletonKind(label: string): WorkspaceSkeletonKind {
  const s = (label || '').trim().toLowerCase();
  if (!s) return 'default';
  if (/home|launchpad/.test(s)) return 'home';
  if (/chat|conversation|thread|subagent|timeline/.test(s)) return 'chat';
  if (/studio|report|manuscript|publication|draft|audit|review|storm|roundtable/.test(s)) {
    return 'studio';
  }
  if (/library|vault|document|alert|graph|citation/.test(s)) return 'library';
  if (/matrix|table|extraction/.test(s)) return 'matrix';
  if (/pdf|reader|passage/.test(s)) return 'pdf';
  if (/setting|provider|privacy|backup|diagnostic|plugin|mcp|usage|skill/.test(s)) {
    return 'settings';
  }
  return 'default';
}
