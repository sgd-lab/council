import type { PdfPageLike, PdfPageTextContent, PdfViewportLike } from './pdfPassageHelpers';

export interface PdfPageViewport extends PdfViewportLike {
  scale: number;
  rotation: number;
}

export interface PdfRenderTask {
  promise: Promise<void>;
  cancel: () => void;
}

export interface PdfTextLayerTask {
  render: () => Promise<void>;
  cancel: () => void;
}

export interface PdfPageProxy extends PdfPageLike {
  getViewport: (params: { scale: number; rotation?: number }) => PdfPageViewport;
  getTextContent: () => Promise<PdfPageTextContent>;
  render: (params: {
    canvasContext: CanvasRenderingContext2D;
    viewport: PdfPageViewport;
    canvas?: HTMLCanvasElement;
  }) => PdfRenderTask;
}

export interface PdfDocumentProxy {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfPageProxy>;
  destroy?: () => Promise<void> | void;
}

export interface PdfLoadingTask {
  promise: Promise<PdfDocumentProxy>;
  destroy?: () => Promise<void> | void;
}

export interface PdfTextLayerConstructor {
  new (params: {
    textContentSource: PdfPageTextContent;
    container: HTMLElement;
    viewport: PdfPageViewport;
  }): PdfTextLayerTask;
}

export interface PdfJsModule {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument: (source: { url: string }) => PdfLoadingTask;
  TextLayer: PdfTextLayerConstructor;
}

let pdfjsPromise: Promise<PdfJsModule> | null = null;

export function loadPdfjs(): Promise<PdfJsModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const lib = (await import('pdfjs-dist')) as unknown as PdfJsModule;
      const workerModule = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
      lib.GlobalWorkerOptions.workerSrc = workerModule.default;
      return lib;
    })();
    pdfjsPromise.catch(() => {
      pdfjsPromise = null;
    });
  }
  return pdfjsPromise;
}
