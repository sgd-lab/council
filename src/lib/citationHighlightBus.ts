/**
 * Lightweight pub/sub bus for bidirectional citation cross-highlighting (#11)
 * between inline manuscript badges ([04]) and the References Dossier, plus
 * hover-to-preview inline diff state (#39) and unified issue-stepper jumps (#38).
 */

type CitationHoverListener = (evidenceId: string | null) => void;
const citationListeners = new Set<CitationHoverListener>();
let currentHoveredCitationId: string | null = null;

export function setHoveredCitationId(evidenceId: string | null): void {
  if (currentHoveredCitationId === evidenceId) return;
  currentHoveredCitationId = evidenceId;
  for (const listener of citationListeners) {
    listener(evidenceId);
  }
  if (typeof document !== 'undefined') {
    document.querySelectorAll<HTMLElement>('[data-evidence-id]').forEach((el) => {
      if (evidenceId && el.dataset.evidenceId === evidenceId) {
        el.classList.add('citation-cross-highlight');
      } else {
        el.classList.remove('citation-cross-highlight');
      }
    });
  }
}

export function getHoveredCitationId(): string | null {
  return currentHoveredCitationId;
}

export function subscribeHoveredCitation(listener: CitationHoverListener): () => void {
  citationListeners.add(listener);
  return () => {
    citationListeners.delete(listener);
  };
}

export interface HoverDiffPreviewPayload {
  id: string;
  originalText: string;
  suggestedText: string;
  sourceLabel?: string;
}

type HoverDiffListener = (payload: HoverDiffPreviewPayload | null) => void;
const diffListeners = new Set<HoverDiffListener>();
let currentDiffPreview: HoverDiffPreviewPayload | null = null;

export function setHoverDiffPreview(payload: HoverDiffPreviewPayload | null): void {
  currentDiffPreview = payload;
  for (const listener of diffListeners) {
    listener(payload);
  }
}

export function subscribeHoverDiffPreview(listener: HoverDiffListener): () => void {
  diffListeners.add(listener);
  return () => {
    diffListeners.delete(listener);
  };
}

export function getHoverDiffPreview(): HoverDiffPreviewPayload | null {
  return currentDiffPreview;
}
