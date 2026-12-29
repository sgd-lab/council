import { memo, useEffect, useMemo, useState } from 'react';
import { FileText, Image as ImageIcon, Paperclip, Trash2 } from 'lucide-react';
import { BooksMethodIcon } from './icons';
import {
  formatPasteByteSize,
  isPreviewableImageMime,
  sanitizePasteFilename,
} from '../design/drawerAndPasteHelpers';
import { Badge, Button, Input, ResponsiveDrawer, Spinner } from './ui';

interface DraftPasteEntry {
  id: string;
  file: File;
  filename: string;
  previewUrl: string | null;
  isImage: boolean;
  dimensions: { width: number; height: number } | null;
}

export interface PastePreviewDrawerProps {
  files: File[];
  sourceLabel?: string;
  onAttachToPrompt: (files: File[]) => Promise<void>;
  onSaveToLibraryOnly: (files: File[]) => Promise<void>;
  onDiscard: () => void;
}

function getFallbackExtension(file: File): string {
  const match = /\.[a-z0-9]{1,8}$/i.exec(file.name);
  if (match) return match[0];
  if (file.type === 'image/jpeg') return '.jpg';
  if (file.type === 'image/webp') return '.webp';
  if (file.type === 'image/gif') return '.gif';
  if (file.type === 'application/pdf') return '.pdf';
  return '.png';
}

/**
 * In-place Ctrl+V Paste Preview Drawer (desktop right slide-in) / Bottom Sheet (mobile).
 * Keeps the user's writing context uninterrupted instead of redirecting to the Library.
 */
export const PastePreviewDrawer = memo(function PastePreviewDrawer({
  files,
  sourceLabel,
  onAttachToPrompt,
  onSaveToLibraryOnly,
  onDiscard,
}: PastePreviewDrawerProps) {
  const [entries, setEntries] = useState<DraftPasteEntry[]>([]);
  const [submittingMode, setSubmittingMode] = useState<'attach' | 'library' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = files.length > 0;

  useEffect(() => {
    setError(null);
    setSubmittingMode(null);

    if (files.length === 0) {
      setEntries([]);
      return;
    }

    const createdUrls: string[] = [];
    const next: DraftPasteEntry[] = files.map((file, idx) => {
      const isImage = isPreviewableImageMime(file.type, file.name);
      const previewUrl = isImage ? URL.createObjectURL(file) : null;
      if (previewUrl) createdUrls.push(previewUrl);
      return {
        id: `${file.name}-${file.size}-${idx}`,
        file,
        filename: file.name,
        previewUrl,
        isImage,
        dimensions: null,
      };
    });
    setEntries(next);

    return () => {
      for (const url of createdUrls) {
        URL.revokeObjectURL(url);
      }
    };
  }, [files]);

  const totalBytes = useMemo(
    () => entries.reduce((sum, entry) => sum + entry.file.size, 0),
    [entries],
  );

  const buildFinalFiles = (): File[] =>
    entries.map((entry) => {
      const safeName = sanitizePasteFilename(entry.filename, getFallbackExtension(entry.file));
      if (safeName === entry.file.name) return entry.file;
      return new File([entry.file], safeName, {
        type: entry.file.type || 'application/octet-stream',
        lastModified: entry.file.lastModified,
      });
    });

  const handleAction = async (mode: 'attach' | 'library') => {
    if (entries.length === 0 || submittingMode) return;
    setSubmittingMode(mode);
    setError(null);
    try {
      const prepared = buildFinalFiles();
      if (mode === 'attach') {
        await onAttachToPrompt(prepared);
      } else {
        await onSaveToLibraryOnly(prepared);
      }
      onDiscard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save pasted media.');
    } finally {
      setSubmittingMode(null);
    }
  };

  const handleRemoveEntry = (id: string) => {
    setEntries((prev) => {
      const next = prev.filter((item) => item.id !== id);
      if (next.length === 0) {
        queueMicrotask(() => onDiscard());
      }
      return next;
    });
  };

  return (
    <ResponsiveDrawer
      open={open}
      onClose={onDiscard}
      size="md"
      data-testid="paste-preview-drawer"
      ariaLabel="Preview pasted media"
      icon={<ImageIcon className="size-4 text-accent" aria-hidden="true" />}
      title={
        entries.length === 1
          ? 'Pasted Media Preview'
          : `Pasted Media (${entries.length} files)`
      }
      subtitle={
        sourceLabel
          ? `Pasted in ${sourceLabel} · stays in place`
          : 'Inspect, rename, and attach in place'
      }
      bodyClassName="p-5 space-y-4"
      footer={
        <div className="space-y-2.5">
          <div className="flex items-center justify-between text-[11px] font-mono text-ink-muted tabular-nums">
            <span>
              {entries.length} {entries.length === 1 ? 'item' : 'items'} ready
            </span>
            <span>{formatPasteByteSize(totalBytes)}</span>
          </div>
          <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={Boolean(submittingMode)}
              onClick={onDiscard}
              data-testid="paste-preview-discard-btn"
              className="sm:order-1"
            >
              Discard
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={entries.length === 0 || Boolean(submittingMode)}
              onClick={() => void handleAction('library')}
              data-testid="paste-preview-library-btn"
              className="sm:order-2"
            >
              {submittingMode === 'library' ? (
                <Spinner size="xs" />
              ) : (
                <BooksMethodIcon className="size-3.5" aria-hidden="true" />
              )}
              <span>Save to Library</span>
            </Button>
            <Button
              type="button"
              variant="default"
              size="sm"
              guidedFocus
              disabled={entries.length === 0 || Boolean(submittingMode)}
              onClick={() => void handleAction('attach')}
              data-testid="paste-preview-attach-btn"
              className="col-span-2 sm:col-span-1 sm:order-3"
            >
              {submittingMode === 'attach' ? (
                <Spinner size="xs" />
              ) : (
                <Paperclip className="size-3.5" aria-hidden="true" />
              )}
              <span>Attach to Prompt</span>
            </Button>
          </div>
        </div>
      }
    >
      {error && (
        <div
          role="alert"
          data-testid="paste-preview-error"
          className="rounded-xl border border-error-border bg-error-tint px-3.5 py-2.5 text-xs text-signal-error"
        >
          {error}
        </div>
      )}

      <div className="space-y-3.5">
        {entries.map((entry) => (
          <div
            key={entry.id}
            data-testid="paste-preview-item"
            className="rounded-xl border border-hairline bg-surface/90 overflow-hidden shadow-2xs"
          >
            {entry.isImage && entry.previewUrl ? (
              <div className="relative bg-recessed/70 border-b border-hairline flex items-center justify-center p-3 max-h-[260px] overflow-hidden">
                <img
                  src={entry.previewUrl}
                  alt={entry.filename}
                  onLoad={(e) => {
                    const img = e.currentTarget;
                    const width = img.naturalWidth;
                    const height = img.naturalHeight;
                    if (width > 0 && height > 0) {
                      setEntries((prev) =>
                        prev.map((item) =>
                          item.id === entry.id
                            ? { ...item, dimensions: { width, height } }
                            : item,
                        ),
                      );
                    }
                  }}
                  className="max-h-[236px] w-auto max-w-full rounded-lg object-contain shadow-xs"
                />
              </div>
            ) : (
              <div className="bg-recessed/60 border-b border-hairline px-4 py-6 flex items-center justify-center gap-2.5 text-ink-muted">
                <FileText className="size-5 shrink-0" aria-hidden="true" />
                <span className="text-xs font-medium truncate">{entry.filename}</span>
              </div>
            )}

            <div className="p-3 space-y-2">
              <div className="flex items-center gap-2">
                <Input
                  size="sm"
                  aria-label="Filename for pasted attachment"
                  value={entry.filename}
                  onChange={(e) => {
                    const val = e.target.value;
                    setEntries((prev) =>
                      prev.map((item) =>
                        item.id === entry.id ? { ...item, filename: val } : item,
                      ),
                    );
                  }}
                  className="flex-1 min-w-0 font-mono text-[11.5px]"
                />
                {entries.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => handleRemoveEntry(entry.id)}
                    aria-label={`Remove ${entry.filename}`}
                    className="text-ink-muted hover:text-signal-error"
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                  </Button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-ink-muted tabular-nums">
                <Badge variant="default">
                  {entry.file.type || 'application/octet-stream'}
                </Badge>
                <span>{formatPasteByteSize(entry.file.size)}</span>
                {entry.dimensions && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span data-testid="paste-preview-dimensions">
                      {entry.dimensions.width} × {entry.dimensions.height}px
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </ResponsiveDrawer>
  );
});
