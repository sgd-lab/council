import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, ChevronDown, Copy, Download, GlobeLock, Printer, ScrollText } from 'lucide-react';
import type { CslStyleId } from '../../council/types';
import { COUNCIL_MOTION } from '../../design/motion';
import { CSL_STYLE_OPTIONS, type ExportFormatKind } from './studioTypes';

interface StudioExportMenuProps {
  sessionId: string;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  isDirty: boolean;
  copied: boolean;
  onCopyMarkdown: () => void;
  cslStyle: CslStyleId;
  onChangeCslStyle: (style: CslStyleId) => void;
  includeReferences: boolean;
  onToggleIncludeReferences: () => void;
  referencesCount: number;
  includeCommentsInShare?: boolean;
  onToggleIncludeCommentsInShare?: () => void;
  openCommentsCount?: number;
  exportingFormat: string | null;
  onExportFormat: (kind: ExportFormatKind, filename: string) => void;
  onPrintPdf?: () => void;
  onPrintWithProvenance?: () => void;
  onOpenProtocol?: () => void;
}

export function StudioExportMenu({
  sessionId,
  open,
  onToggle,
  onClose,
  isDirty,
  copied,
  onCopyMarkdown,
  cslStyle,
  onChangeCslStyle,
  includeReferences,
  onToggleIncludeReferences,
  referencesCount,
  includeCommentsInShare = false,
  onToggleIncludeCommentsInShare,
  openCommentsCount = 0,
  exportingFormat,
  onExportFormat,
  onPrintPdf,
  onPrintWithProvenance,
  onOpenProtocol,
}: StudioExportMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open, onClose]);

  const publicationItems = [
    {
      kind: 'docx' as const,
      label: 'Microsoft Word',
      ext: '.docx',
      desc: includeReferences
        ? `Native headings, tables & ${cslStyle.toUpperCase()} refs`
        : 'Native headings, tables & visuals (no refs)',
      filename: `${sessionId}-${cslStyle}.docx`,
    },
    {
      kind: 'typst' as const,
      label: 'Typst Publication',
      ext: '.typ',
      desc: includeReferences
        ? 'Academic Typst source + SVG figures & refs'
        : 'Academic Typst source + SVG figures (no refs)',
      filename: `${sessionId}-${cslStyle}.typ`,
    },
    {
      kind: 'tex' as const,
      label: 'LaTeX Manuscript',
      ext: '.tex',
      desc: includeReferences
        ? 'Publication TeX + figures & BibTeX link'
        : 'Publication TeX + figures (no bibliography)',
      filename: `${sessionId}-${cslStyle}.tex`,
    },
    {
      kind: 'overleaf-zip' as const,
      label: 'Overleaf LaTeX (.zip)',
      ext: '.zip',
      desc: 'Ready-to-upload main.tex, references.bib & protocol',
      filename: `${sessionId}-overleaf.zip`,
    },
    {
      kind: 'md' as const,
      label: 'Formatted Markdown',
      ext: '.md',
      desc: includeReferences
        ? 'CSL-formatted inline citations + refs'
        : 'Clean report markdown without reference dump',
      filename: `${sessionId}-${cslStyle}.md`,
    },
  ] as const;

  const dossierItems = [
    {
      kind: 'share-html' as const,
      label: 'Share Read-Only HTML',
      ext: '.html',
      desc: 'Self-contained report + provenance, evidence & protocol',
      filename: `${sessionId}-share.html`,
    },
    {
      kind: 'proof-html' as const,
      label: 'Audit Proof Bundle (HTML)',
      ext: '.html',
      desc: 'Offline verifiable claim-to-quote dossier',
      filename: `${sessionId}-proof-bundle.html`,
    },
    {
      kind: 'proof-json' as const,
      label: 'Audit Manifest (JSON)',
      ext: '.json',
      desc: 'Cryptographic SHA-256 claim audit ledger',
      filename: `${sessionId}-audit.json`,
    },
    {
      kind: 'bib' as const,
      label: 'BibTeX Bibliography',
      ext: '.bib',
      desc: 'Typed @article/@inproceedings/@techreport',
      filename: `${sessionId}-references.bib`,
    },
    {
      kind: 'ris' as const,
      label: 'RIS Reference File',
      ext: '.ris',
      desc: 'Zotero / EndNote / Mendeley standard',
      filename: `${sessionId}-references.ris`,
    },
    {
      kind: 'csl-json' as const,
      label: 'CSL-JSON Bibliography',
      ext: '.csl.json',
      desc: 'CSL-JSON v1.0 structured citations',
      filename: `${sessionId}-references.csl.json`,
    },
    {
      kind: 'councilpack' as const,
      label: 'Council Pack Archive',
      ext: '.councilpack.json',
      desc: 'Full portable session, forensics & evidence bundle',
      filename: `${sessionId}.councilpack.json`,
    },
    {
      kind: 'project-bundle' as const,
      label: 'Export Project Bundle (.zip)',
      ext: '.zip',
      desc: 'Lossless re-importable project, chats, reviews & revisions',
      filename: `${sessionId}.council-project.zip`,
    },
    {
      kind: 'csv' as const,
      label: 'Evidence Matrix',
      ext: '.csv',
      desc: 'Structured extraction table',
      filename: `${sessionId}-matrix.csv`,
    },
  ] as const;

  return (
    <div ref={menuRef} className="relative">
      <motion.button
        type="button"
        whileTap={COUNCIL_MOTION.tactileTap}
        onClick={onToggle}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Export report and scholarly formats"
        data-testid="report-export-btn"
        className={`surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-medium rounded-lg whitespace-nowrap shrink-0 ${
          open ? 'bg-ink text-paper border-ink' : ''
        }`}
      >
        <Download className="w-3.5 h-3.5" aria-hidden="true" />
        <span className={isDirty ? 'hidden @[780px]:inline' : 'hidden @[640px]:inline'}>Export</span>
        <ChevronDown className="w-3 h-3 opacity-70" aria-hidden="true" />
      </motion.button>

      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            aria-label="Scholarly export formats"
            initial={COUNCIL_MOTION.popoverSpring.initial}
            animate={COUNCIL_MOTION.popoverSpring.animate}
            exit={COUNCIL_MOTION.popoverSpring.exit}
            transition={COUNCIL_MOTION.popoverSpring.transition}
            className="print-hide absolute right-0 top-10 z-40 w-80 max-h-[78vh] overflow-y-auto popover-surface rounded-xl p-2 space-y-1.5"
          >
            {isDirty && (
              <div className="px-2.5 py-1.5 rounded-lg bg-desk border border-hairline text-[11px] text-ink-secondary">
                Unsaved draft edits will be auto-saved before exporting.
              </div>
            )}

            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onClose();
                  if (onPrintPdf) onPrintPdf();
                  else window.print();
                }}
                data-testid="report-print-btn"
                className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-desk hover:bg-recessed border border-hairline text-[11.5px] font-medium text-ink transition-colors"
              >
                <Printer className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                <span>Print / PDF</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={onCopyMarkdown}
                className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-desk hover:bg-recessed border border-hairline text-[11.5px] font-medium text-ink transition-colors"
              >
                {copied ? (
                  <Check className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                )}
                <span>{copied ? 'Copied' : 'Copy MD'}</span>
              </button>
            </div>

            {onPrintWithProvenance && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onClose();
                  onPrintWithProvenance();
                }}
                data-testid="report-print-provenance-btn"
                className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-accent-tint hover:bg-recessed border border-hairline text-[11.5px] font-medium text-ink transition-colors"
              >
                <span className="inline-flex items-center gap-1.5">
                  <GlobeLock className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                  <span>Print / PDF with Provenance</span>
                </span>
                <span className="font-mono text-[10px] text-accent">PDF</span>
              </button>
            )}

            {onToggleIncludeCommentsInShare && (
              <button
                type="button"
                role="switch"
                aria-checked={includeCommentsInShare}
                data-testid="export-include-comments-toggle"
                onClick={onToggleIncludeCommentsInShare}
                className="w-full px-2.5 py-1.5 rounded-lg bg-desk hover:bg-recessed border border-hairline flex items-center justify-between gap-2 text-left transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-ink leading-snug">
                    Include Comments in Share HTML
                  </div>
                  <div className="text-[10px] text-ink-muted leading-snug font-mono tabular-nums">
                    {openCommentsCount} open thread{openCommentsCount === 1 ? '' : 's'}
                  </div>
                </div>
                <span
                  aria-hidden="true"
                  className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors ${
                    includeCommentsInShare
                      ? 'bg-accent border-accent'
                      : 'bg-paper border-hairline-strong'
                  }`}
                >
                  <span
                    className={`inline-block h-3 w-3 rounded-full transition-transform ${
                      includeCommentsInShare
                        ? 'translate-x-3 bg-paper'
                        : 'translate-x-0.5 bg-ink-muted'
                    }`}
                  />
                </span>
              </button>
            )}

            <button
              type="button"
              role="switch"
              aria-checked={includeReferences}
              data-testid="export-include-references-toggle"
              onClick={onToggleIncludeReferences}
              className="w-full px-2.5 py-2 rounded-lg bg-desk hover:bg-recessed border border-hairline flex items-center justify-between gap-2.5 text-left transition-colors"
            >
              <div className="min-w-0">
                <div className="text-[11.5px] font-medium text-ink leading-snug">
                  Include References{referencesCount > 0 ? ` (${referencesCount})` : ''}
                </div>
                <div className="text-[10.5px] text-ink-muted leading-snug">
                  {includeReferences
                    ? 'Appending full bibliography on export'
                    : 'Off by default — clean report, tables & visuals'}
                </div>
              </div>
              <span
                aria-hidden="true"
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                  includeReferences
                    ? 'bg-accent border-accent'
                    : 'bg-paper border-hairline-strong'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                    includeReferences
                      ? 'translate-x-4 bg-paper'
                      : 'translate-x-0.5 bg-ink-muted'
                  }`}
                />
              </span>
            </button>

            <div className="px-2 py-1.5 rounded-lg bg-desk border border-hairline space-y-1.5">
              <div className="flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                <span>CSL Citation Style</span>
                <span className="text-accent font-semibold">
                  {CSL_STYLE_OPTIONS.find((s) => s.id === cslStyle)?.label}
                </span>
              </div>
              <div className="flex flex-wrap gap-1" data-testid="csl-style-selector">
                {CSL_STYLE_OPTIONS.map((opt) => {
                  const active = cslStyle === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`csl-style-${opt.id}`}
                      onClick={() => onChangeCslStyle(opt.id)}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-medium border transition-colors ${
                        active
                          ? 'bg-ink text-paper border-ink'
                          : 'bg-paper text-ink-secondary border-hairline hover:border-hairline-strong hover:text-ink'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="px-2 pt-1 text-[10px] font-mono uppercase tracking-[0.06em] text-ink-faint">
              Publication Manuscripts
            </div>
            {publicationItems.map((item) => (
              <button
                key={item.kind}
                type="button"
                role="menuitem"
                disabled={Boolean(exportingFormat)}
                onClick={() => onExportFormat(item.kind, item.filename)}
                data-testid={`export-format-${item.kind}`}
                className="w-full text-left flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-recessed transition-colors disabled:opacity-50"
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-ink leading-snug">
                    {item.label}
                  </div>
                  <div className="text-[11px] text-ink-muted leading-snug">{item.desc}</div>
                </div>
                <span className="font-mono text-[11px] text-ink-secondary shrink-0 pt-0.5">
                  {item.ext}
                </span>
              </button>
            ))}

            <div className="px-2 pt-1.5 border-t border-hairline text-[10px] font-mono uppercase tracking-[0.06em] text-ink-faint">
              References &amp; Verifiable Dossier
            </div>
            {onOpenProtocol && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onClose();
                  onOpenProtocol();
                }}
                data-testid="export-open-protocol-btn"
                className="w-full text-left flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-recessed transition-colors"
              >
                <div className="min-w-0 flex items-start gap-2">
                  <ScrollText className="w-3.5 h-3.5 text-accent shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-ink leading-snug">
                      Research Protocol
                    </div>
                    <div className="text-[11px] text-ink-muted leading-snug">
                      View SHA-256 protocol, edit criteria &amp; diff re-runs
                    </div>
                  </div>
                </div>
              </button>
            )}
            {dossierItems.map((item) => (
              <button
                key={item.kind}
                type="button"
                role="menuitem"
                disabled={Boolean(exportingFormat)}
                onClick={() => onExportFormat(item.kind, item.filename)}
                data-testid={`export-format-${item.kind}`}
                className="w-full text-left flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-recessed transition-colors disabled:opacity-50"
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-ink leading-snug">
                    {item.label}
                  </div>
                  <div className="text-[11px] text-ink-muted leading-snug">{item.desc}</div>
                </div>
                <span className="font-mono text-[11px] text-ink-secondary shrink-0 pt-0.5">
                  {item.ext}
                </span>
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
