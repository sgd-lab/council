export const PASTE_PREVIEW_EVENT = 'council:paste-preview';

export interface PastePreviewRequestDetail {
  files: File[];
  sourceLabel?: string;
}

/**
 * Dispatches clipboard-pasted images/files to the app-wide in-place PastePreviewDrawer
 * so users preview, rename, attach to prompt, or save to Library without leaving context.
 */
export function requestPastePreview(files: File[], sourceLabel?: string): void {
  if (typeof window === 'undefined' || files.length === 0) return;
  window.dispatchEvent(
    new CustomEvent<PastePreviewRequestDetail>(PASTE_PREVIEW_EVENT, {
      detail: { files, sourceLabel },
    }),
  );
}
