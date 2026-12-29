import { memo, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileUp, Library, MessageSquarePlus } from 'lucide-react';

export interface GlobalDropOverlayProps {
  onDropToChat?: (files: File[]) => void;
  onDropToLibrary?: (files: File[]) => void;
}

const ACCEPTED_BADGES = ['.pdf', '.bib', '.docx', '.md', '.png'];

/**
 * Full-window drag-and-drop overlay with dual-zone target routing (#26):
 * `Attach to Active Chat` vs. `Add to Global Library`.
 */
export const GlobalDropOverlay = memo(function GlobalDropOverlay({
  onDropToChat,
  onDropToLibrary,
}: GlobalDropOverlayProps) {
  const [dragging, setDragging] = useState(false);
  const [hoverZone, setHoverZone] = useState<'chat' | 'library' | null>(null);

  useEffect(() => {
    let dragDepth = 0;

    const hasFiles = (e: DragEvent) =>
      Array.from(e.dataTransfer?.types ?? []).includes('Files');

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth += 1;
      setDragging(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
    };
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        setDragging(false);
        setHoverZone(null);
      }
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth = 0;
      setDragging(false);
      setHoverZone(null);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  if (!dragging) return null;

  const handleDropFiles = (zone: 'chat' | 'library', e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const files = Array.from(e.dataTransfer.files ?? []);
    setDragging(false);
    setHoverZone(null);
    if (files.length === 0) return;
    if (zone === 'chat' && onDropToChat) {
      onDropToChat(files);
    } else if (zone === 'library' && onDropToLibrary) {
      onDropToLibrary(files);
    }
  };

  const overlay = (
    <div
      data-testid="global-drop-overlay"
      className="fixed inset-0 z-[94] bg-desk/80 backdrop-blur-sm p-6 flex flex-col items-center justify-center gap-4"
    >
      <div className="flex items-center gap-2 text-xs font-mono text-ink-muted">
        <FileUp className="size-4 text-accent" aria-hidden="true" />
        <span>Drop files to route into Council</span>
        <div className="flex items-center gap-1 ml-1">
          {ACCEPTED_BADGES.map((ext) => (
            <span
              key={ext}
              className="rounded border border-hairline bg-paper px-1.5 py-0.5 text-[10px] font-mono text-ink-secondary"
            >
              {ext}
            </span>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 w-full max-w-2xl">
        <div
          data-testid="drop-zone-chat"
          onDragOver={(e) => {
            e.preventDefault();
            setHoverZone('chat');
          }}
          onDragLeave={() => setHoverZone((z) => (z === 'chat' ? null : z))}
          onDrop={(e) => handleDropFiles('chat', e)}
          className={`flex flex-col items-center justify-center gap-2.5 rounded-2xl border-2 border-dashed p-10 transition-all ${
            hoverZone === 'chat'
              ? 'border-accent bg-accent-tint/55 scale-[1.01]'
              : 'border-hairline-strong bg-paper/95'
          }`}
        >
          <MessageSquarePlus className="size-7 text-accent" aria-hidden="true" />
          <div className="text-sm font-semibold text-ink">Attach to Active Chat</div>
          <p className="text-xs text-ink-muted text-center">
            Scope directly to the current research thread and prompt composer
          </p>
        </div>

        <div
          data-testid="drop-zone-library"
          onDragOver={(e) => {
            e.preventDefault();
            setHoverZone('library');
          }}
          onDragLeave={() => setHoverZone((z) => (z === 'library' ? null : z))}
          onDrop={(e) => handleDropFiles('library', e)}
          className={`flex flex-col items-center justify-center gap-2.5 rounded-2xl border-2 border-dashed p-10 transition-all ${
            hoverZone === 'library'
              ? 'border-accent bg-accent-tint/55 scale-[1.01]'
              : 'border-hairline-strong bg-paper/95'
          }`}
        >
          <Library className="size-7 text-accent" aria-hidden="true" />
          <div className="text-sm font-semibold text-ink">Add to Global Library</div>
          <p className="text-xs text-ink-muted text-center">
            Index into Knowledge Vault for cross-session citations and PDF reading
          </p>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(overlay, document.body) : overlay;
});
