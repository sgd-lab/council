import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Popover as PopoverPrimitive } from '@base-ui/react/popover';
import { AnimatePresence, motion } from 'motion/react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileCode2,
  FileText,
  GlobeLock,
  Printer,
  ScrollText,
} from 'lucide-react';
import { BooksMethodIcon } from '../icons';
import type { CslStyleId } from '../../council/types';
import { getCslStyleMeta } from '../../council/cslFormatter';
import {
  buildExportCatalog,
  loadPreferredExportChoice,
  savePreferredExportChoice,
  type AdvancedExportTab,
  type ExportOptionItem,
  type PreferredExportChoice,
} from '../../council/exportCatalog';
import { COUNCIL_MOTION } from '../../design/motion';
import { useHoverIntent } from '../../lib/useHoverIntent';
import { SegmentedControl, Spinner, SplitButton } from '../ui';
import { CitationStyleSelect } from './CitationStyleSelect';
import type { ExportFormatKind } from './studioTypes';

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
  onOpenWholeThesisExport?: () => void;
  onOpenCustomCslStyles?: () => void;
  cslStylesVersion?: number;
  onOpen?: () => void;
  siblingOpen?: boolean;
}

const ADVANCED_TABS: ReadonlyArray<{ value: AdvancedExportTab; label: string }> = [
  { value: 'academic', label: 'Academic' },
  { value: 'citations', label: 'Citations' },
  { value: 'share', label: 'Share & Data' },
];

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
  onOpenWholeThesisExport,
  onOpenCustomCslStyles,
  cslStylesVersion = 0,
  onOpen,
  siblingOpen = false,
}: StudioExportMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [showMoreFormats, setShowMoreFormats] = useState(false);
  const [cslSelectOpen, setCslSelectOpen] = useState(false);
  const [advancedTab, setAdvancedTab] = useState<AdvancedExportTab>('academic');
  const [primaryFormat, setPrimaryFormat] = useState<PreferredExportChoice>(() =>
    loadPreferredExportChoice(),
  );

  const handleHoverOpenChange = useCallback(
    (next: boolean) => {
      if (next) {
        if (!open) {
          if (onOpen) onOpen();
          else onToggle();
        }
      } else if (open && !cslSelectOpen) {
        onClose();
      }
    },
    [open, onOpen, onToggle, onClose, cslSelectOpen],
  );

  const { triggerHoverProps, popupHoverProps } = useHoverIntent({
    open,
    onOpenChange: handleHoverOpenChange,
    siblingOpen,
    disabled: cslSelectOpen,
  });

  const activeStyleMeta = useMemo(() => {
    void cslStylesVersion;
    return (
      getCslStyleMeta(cslStyle) ?? {
        id: cslStyle,
        label: cslStyle.replace(/^custom:/, '').toUpperCase(),
        shortLabel: cslStyle.replace(/^custom:/, '').toUpperCase(),
      }
    );
  }, [cslStyle, cslStylesVersion]);

  const catalog = useMemo(
    () =>
      buildExportCatalog({
        sessionId,
        cslStyle,
        cslLabel: activeStyleMeta.label,
        includeReferences,
      }),
    [sessionId, cslStyle, activeStyleMeta.label, includeReferences],
  );

  useEffect(() => {
    if (!open) {
      setShowMoreFormats(false);
      setCslSelectOpen(false);
      return;
    }
    const handleOutside = (e: MouseEvent) => {
      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.closest?.('[data-slot="popover-popup"]')) {
        return;
      }
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !cslSelectOpen) {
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
  }, [open, onClose, cslSelectOpen]);

  const rememberFormat = (choice: PreferredExportChoice) => {
    setPrimaryFormat(choice);
    savePreferredExportChoice(choice);
  };

  const triggerPdfPrint = () => {
    rememberFormat({ kind: 'pdf', shortLabel: 'PDF' });
    onClose();
    if (onPrintPdf) onPrintPdf();
    else window.print();
  };

  const handleSelectExportItem = (item: ExportOptionItem) => {
    rememberFormat({ kind: item.kind, shortLabel: item.shortLabel });
    onExportFormat(item.kind, item.filename);
  };

  const handlePrimaryExportClick = () => {
    if (primaryFormat.kind === 'pdf') {
      triggerPdfPrint();
      return;
    }
    const match = catalog.all.find((item) => item.kind === primaryFormat.kind);
    if (match) {
      onExportFormat(match.kind, match.filename);
    } else {
      triggerPdfPrint();
    }
  };

  const docxItem = catalog.primary[0]!;
  const mdItem = catalog.primary[1]!;
  const activeAdvancedItems =
    advancedTab === 'academic'
      ? catalog.academic
      : advancedTab === 'citations'
        ? catalog.citations
        : catalog.share;

  return (
    <div ref={menuRef} className="relative" {...triggerHoverProps}>
      <SplitButton
        label={primaryFormat.shortLabel}
        labelClassName={isDirty ? 'hidden @[840px]:inline' : 'hidden @[680px]:inline'}
        icon={<Download className="w-3.5 h-3.5" aria-hidden="true" />}
        variant="outline"
        size="xs"
        loading={Boolean(exportingFormat)}
        menuOpen={open}
        onPrimaryClick={handlePrimaryExportClick}
        onMenuToggle={onToggle}
        primaryAriaLabel={`Quick download as ${primaryFormat.shortLabel}`}
        primaryTitle={`Quick download as ${primaryFormat.shortLabel} (open menu for all formats)`}
        menuAriaLabel="Download and export options"
        menuTitle="Download report, change citation style, or open more formats"
        primaryTestId="report-export-primary-btn"
        menuTestId="report-export-btn"
      />

      <PopoverPrimitive.Root
        open={open}
        onOpenChange={(next) => {
          if (!next && !cslSelectOpen) onClose();
        }}
      >
        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Positioner
            anchor={menuRef}
            side="bottom"
            align="end"
            sideOffset={6}
            collisionPadding={8}
            className="print-hide z-[90]"
          >
            <PopoverPrimitive.Popup
              role="dialog"
              aria-label="Download and export report"
              data-testid="report-export-popover"
              data-slot="popover-popup"
              {...popupHoverProps}
              className="w-[316px] max-w-[calc(100vw-1rem)] max-h-[min(calc(100vh-5rem),var(--available-height))] overflow-y-auto overscroll-contain popover-surface border border-hairline-strong rounded-xl outline-none origin-[var(--transform-origin)] transition-[opacity,transform] duration-140 ease-out data-[starting-style]:opacity-0 data-[starting-style]:scale-[0.97] data-[side=bottom]:data-[starting-style]:-translate-y-1 data-[side=top]:data-[starting-style]:translate-y-1 data-[ending-style]:opacity-0 data-[ending-style]:scale-[0.97]"
            >
            {/* Header */}
            <div className="px-3.5 pt-3 pb-2 flex items-baseline justify-between gap-2">
              <span className="text-[12.5px] font-semibold text-ink tracking-tight">
                Download
              </span>
              <span className="text-[11px] text-ink-muted truncate">
                {activeStyleMeta.label}
                <span aria-hidden="true"> · </span>
                {includeReferences ? 'With refs' : 'No refs'}
              </span>
            </div>

            {isDirty && (
              <div className="px-3.5 pb-1.5 text-[11px] text-ink-muted">
                Unsaved edits will be saved before downloading.
              </div>
            )}

            {/* Tier 1: Primary Downloads (always immediately visible, zero scrolling) */}
            <div className="px-1.5 pb-2 space-y-0.5">
              {/* Save as PDF */}
              <button
                type="button"
                onClick={triggerPdfPrint}
                disabled={Boolean(exportingFormat)}
                data-testid="report-print-btn"
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left hover:bg-recessed transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
              >
                <span className="w-7 h-7 rounded-md bg-desk border border-hairline flex items-center justify-center shrink-0 text-ink">
                  <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] font-medium text-ink leading-tight">
                    PDF Document
                  </div>
                  <div className="text-[11px] text-ink-muted leading-snug truncate">
                    Clean print layout ready to save as PDF
                  </div>
                </div>
                <span className="font-mono text-[10.5px] text-ink-muted shrink-0">.pdf</span>
              </button>

              {/* Microsoft Word (.docx) */}
              <button
                type="button"
                onClick={() => handleSelectExportItem(docxItem)}
                disabled={Boolean(exportingFormat)}
                data-testid="export-format-docx"
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left hover:bg-recessed transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
              >
                <span className="w-7 h-7 rounded-md bg-desk border border-hairline flex items-center justify-center shrink-0 text-ink">
                  {exportingFormat === 'docx' ? (
                    <Spinner size="xs" />
                  ) : (
                    <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] font-medium text-ink leading-tight">
                    {docxItem.label}
                  </div>
                  <div className="text-[11px] text-ink-muted leading-snug truncate">
                    {docxItem.description}
                  </div>
                </div>
                <span className="font-mono text-[10.5px] text-ink-muted shrink-0">
                  {docxItem.ext}
                </span>
              </button>

              {/* Markdown (.md) + inline quick Copy action */}
              <div className="flex items-center gap-1 rounded-lg hover:bg-recessed transition-colors pr-1.5">
                <button
                  type="button"
                  onClick={() => handleSelectExportItem(mdItem)}
                  disabled={Boolean(exportingFormat)}
                  data-testid="export-format-md"
                  className="flex-1 min-w-0 flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                >
                  <span className="w-7 h-7 rounded-md bg-desk border border-hairline flex items-center justify-center shrink-0 text-ink">
                    {exportingFormat === 'md' ? (
                      <Spinner size="xs" />
                    ) : (
                      <FileCode2 className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] font-medium text-ink leading-tight">
                      {mdItem.label}
                    </div>
                    <div className="text-[11px] text-ink-muted leading-snug truncate">
                      {mdItem.description}
                    </div>
                  </div>
                  <span className="font-mono text-[10.5px] text-ink-muted shrink-0">
                    {mdItem.ext}
                  </span>
                </button>
                <span className="w-px h-4 bg-hairline shrink-0" aria-hidden="true" />
                <button
                  type="button"
                  onClick={onCopyMarkdown}
                  aria-label={copied ? 'Markdown copied to clipboard' : 'Copy Markdown to clipboard'}
                  title={copied ? 'Copied Markdown' : 'Copy Markdown'}
                  data-testid="report-copy-md-btn"
                  className="h-7 w-7 rounded-md text-ink-secondary hover:text-ink hover:bg-surface border border-transparent hover:border-hairline inline-flex items-center justify-center shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {copied ? (
                    <Check className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span className="sr-only">{copied ? 'Copied' : 'Copy Markdown'}</span>
                </button>
              </div>

              {/* Whole Thesis (multi-chapter monograph) */}
              {onOpenWholeThesisExport && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenWholeThesisExport();
                  }}
                  data-testid="export-whole-thesis-btn"
                  className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left hover:bg-recessed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                >
                  <span className="w-7 h-7 rounded-md bg-accent-tint/70 border border-accent/20 flex items-center justify-center shrink-0 text-accent">
                    <BooksMethodIcon className="w-3.5 h-3.5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] font-medium text-ink leading-tight">
                      Whole Thesis…
                    </div>
                    <div className="text-[11px] text-ink-muted leading-snug truncate">
                      All chapters, title page &amp; bibliography
                    </div>
                  </div>
                  <ChevronRight className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                </button>
              )}
            </div>

            {/* Tier 2: Clean Compact Options (References + Citation Style) */}
            <div className="border-t border-hairline px-3.5 py-2.5 space-y-2.5">
              {/* Include References switch */}
              <button
                type="button"
                role="switch"
                aria-checked={includeReferences}
                data-testid="export-include-references-toggle"
                onClick={onToggleIncludeReferences}
                className="w-full flex items-center justify-between gap-2 text-left group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-md"
              >
                <span className="text-[12px] text-ink group-hover:text-foreground">
                  Include references
                  {referencesCount > 0 && (
                    <span className="text-ink-muted font-mono text-[11px] tabular-nums ml-1.5">
                      ({referencesCount})
                    </span>
                  )}
                </span>
                <span
                  aria-hidden="true"
                  className={`relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full border transition-colors ${
                    includeReferences
                      ? 'bg-accent border-accent'
                      : 'bg-desk border-hairline-strong'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                      includeReferences
                        ? 'translate-x-3.5 bg-paper'
                        : 'translate-x-0.5 bg-ink-muted'
                    }`}
                  />
                </span>
              </button>

              {/* Single-row Citation Style selector */}
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="export-csl-style-select"
                  className="text-[12px] text-ink shrink-0"
                >
                  Citation style
                </label>
                <CitationStyleSelect
                  id="export-csl-style-select"
                  testId="csl-style-selector"
                  ariaLabel="Citation style"
                  value={cslStyle}
                  onChange={onChangeCslStyle}
                  cslStylesVersion={cslStylesVersion}
                  compactTriggerLabel
                  align="right"
                  size="xs"
                  minMenuWidth="w-[296px]"
                  className="min-w-[118px] max-w-[162px] bg-desk"
                  onOpenChange={setCslSelectOpen}
                  onOpenCustomCslStyles={
                    onOpenCustomCslStyles
                      ? () => {
                          onClose();
                          onOpenCustomCslStyles();
                        }
                      : undefined
                  }
                />
              </div>
            </div>

            {/* Tier 3: Progressive Disclosure for Advanced Academic / Citations / Share Formats */}
            <div className="border-t border-hairline">
              <button
                type="button"
                aria-expanded={showMoreFormats}
                data-testid="export-more-formats-btn"
                onClick={() => setShowMoreFormats((prev) => !prev)}
                className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-recessed/70 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
              >
                <div className="min-w-0">
                  <span className="text-[12px] font-medium text-ink">More formats</span>
                  {!showMoreFormats && (
                    <span className="ml-2 text-[11px] text-ink-muted">
                      LaTeX · BibTeX · Share
                    </span>
                  )}
                </div>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-ink-muted shrink-0 transition-transform duration-150 ${
                    showMoreFormats ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>

              <AnimatePresence initial={false}>
                {showMoreFormats && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                    className="overflow-hidden"
                  >
                    <div className="px-2.5 pb-2.5 space-y-2">
                      <SegmentedControl<AdvancedExportTab>
                        value={advancedTab}
                        onChange={setAdvancedTab}
                        ariaLabel="More export format categories"
                        layoutId="export-more-formats-tab"
                        size="xs"
                        fullWidth
                        options={ADVANCED_TABS.map((t) => ({
                          value: t.value,
                          label: t.label,
                          testId: `export-tab-${t.value}`,
                        }))}
                      />

                      <div className="max-h-[240px] overflow-y-auto space-y-0.5 pr-0.5">
                        {advancedTab === 'share' && onPrintWithProvenance && (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onPrintWithProvenance();
                            }}
                            data-testid="report-print-provenance-btn"
                            className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-recessed transition-colors"
                          >
                            <div className="min-w-0 flex items-center gap-2">
                              <GlobeLock
                                className="w-3.5 h-3.5 text-accent shrink-0"
                                aria-hidden="true"
                              />
                              <div className="min-w-0">
                                <div className="text-[12px] font-medium text-ink leading-tight">
                                  PDF with Provenance
                                </div>
                                <div className="text-[10.5px] text-ink-muted leading-snug truncate">
                                  Print layout with full audit trail
                                </div>
                              </div>
                            </div>
                            <span className="font-mono text-[10.5px] text-ink-muted shrink-0">
                              .pdf
                            </span>
                          </button>
                        )}

                        {activeAdvancedItems.map((item) => {
                          const isBusy = exportingFormat === item.kind;
                          return (
                            <button
                              key={item.kind}
                              type="button"
                              disabled={Boolean(exportingFormat)}
                              onClick={() => handleSelectExportItem(item)}
                              data-testid={`export-format-${item.kind}`}
                              className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-recessed transition-colors disabled:opacity-50"
                            >
                              <div className="min-w-0">
                                <div className="text-[12px] font-medium text-ink leading-tight">
                                  {item.label}
                                </div>
                                <div className="text-[10.5px] text-ink-muted leading-snug truncate">
                                  {item.description}
                                </div>
                              </div>
                              <span className="font-mono text-[10.5px] text-ink-muted shrink-0 inline-flex items-center gap-1">
                                {isBusy && <Spinner size="xs" />}
                                {item.ext}
                              </span>
                            </button>
                          );
                        })}

                        {advancedTab === 'share' && onToggleIncludeCommentsInShare && (
                          <button
                            type="button"
                            role="switch"
                            aria-checked={includeCommentsInShare}
                            data-testid="export-include-comments-toggle"
                            onClick={onToggleIncludeCommentsInShare}
                            className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-recessed/70 transition-colors mt-1 border-t border-hairline/70 pt-2"
                          >
                            <span className="text-[11.5px] text-ink-secondary">
                              Include comments in web page
                              {openCommentsCount > 0 && (
                                <span className="ml-1 font-mono text-[10.5px] tabular-nums text-ink-muted">
                                  ({openCommentsCount})
                                </span>
                              )}
                            </span>
                            <span
                              aria-hidden="true"
                              className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors ${
                                includeCommentsInShare
                                  ? 'bg-accent border-accent'
                                  : 'bg-desk border-hairline-strong'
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

                        {advancedTab === 'share' && onOpenProtocol && (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onOpenProtocol();
                            }}
                            data-testid="export-open-protocol-btn"
                            className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-recessed transition-colors"
                          >
                            <div className="min-w-0 flex items-center gap-2">
                              <ScrollText
                                className="w-3.5 h-3.5 text-ink-muted shrink-0"
                                aria-hidden="true"
                              />
                              <div className="min-w-0">
                                <div className="text-[12px] font-medium text-ink leading-tight">
                                  Research Protocol
                                </div>
                                <div className="text-[10.5px] text-ink-muted leading-snug truncate">
                                  View criteria &amp; SHA-256 verification
                                </div>
                              </div>
                            </div>
                            <ChevronRight
                              className="w-3.5 h-3.5 text-ink-muted shrink-0"
                              aria-hidden="true"
                            />
                          </button>
                        )}
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
            </PopoverPrimitive.Popup>
          </PopoverPrimitive.Positioner>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
    </div>
  );
}
