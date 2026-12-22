/**
 * Zustand store coordinating right-panel research surfaces (PDF Passage Viewer,
 * Extraction Matrix / PRISMA / RoB, STORM Roundtable, Report Studio, Trace).
 */

import { create } from 'zustand';
import type { LibraryDocument } from '../council/client';
import type { PdfHighlight } from '../components/PdfPassageViewer';

export interface ResearchPanelsStoreState {
  activePdfDoc: LibraryDocument | null;
  activePdfPage: number;
  activePdfHighlight: PdfHighlight | null;
  activePdfTextFallback: string | null;
  inspectedEvidenceId: string | null;

  openPdfInRightPanel: (params: {
    doc: LibraryDocument;
    page?: number;
    highlight?: PdfHighlight | null;
    textFallback?: string | null;
  }) => void;
  clearActivePdf: () => void;
  setInspectedEvidenceId: (evidenceId: string | null) => void;
}

export const useResearchPanelsStore = create<ResearchPanelsStoreState>((set) => ({
  activePdfDoc: null,
  activePdfPage: 1,
  activePdfHighlight: null,
  activePdfTextFallback: null,
  inspectedEvidenceId: null,

  openPdfInRightPanel: ({ doc, page = 1, highlight = null, textFallback = null }) =>
    set({
      activePdfDoc: doc,
      activePdfPage: page,
      activePdfHighlight: highlight,
      activePdfTextFallback: textFallback,
    }),

  clearActivePdf: () =>
    set({
      activePdfDoc: null,
      activePdfPage: 1,
      activePdfHighlight: null,
      activePdfTextFallback: null,
    }),

  setInspectedEvidenceId: (evidenceId) => set({ inspectedEvidenceId: evidenceId }),
}));
