import { useCallback, useEffect, useRef, useState } from 'react';
import { BookMarked, Check, FileCode2, Loader2, Trash2, Upload } from 'lucide-react';
import { councilClient } from '../../council/client';
import type { CustomCslStyleRecord } from '../../council/cslCustomRules';
import {
  formatCitationGroup,
  formatReferenceEntry,
  registerCustomCslStyle,
  registerCustomCslStyles,
  unregisterCustomCslStyle,
} from '../../council/cslFormatter';
import type { CslStyleId, EvidenceRecord } from '../../council/types';
import { ResponsiveDrawer } from '../ui/responsive-drawer';
import { DisclosurePanel } from '../ui/disclosure-panel';
import { FormField } from '../ui/form-field';
import { StatusBanner } from '../ui/status-banner';
import { EmptyState } from '../ui/empty-state';

const PREVIEW_SAMPLE_EVIDENCE: EvidenceRecord = {
  id: 'ev-1',
  provider: 'crossref',
  query: 'archival synthesis',
  title: 'Empirical Foundations of Reproducible Archival Synthesis',
  url: 'https://doi.org/10.1000/council.2025.042',
  doi: '10.1000/council.2025.042',
  authors: ['Elena Vance', 'Marcus Thorne', 'Hana Sato'],
  publicationYear: 2025,
  venue: 'Journal of Scholarly Methodology',
  rawSnippet: 'Sample reference for live CSL formatting preview.',
  extractedFacts: [],
  retrievedBy: 'library',
  retrievedAt: '2025-01-01T00:00:00.000Z',
  citationCount: 24,
};

interface CustomCslStylesDrawerProps {
  open: boolean;
  activeStyle: CslStyleId;
  onSelectStyle: (styleId: CslStyleId) => void;
  onStylesChanged?: (styles: CustomCslStyleRecord[]) => void;
  onClose: () => void;
}

export function CustomCslStylesDrawer({
  open,
  activeStyle,
  onSelectStyle,
  onStylesChanged,
  onClose,
}: CustomCslStylesDrawerProps) {
  const [styles, setStyles] = useState<CustomCslStyleRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pastedXml, setPastedXml] = useState('');
  const [pasteError, setPasteError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const onStylesChangedRef = useRef(onStylesChanged);
  onStylesChangedRef.current = onStylesChanged;

  const loadStyles = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const res = await councilClient.listCustomCslStyles(signal);
      if (signal?.aborted) return;
      registerCustomCslStyles(res.styles);
      setStyles(res.styles);
      onStylesChangedRef.current?.(res.styles);
    } catch (err) {
      if (signal?.aborted) return;
      setError(err instanceof Error ? err.message : 'Failed to load custom citation styles.');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    void loadStyles(ctrl.signal);
    return () => ctrl.abort();
  }, [open, loadStyles]);

  const stylesRef = useRef<CustomCslStyleRecord[]>(styles);
  stylesRef.current = styles;

  const submitXml = useCallback(
    async (xml: string, filename?: string) => {
      setUploading(true);
      setError(null);
      setNotice(null);
      setPasteError(null);
      try {
        const res = await councilClient.uploadCustomCslStyle({ xml, filename });
        registerCustomCslStyle(res.style);
        const next = [res.style, ...stylesRef.current.filter((s) => s.id !== res.style.id)];
        stylesRef.current = next;
        setStyles(next);
        onStylesChangedRef.current?.(next);
        setPastedXml('');
        setNotice(`Imported "${res.style.title}" — ready for inline citations and export.`);
        onSelectStyle(res.style.id as CslStyleId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to parse CSL XML.';
        setError(msg);
        setPasteError(msg);
      } finally {
        setUploading(false);
      }
    },
    [onSelectStyle],
  );

  const handleFileChange = async (file: File | null) => {
    if (!file) return;
    if (file.size > 512 * 1024) {
      setError('CSL file exceeds the 512 KB size limit.');
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to read CSL file.');
      return;
    }
    await submitXml(text, file.name);
  };

  const handleDelete = async (styleId: CslStyleId) => {
    setDeletingId(styleId);
    setError(null);
    setNotice(null);
    try {
      await councilClient.deleteCustomCslStyle(styleId);
      unregisterCustomCslStyle(styleId);
      const next = stylesRef.current.filter((s) => s.id !== styleId);
      stylesRef.current = next;
      setStyles(next);
      onStylesChangedRef.current?.(next);
      if (activeStyle === styleId) {
        onSelectStyle('apa');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove citation style.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <ResponsiveDrawer
      open={open}
      onClose={onClose}
      size="md"
      title="Citation Styles (.csl)"
      subtitle="Import any journal’s CSL 1.0.2 XML style beyond Council’s 7 built-in styles"
      icon={<BookMarked className="size-4 text-accent" aria-hidden="true" />}
      data-testid="custom-csl-drawer"
      bodyClassName="p-5 space-y-5"
    >
      {error && (
        <StatusBanner
          tone="error"
          title="Could not import CSL style"
          description={error}
          onDismiss={() => setError(null)}
          data-testid="custom-csl-error"
        />
      )}

      {notice && (
        <StatusBanner
          tone="success"
          title={notice}
          onDismiss={() => setNotice(null)}
          data-testid="custom-csl-notice"
        />
      )}

      {/* File Upload Dropzone */}
      <section className="space-y-2.5">
        <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-ink-muted">
          Upload Journal Style File
        </div>
        <div
          onDragOver={(e) => {
            e.preventDefault();
          }}
          onDrop={(e) => {
            e.preventDefault();
            const file = e.dataTransfer.files?.[0] ?? null;
            void handleFileChange(file);
          }}
          className="rounded-xl border border-dashed border-hairline-strong bg-desk/70 px-4 py-5 text-center space-y-2.5"
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".csl,.xml,application/xml,text/xml"
            data-testid="custom-csl-file-input"
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              e.target.value = '';
              void handleFileChange(file);
            }}
            className="hidden"
          />
          <FileCode2 className="w-6 h-6 mx-auto text-accent/80" aria-hidden="true" />
          <div className="space-y-0.5">
            <p className="text-[13px] font-medium text-ink">
              Drop a <code className="font-mono text-[12px]">.csl</code> file here
            </p>
            <p className="text-[11.5px] text-ink-muted">
              Parsed locally offline. DOCTYPE entities and embedded scripts are blocked automatically.
            </p>
          </div>
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            data-testid="custom-csl-upload-btn"
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-accent text-white text-[12px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity"
          >
            {uploading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>Choose .csl File</span>
          </button>
        </div>

        {/* Progressive disclosure: Paste CSL XML directly */}
        <DisclosurePanel
          title="Paste CSL 1.0.2 XML directly"
          subtitle="Useful for testing or tweaking a journal stylesheet from Zotero Style Repository"
          data-testid="custom-csl-paste-panel"
        >
          <div className="space-y-3">
            <FormField
              label="CSL XML source"
              error={pasteError}
              hint="Must contain a root <style> element with <info><title>…</title></info>."
            >
              {(binding) => (
                <textarea
                  {...binding}
                  rows={6}
                  value={pastedXml}
                  onChange={(e) => {
                    setPastedXml(e.target.value);
                    if (pasteError) setPasteError(null);
                  }}
                  onBlur={() => {
                    if (pastedXml.trim() && !pastedXml.includes('<style')) {
                      setPasteError('CSL XML must contain a <style> root element.');
                    }
                  }}
                  placeholder={`<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">\n  <info><title>Journal of Historical Studies</title></info>\n</style>`}
                  data-testid="custom-csl-xml-textarea"
                  className="w-full rounded-lg border border-hairline bg-desk p-2.5 font-mono text-[11.5px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent"
                />
              )}
            </FormField>
            <div className="flex justify-end">
              <button
                type="button"
                disabled={uploading || !pastedXml.trim()}
                onClick={() => void submitXml(pastedXml, 'pasted-style.csl')}
                data-testid="custom-csl-import-xml-btn"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-ink text-paper text-[12px] font-medium hover:opacity-90 disabled:opacity-45 transition-opacity"
              >
                {uploading && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                <span>Import &amp; Preview Style</span>
              </button>
            </div>
          </div>
        </DisclosurePanel>
      </section>

      {/* Installed Custom Styles */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-ink-muted">
            Installed Custom Styles ({styles.length})
          </span>
          {loading && <Loader2 className="w-3.5 h-3.5 animate-spin text-ink-muted" aria-hidden="true" />}
        </div>

        {styles.length === 0 && !loading ? (
          <EmptyState
            icon={<BookMarked className="size-5 text-ink-muted" />}
            title="No custom styles installed yet"
            description="Upload any .csl stylesheet to format inline citations, live bibliographies, Word, LaTeX, Typst, and whole-thesis exports."
            compact
          />
        ) : (
          <div className="space-y-2.5" data-testid="custom-csl-list">
            {styles.map((style) => {
              const styleId = style.id as CslStyleId;
              const isActive = activeStyle === styleId;
              const inlineSample = formatCitationGroup(
                [{ ev: PREVIEW_SAMPLE_EVIDENCE, refNum: 1 }],
                styleId,
              );
              const bibSample = formatReferenceEntry(PREVIEW_SAMPLE_EVIDENCE, styleId, 1);
              return (
                <div
                  key={style.id}
                  data-testid={`custom-csl-item-${style.id}`}
                  className={`rounded-xl border p-3.5 space-y-2.5 transition-colors ${
                    isActive
                      ? 'border-accent/45 bg-accent-tint/35'
                      : 'border-hairline bg-surface'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-ink truncate">
                        {style.title}
                      </div>
                      <div className="text-[11px] font-mono text-ink-muted mt-0.5">
                        {style.shortTitle} · {style.category.replace('-', ' ')}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onSelectStyle(styleId)}
                        data-testid={`custom-csl-apply-${style.id}`}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium transition-colors ${
                          isActive
                            ? 'bg-accent text-white'
                            : 'border border-hairline bg-desk text-ink hover:bg-recessed'
                        }`}
                      >
                        {isActive && <Check className="w-3 h-3" aria-hidden="true" />}
                        <span>{isActive ? 'Active' : 'Use Style'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={deletingId === style.id}
                        onClick={() => void handleDelete(styleId)}
                        aria-label={`Remove ${style.title}`}
                        data-testid={`custom-csl-delete-${style.id}`}
                        className="p-1.5 rounded-lg text-ink-muted hover:text-signal-error hover:bg-error-tint transition-colors disabled:opacity-40"
                      >
                        {deletingId === style.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Live Formatted Preview */}
                  <div className="rounded-lg border border-hairline bg-desk/75 px-3 py-2 space-y-1 text-[11.5px]">
                    <div className="flex items-baseline gap-2">
                      <span className="text-[10px] font-mono uppercase tracking-[0.06em] text-ink-faint shrink-0">
                        Inline
                      </span>
                      <span className="font-medium text-ink">{inlineSample}</span>
                    </div>
                    <div className="text-ink-secondary leading-snug">{bibSample}</div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </ResponsiveDrawer>
  );
}
