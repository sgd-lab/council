import { memo, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';

export interface PdfZoomLightboxProps {
  open: boolean;
  imageSrc: string | null;
  caption?: string;
  pageNumber?: number;
  onClose: () => void;
}

/**
 * Wheel-zoomable, pointer-draggable figure/table lightbox for PDF reader (#17).
 */
export const PdfZoomLightbox = memo(function PdfZoomLightbox({
  open,
  imageSrc,
  caption,
  pageNumber,
  onClose,
}: PdfZoomLightboxProps) {
  const [scale, setScale] = useState(1.25);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null,
  );
  const viewportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.15 : -0.15;
      setScale((s) => Math.max(0.75, Math.min(4, Number((s + delta).toFixed(2)))));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [open, imageSrc]);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    setScale(1.25);
    setOffset({ x: 0, y: 0 });
  }, [open, imageSrc]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setScale((s) => Math.min(4, Number((s + 0.25).toFixed(2))));
      } else if (e.key === '-') {
        e.preventDefault();
        setScale((s) => Math.max(0.75, Number((s - 0.25).toFixed(2))));
      } else if (e.key === '0') {
        e.preventDefault();
        setScale(1);
        setOffset({ x: 0, y: 0 });
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open]);

  if (!open || !imageSrc) return null;

  const modal = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={caption ? `Zoom figure: ${caption}` : 'PDF figure zoom lightbox'}
      data-testid="pdf-zoom-lightbox"
      className="fixed inset-0 z-[95] flex flex-col bg-ink/85 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex items-center justify-between px-4 py-2.5 border-b border-paper/15 bg-ink/90 text-paper"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0 flex items-center gap-2">
          {pageNumber !== undefined && (
            <span className="font-mono text-[11px] tabular-nums px-1.5 py-0.5 rounded bg-paper/15">
              p. {pageNumber}
            </span>
          )}
          <span className="text-xs font-medium truncate">
            {caption || 'Figure / Table Zoom View'}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setScale((s) => Math.max(0.75, Number((s - 0.25).toFixed(2))))}
            aria-label="Zoom out"
            className="p-1.5 rounded-lg hover:bg-paper/15 transition-colors"
          >
            <ZoomOut className="size-4" aria-hidden="true" />
          </button>
          <span className="font-mono text-[11.5px] tabular-nums w-12 text-center">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setScale((s) => Math.min(4, Number((s + 0.25).toFixed(2))))}
            aria-label="Zoom in"
            className="p-1.5 rounded-lg hover:bg-paper/15 transition-colors"
          >
            <ZoomIn className="size-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => {
              setScale(1);
              setOffset({ x: 0, y: 0 });
            }}
            aria-label="Reset zoom"
            className="p-1.5 rounded-lg hover:bg-paper/15 transition-colors"
          >
            <RotateCcw className="size-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close zoom lightbox"
            className="ml-1 p-1.5 rounded-lg hover:bg-paper/15 transition-colors"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div
        ref={viewportRef}
        className="flex-1 overflow-hidden flex items-center justify-center cursor-grab active:cursor-grabbing select-none"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => {
          dragRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            origX: offset.x,
            origY: offset.y,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!dragRef.current) return;
          setOffset({
            x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
            y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
          });
        }}
        onPointerUp={(e) => {
          dragRef.current = null;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
        onPointerCancel={(e) => {
          dragRef.current = null;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
      >
        <img
          src={imageSrc}
          alt={caption || 'Zoomed PDF page region'}
          draggable={false}
          style={{
            transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
          }}
          className="max-h-[82vh] max-w-[90vw] rounded-lg shadow-2xl transition-transform duration-75"
        />
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
});
