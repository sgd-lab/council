import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { NormalizedBox } from './pdfPassageHelpers';
import {
  getHighlightColorMeta,
  type PdfAnnotationRecord,
} from './annotations';
import {
  loadPdfjs,
  type PdfDocumentProxy,
  type PdfRenderTask,
  type PdfTextLayerTask,
} from './pdfjsRuntime';

export interface PdfPageSize {
  w: number;
  h: number;
}

export interface PdfPageFindHighlight {
  id: string;
  box: NormalizedBox;
  isActive: boolean;
}

export interface PdfPageCanvasProps {
  pdf: PdfDocumentProxy;
  pageNumber: number;
  size: PdfPageSize;
  scale: number;
  overlays: readonly NormalizedBox[];
  findHighlights: readonly PdfPageFindHighlight[];
  annotations?: readonly PdfAnnotationRecord[];
  activeAnnotationId?: string | null;
  onSelectAnnotation?: (annotation: PdfAnnotationRecord) => void;
  ring: boolean;
  register: (pageNumber: number, el: HTMLDivElement | null) => void;
  onRegionCrop?: (payload: { pageNumber: number; bbox: NormalizedBox; dataUrl: string }) => void;
}

export function PdfPageCanvas({
  pdf,
  pageNumber,
  size,
  scale,
  overlays,
  findHighlights,
  annotations = [],
  activeAnnotationId = null,
  onSelectAnnotation,
  ring,
  register,
  onRegionCrop,
}: PdfPageCanvasProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeRenderPromiseRef = useRef<Promise<void> | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [cropRect, setCropRect] = useState<{ startX: number; startY: number; curX: number; curY: number } | null>(null);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!e.altKey || e.button !== 0 || !onRegionCrop || !wrapRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = wrapRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    e.currentTarget.setPointerCapture(e.pointerId);
    setCropRect({ startX: x, startY: y, curX: x, curY: y });
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!cropRect || !wrapRef.current) return;
    e.preventDefault();
    const rect = wrapRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    setCropRect((prev) => (prev ? { ...prev, curX: x, curY: y } : null));
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!cropRect || !wrapRef.current || !canvasRef.current || !onRegionCrop) {
      setCropRect(null);
      return;
    }
    e.preventDefault();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const rect = wrapRef.current.getBoundingClientRect();
    const left = Math.min(cropRect.startX, cropRect.curX);
    const top = Math.min(cropRect.startY, cropRect.curY);
    const w = Math.abs(cropRect.curX - cropRect.startX);
    const h = Math.abs(cropRect.curY - cropRect.startY);
    setCropRect(null);
    if (w < 12 || h < 12 || rect.width <= 0 || rect.height <= 0) return;

    const nx = left / rect.width;
    const ny = top / rect.height;
    const nw = w / rect.width;
    const nh = h / rect.height;
    const src = canvasRef.current;
    if (src.width <= 0 || src.height <= 0) return;
    const out = document.createElement('canvas');
    const sx = Math.floor(nx * src.width);
    const sy = Math.floor(ny * src.height);
    const sw = Math.max(1, Math.floor(nw * src.width));
    const sh = Math.max(1, Math.floor(nh * src.height));
    out.width = sw;
    out.height = sh;
    const octx = out.getContext('2d');
    if (!octx) return;
    octx.drawImage(src, sx, sy, sw, sh, 0, 0, sw, sh);
    try {
      const dataUrl = out.toDataURL('image/png');
      onRegionCrop({ pageNumber, bbox: [nx, ny, nw, nh], dataUrl });
    } catch {
      // Ignore tainted canvas errors
    }
  };

  const width = size.w * scale;
  const height = size.h * scale;

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    register(pageNumber, el);
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setVisible(entry.isIntersecting);
        }
      },
      { rootMargin: '600px 0px' },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      register(pageNumber, null);
    };
  }, [pageNumber, register]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const textLayerDiv = textLayerRef.current;

    if (!visible || !canvas) {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      if (textLayerDiv) {
        textLayerDiv.replaceChildren();
      }
      return;
    }

    let cancelled = false;
    let renderTask: PdfRenderTask | null = null;
    let textLayerTask: PdfTextLayerTask | null = null;

    const prevRender = activeRenderPromiseRef.current;
    const currentRender = (async () => {
      if (prevRender) {
        try {
          await prevRender;
        } catch {
          // Prior render cancelled or failed; safe to reuse canvas now.
        }
      }
      if (cancelled) return;
      try {
        const [lib, page] = await Promise.all([loadPdfjs(), pdf.getPage(pageNumber)]);
        if (cancelled) return;

        const dpr = window.devicePixelRatio || 1;
        const renderViewport = page.getViewport({ scale: scale * dpr });
        canvas.width = Math.floor(renderViewport.width);
        canvas.height = Math.floor(renderViewport.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        renderTask = page.render({ canvasContext: ctx, viewport: renderViewport, canvas });

        const textRenderPromise = (async () => {
          if (!textLayerDiv) return;
          const cssViewport = page.getViewport({ scale });
          const textContent = await page.getTextContent();
          if (cancelled) return;
          textLayerDiv.replaceChildren();
          textLayerDiv.style.setProperty('--total-scale-factor', String(cssViewport.scale));
          textLayerDiv.style.setProperty('--scale-round-x', '1px');
          textLayerDiv.style.setProperty('--scale-round-y', '1px');
          textLayerTask = new lib.TextLayer({
            textContentSource: textContent,
            container: textLayerDiv,
            viewport: cssViewport,
          });
          await textLayerTask.render();
        })();

        await Promise.all([renderTask.promise, textRenderPromise]);
      } catch {
        try {
          renderTask?.cancel();
        } catch {
        }
        return;
      }
    })();
    activeRenderPromiseRef.current = currentRender;

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
      }
      try {
        textLayerTask?.cancel();
      } catch {
      }
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      if (textLayerDiv) {
        textLayerDiv.replaceChildren();
      }
    };
  }, [visible, pdf, pageNumber, scale]);

  return (
    <div
      ref={wrapRef}
      data-page={pageNumber}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => setCropRect(null)}
      className={`relative mx-auto mb-4 bg-white shadow-sm border border-hairline ${
        ring ? 'ring-2 ring-signal-warn pdf-pv-pulse' : ''
      } ${cropRect ? 'cursor-crosshair select-none' : ''}`}
      style={{ width, height }}
    >
      <canvas ref={canvasRef} style={{ width, height, display: 'block' }} />
      <div className="absolute inset-0 pointer-events-none z-[1]">
        {annotations.map((ann) => {
          const colorMeta = getHighlightColorMeta(ann.color);
          const isActive = activeAnnotationId === ann.id;
          return (ann.rects ?? []).map((rect, idx) => (
            <div
              key={`${ann.id}:${idx}`}
              data-pdf-annotation-id={ann.id}
              data-pdf-annotation-color={colorMeta.id}
              className={`absolute rounded-[2px] border mix-blend-multiply transition-shadow ${
                isActive ? `${colorMeta.activeOverlayClass} pdf-pv-pulse` : colorMeta.overlayClass
              }`}
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.w * 100}%`,
                height: `${rect.h * 100}%`,
              }}
            />
          ));
        })}
        {findHighlights.map((item) => (
          <div
            key={item.id}
            data-pdf-find-match={item.isActive ? 'active' : 'match'}
            className={
              item.isActive
                ? 'absolute bg-[var(--highlight-citation)] border border-signal-warn rounded-[2px] ring-2 ring-signal-warn/60'
                : 'absolute bg-warn-tint/80 border border-warn-border rounded-[2px]'
            }
            style={{
              left: `${item.box[0] * 100}%`,
              top: `${item.box[1] * 100}%`,
              width: `${item.box[2] * 100}%`,
              height: `${item.box[3] * 100}%`,
            }}
          />
        ))}
        {overlays.map((overlay, idx) => (
          <div
            key={idx}
            data-pdf-cell-highlight="true"
            className="absolute bg-[var(--highlight-citation)] border-2 border-signal-warn ring-2 ring-signal-warn/40 rounded-[2px] pdf-pv-pulse"
            style={{
              left: `${overlay[0] * 100}%`,
              top: `${overlay[1] * 100}%`,
              width: `${overlay[2] * 100}%`,
              height: `${overlay[3] * 100}%`,
            }}
          />
        ))}
      </div>
      <div
        ref={textLayerRef}
        data-testid={`pdf-text-layer-${pageNumber}`}
        className="textLayer pdf-page-text-layer"
      />
      {annotations.length > 0 && (
        <div className="absolute inset-y-0 right-1 z-[3] pointer-events-none">
          {annotations.map((ann) => {
            const anchorRect = ann.rects?.[0];
            if (!anchorRect) return null;
            const colorMeta = getHighlightColorMeta(ann.color);
            const isActive = activeAnnotationId === ann.id;
            return (
              <button
                key={`marker-${ann.id}`}
                type="button"
                data-testid={`pdf-annotation-marker-${ann.id}`}
                onClick={() => onSelectAnnotation?.(ann)}
                title={ann.note ? `Note: ${ann.note}` : `Highlight: ${(ann.quote ?? '').slice(0, 80)}`}
                aria-label={`Jump to annotation on page ${pageNumber}`}
                style={{ top: `${anchorRect.y * 100}%` }}
                className={`pointer-events-auto absolute right-0 w-3 h-3 rounded-full border shadow-xs transition-transform ${
                  colorMeta.swatchClass
                } ${isActive ? 'scale-125 ring-2 ring-ink' : 'opacity-85 hover:scale-115 hover:opacity-100'}`}
              />
            );
          })}
        </div>
      )}
      {cropRect && (
        <div
          data-testid="pdf-region-crop-marquee"
          className="pointer-events-none absolute z-[4] border-2 border-dashed border-accent bg-accent/15 rounded-[2px]"
          style={{
            left: Math.min(cropRect.startX, cropRect.curX),
            top: Math.min(cropRect.startY, cropRect.curY),
            width: Math.abs(cropRect.curX - cropRect.startX),
            height: Math.abs(cropRect.curY - cropRect.startY),
          }}
        />
      )}
      <span className="absolute bottom-1 right-2 z-[3] font-mono text-[10px] text-ink-muted select-none pointer-events-none">
        {pageNumber}
      </span>
    </div>
  );
}
