/**
 * Zustand store coordinating research reading surfaces:
 * - PDF Beside Draft (`PDF Left | Draft Right` split with collapsible Chat)
 * - Right-panel PDF Passage Viewer, Extraction Matrix, STORM Roundtable, Trace
 */

import { create } from 'zustand';
import type { LibraryDocument } from '../council/client';
import type { PdfHighlight } from '../components/PdfPassageViewer';

export const DEFAULT_BESIDE_DRAFT_WIDTH_PCT = 46;

export interface ResearchPanelsStoreState {
  activePdfDoc: LibraryDocument | null;
  activePdfPage: number;
  activePdfHighlight: PdfHighlight | null;
  activePdfTextFallback: string | null;
  inspectedEvidenceId: string | null;

  /** When true, the PDF reader glides to the left pane beside the Draft editor (Chat collapses to a toggle). */
  besideDraftOpen: boolean;
  besideDraftWidthPct: number;

  openPdfInRightPanel: (params: {
    doc: LibraryDocument;
    page?: number;
    highlight?: PdfHighlight | null;
    textFallback?: string | null;
  }) => void;
  openPdfBesideDraft: (params: {
    doc: LibraryDocument;
    page?: number;
    highlight?: PdfHighlight | null;
    textFallback?: string | null;
  }) => void;
  closePdfBesideDraft: () => void;
  setBesideDraftWidthPct: (next: number | ((prev: number) => number)) => void;
  clearActivePdf: () => void;
  setInspectedEvidenceId: (evidenceId: string | null) => void;
}

export const useResearchPanelsStore = create<ResearchPanelsStoreState>((set) => ({
  activePdfDoc: null,
  activePdfPage: 1,
  activePdfHighlight: null,
  activePdfTextFallback: null,
  inspectedEvidenceId: null,

  besideDraftOpen: false,
  besideDraftWidthPct: DEFAULT_BESIDE_DRAFT_WIDTH_PCT,

  openPdfInRightPanel: ({ doc, page = 1, highlight = null, textFallback = null }) =>
    set({
      activePdfDoc: doc,
      activePdfPage: page,
      activePdfHighlight: highlight,
      activePdfTextFallback: textFallback,
    }),

  openPdfBesideDraft: ({ doc, page = 1, highlight = null, textFallback = null }) =>
    set({
      activePdfDoc: doc,
      activePdfPage: page,
      activePdfHighlight: highlight,
      activePdfTextFallback: textFallback,
      besideDraftOpen: true,
    }),

  closePdfBesideDraft: () =>
    set({
      besideDraftOpen: false,
    }),

  setBesideDraftWidthPct: (next) =>
    set((state) => {
      const raw = typeof next === 'function' ? next(state.besideDraftWidthPct) : next;
      const clamped = Math.max(30, Math.min(62, Math.round(raw * 10) / 10));
      return { besideDraftWidthPct: clamped };
    }),

  clearActivePdf: () =>
    set({
      activePdfDoc: null,
      activePdfPage: 1,
      activePdfHighlight: null,
      activePdfTextFallback: null,
      besideDraftOpen: false,
    }),

  setInspectedEvidenceId: (evidenceId) => set({ inspectedEvidenceId: evidenceId }),
}));
