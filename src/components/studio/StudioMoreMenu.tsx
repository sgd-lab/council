import { useEffect, useRef, useState } from 'react';
import { HoverMenu } from '../ui';
import { AnimatePresence, motion } from 'motion/react';
import {
  BookOpenCheck,
  ChevronDown,
  ListTree,
  Loader2,
  Maximize2,
  MoreHorizontal,
  Search,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react';
import { BooksMethodIcon, SealCheckIcon } from '../icons';
import { COUNCIL_MOTION } from '../../design/motion';
import { COUNCIL_THEMES, type CouncilTheme } from '../../design/theme';
import type {
  ReportFontStyle,
  ReportSurfaceMode,
  ReportTextScale,
  ReportWidthMeasure,
} from './studioTypes';

interface StudioMoreMenuProps {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  surfaceMode: ReportSurfaceMode;
  evidenceCount: number;
  citedEvidenceCount: number;
  headingsCount: number;
  blockTier4Sources: boolean;
  nliAuditBusy: boolean;
  auditBusy?: boolean;
  scholarlyToggleBusy: boolean;
  onRunFullNliAudit: () => void;
  onToggleScholarlyMode: () => void;
  showOutline: boolean;
  onToggleOutline: () => void;
  onEnterReadingMode: () => void;
  onEnterFocusMode?: () => void;
  onToggleFindReplace?: () => void;
  onOpenCitationsDossier: () => void;
  showStyleSection: boolean;
  onToggleStyleSection: () => void;
  theme?: CouncilTheme;
  onChangeTheme?: (theme: CouncilTheme) => void;
  fontStyle: ReportFontStyle;
  onChangeFontStyle: (style: ReportFontStyle) => void;
  textScale: ReportTextScale;
  onChangeTextScale: (scale: ReportTextScale) => void;
  widthMeasure: ReportWidthMeasure;
  onChangeWidthMeasure: (width: ReportWidthMeasure) => void;
}

export function StudioMoreMenu({
  open,
  onToggle,
  onClose,
  surfaceMode,
  evidenceCount,
  citedEvidenceCount,
  headingsCount,
  blockTier4Sources,
  nliAuditBusy,
  auditBusy,
  scholarlyToggleBusy,
  onRunFullNliAudit,
  onToggleScholarlyMode,
  showOutline,
  onToggleOutline,
  onEnterReadingMode,
  onEnterFocusMode,
  onToggleFindReplace,
  onOpenCitationsDossier,
  showStyleSection,
  onToggleStyleSection,
  theme,
  onChangeTheme,
  fontStyle,
  onChangeFontStyle,
  textScale,
  onChangeTextScale,
  widthMeasure,
  onChangeWidthMeasure,
}: StudioMoreMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const committedThemeRef = useRef<CouncilTheme | undefined>(theme);
  const committedFontRef = useRef<ReportFontStyle>(fontStyle);
  const [previewingTheme, setPreviewingTheme] = useState(false);
  const [previewingFont, setPreviewingFont] = useState(false);

  useEffect(() => {
    if (!previewingTheme) committedThemeRef.current = theme;
  }, [theme, previewingTheme]);

  useEffect(() => {
    if (!previewingFont) committedFontRef.current = fontStyle;
  }, [fontStyle, previewingFont]);

  const revertThemePreview = () => {
    if (previewingTheme && committedThemeRef.current && onChangeTheme) {
      setPreviewingTheme(false);
      onChangeTheme(committedThemeRef.current);
    }
  };

  const revertFontPreview = () => {
    if (previewingFont) {
      setPreviewingFont(false);
      onChangeFontStyle(committedFontRef.current);
    }
  };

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

  const busyAudit = nliAuditBusy || auditBusy;

  return (
    <div ref={menuRef} className="relative">
      <HoverMenu
        menuId="studio-more"
        open={open}
        onOpenChange={(next) => {
          if (next) {
            if (!open) onToggle();
          } else {
            revertThemePreview();
            revertFontPreview();
            if (open) onClose();
          }
        }}
        side="bottom"
        align="end"
        sideOffset={6}
        collisionPadding={8}
        ariaLabel="Report studio actions"
        popupClassName="w-76 max-h-[80vh] overflow-y-auto p-2 space-y-1"
        trigger={
          <button
            type="button"
            aria-expanded={open}
            aria-haspopup="menu"
            aria-label="More studio actions and reading options"
            data-testid="report-more-btn"
            title="More actions, NLI Audit, Outline, Reading Mode & Page Style"
            className={`p-1.5 rounded-lg transition-colors relative ${
              open ? 'bg-ink text-paper' : 'text-ink-secondary hover:text-ink hover:bg-recessed'
            }`}
          >
            <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
            {busyAudit && (
              <motion.span
                animate={{ opacity: [1, 0.35, 1] }}
                transition={{ duration: 1.6, repeat: Infinity, ease: 'easeInOut' }}
                className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-signal-active"
                aria-hidden="true"
              />
            )}
          </button>
        }
      >
        <div role="menu" aria-label="Report studio actions" data-testid="report-more-popover" className="space-y-1">
            <div className="px-2 pt-0.5 pb-1 text-[10px] font-mono uppercase tracking-[0.07em] text-ink-faint">
              Verification &amp; Epistemics
            </div>

            {evidenceCount > 0 && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onClose();
                  onRunFullNliAudit();
                }}
                disabled={busyAudit}
                data-testid="run-full-nli-audit-btn"
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12.5px] font-medium text-ink hover:bg-recessed transition-colors disabled:opacity-50 text-left"
              >
                <span className="inline-flex items-center gap-2">
                  {busyAudit ? (
                    <Loader2 className="w-3.5 h-3.5 council-spinner-step text-signal-done" aria-hidden="true" />
                  ) : (
                    <SealCheckIcon className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
                  )}
                  <span>{busyAudit ? 'Running NLI Audit…' : 'Run Full NLI Audit'}</span>
                </span>
                <span className="font-mono text-[10.5px] text-ink-muted">
                  {evidenceCount} src
                </span>
              </button>
            )}

            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={blockTier4Sources}
              disabled={scholarlyToggleBusy}
              data-testid="scholarly-mode-toggle"
              onClick={onToggleScholarlyMode}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12.5px] font-medium text-ink hover:bg-recessed transition-colors disabled:opacity-50 text-left"
            >
              <span className="inline-flex items-center gap-2">
                <ShieldAlert
                  className={`w-3.5 h-3.5 ${
                    blockTier4Sources ? 'text-signal-done' : 'text-ink-muted'
                  }`}
                  aria-hidden="true"
                />
                <span>Block Tier-4 Scholarly Mode</span>
              </span>
              <span
                className={`px-1.5 py-0.5 rounded font-mono text-[10px] ${
                  blockTier4Sources
                    ? 'bg-done-tint text-signal-done border border-done-border'
                    : 'bg-desk text-ink-muted border border-hairline'
                }`}
              >
                {blockTier4Sources ? 'ON' : 'OFF'}
              </span>
            </button>

            <div className="my-1 border-t border-hairline" />

            <div className="px-2 pt-0.5 pb-1 text-[10px] font-mono uppercase tracking-[0.07em] text-ink-faint">
              View &amp; Navigation
            </div>

            {surfaceMode === 'document' && headingsCount > 0 && (
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={showOutline}
                onClick={() => {
                  onToggleOutline();
                  onClose();
                }}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
              >
                <span className="inline-flex items-center gap-2">
                  <ListTree className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                  <span>Document Outline</span>
                </span>
                <span className="font-mono text-[10.5px] text-ink-muted">
                  {showOutline ? 'Shown' : 'Hidden'}
                </span>
              </button>
            )}

            {surfaceMode === 'document' && onToggleFindReplace && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onClose();
                  onToggleFindReplace();
                }}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
              >
                <span className="inline-flex items-center gap-2">
                  <Search className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                  <span>Find &amp; Replace</span>
                </span>
                <span className="font-mono text-[10.5px] text-ink-muted">⌘F</span>
              </button>
            )}

            {surfaceMode === 'document' && onEnterFocusMode && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onClose();
                  onEnterFocusMode();
                }}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
              >
                <span className="inline-flex items-center gap-2">
                  <Maximize2 className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                  <span>Focus Writing Mode</span>
                </span>
                <span className="font-mono text-[10.5px] text-ink-muted">⌘⇧F</span>
              </button>
            )}

            {surfaceMode === 'document' && (
              <button
                type="button"
                role="menuitem"
                data-testid="enter-reading-mode-btn"
                onClick={() => {
                  onClose();
                  onEnterReadingMode();
                }}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
              >
                <span className="inline-flex items-center gap-2">
                  <BookOpenCheck className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                  <span>Reading Mode</span>
                </span>
                <span className="font-mono text-[10.5px] text-ink-muted">Alt+R</span>
              </button>
            )}

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onClose();
                onOpenCitationsDossier();
              }}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
            >
              <span className="inline-flex items-center gap-2">
                <BooksMethodIcon className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                <span>Citations Dossier</span>
              </span>
              <span className="font-mono text-[10.5px] text-ink-muted tabular-nums">
                {citedEvidenceCount}
              </span>
            </button>

            <div className="my-1 border-t border-hairline" />

            <button
              type="button"
              data-testid="report-style-btn"
              onClick={onToggleStyleSection}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
            >
              <span className="inline-flex items-center gap-2">
                <SlidersHorizontal className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                <span>Typography &amp; Page Style</span>
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-ink-muted transition-transform ${
                  showStyleSection ? 'rotate-180' : ''
                }`}
                aria-hidden="true"
              />
            </button>

            {showStyleSection && (
              <div
                data-testid="report-style-popover"
                className="mt-1 p-2.5 rounded-lg bg-desk border border-hairline space-y-3"
              >
                {onChangeTheme && (
                  <div className="space-y-1">
                    <div className="text-[10.5px] font-medium text-ink-muted">Paper Theme</div>
                    <div className="grid grid-cols-3 gap-1">
                      {COUNCIL_THEMES.map((t) => {
                        const active = theme === t.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onMouseEnter={() => {
                              if (!previewingTheme) committedThemeRef.current = theme;
                              setPreviewingTheme(true);
                              onChangeTheme(t.id);
                            }}
                            onMouseLeave={revertThemePreview}
                            onClick={() => {
                              committedThemeRef.current = t.id;
                              setPreviewingTheme(false);
                              onChangeTheme(t.id);
                            }}
                            className={`flex items-center gap-1.5 px-2 py-1 rounded-md border text-[11px] font-medium transition-all ${
                              active
                                ? 'border-accent bg-accent-tint text-ink'
                                : 'border-hairline bg-paper text-ink-secondary hover:border-hairline-strong hover:text-ink'
                            }`}
                          >
                            <span
                              className="w-3 h-3 rounded-full border border-hairline-strong shrink-0"
                              style={{ backgroundColor: t.swatchBg }}
                              aria-hidden="true"
                            />
                            <span className="truncate">{t.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="space-y-1">
                  <div className="text-[10.5px] font-medium text-ink-muted">Typography</div>
                  <div className="grid grid-cols-2 gap-1 p-0.5 bg-paper border border-hairline rounded-md">
                    <button
                      type="button"
                      onMouseEnter={() => {
                        if (!previewingFont) committedFontRef.current = fontStyle;
                        setPreviewingFont(true);
                        onChangeFontStyle('serif');
                      }}
                      onMouseLeave={revertFontPreview}
                      onClick={() => {
                        committedFontRef.current = 'serif';
                        setPreviewingFont(false);
                        onChangeFontStyle('serif');
                      }}
                      className={`py-1 text-[11.5px] font-medium rounded transition-all font-editorial ${
                        fontStyle === 'serif'
                          ? 'bg-elevated text-ink shadow-xs'
                          : 'text-ink-muted hover:text-ink'
                      }`}
                    >
                      Editorial Serif
                    </button>
                    <button
                      type="button"
                      onMouseEnter={() => {
                        if (!previewingFont) committedFontRef.current = fontStyle;
                        setPreviewingFont(true);
                        onChangeFontStyle('sans');
                      }}
                      onMouseLeave={revertFontPreview}
                      onClick={() => {
                        committedFontRef.current = 'sans';
                        setPreviewingFont(false);
                        onChangeFontStyle('sans');
                      }}
                      className={`py-1 text-[11.5px] font-medium rounded transition-all ${
                        fontStyle === 'sans'
                          ? 'bg-elevated text-ink shadow-xs'
                          : 'text-ink-muted hover:text-ink'
                      }`}
                    >
                      Swiss Sans
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <div className="text-[10.5px] font-medium text-ink-muted">Text Size</div>
                    <div className="grid grid-cols-3 gap-0.5 p-0.5 bg-paper border border-hairline rounded-md">
                      {(['compact', 'standard', 'large'] as const).map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          onClick={() => onChangeTextScale(sz)}
                          className={`py-1 text-[10.5px] font-medium rounded transition-all ${
                            textScale === sz
                              ? 'bg-elevated text-ink shadow-xs'
                              : 'text-ink-muted hover:text-ink'
                          }`}
                        >
                          {sz === 'compact' ? 'S' : sz === 'standard' ? 'M' : 'L'}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="text-[10.5px] font-medium text-ink-muted">Width</div>
                    <div className="grid grid-cols-3 gap-0.5 p-0.5 bg-paper border border-hairline rounded-md">
                      {(['focused', 'wide', 'full'] as const).map((w) => (
                        <button
                          key={w}
                          type="button"
                          onClick={() => onChangeWidthMeasure(w)}
                          className={`py-1 text-[10.5px] font-medium rounded capitalize transition-all ${
                            widthMeasure === w
                              ? 'bg-elevated text-ink shadow-xs'
                              : 'text-ink-muted hover:text-ink'
                          }`}
                        >
                          {w === 'focused' ? 'Std' : w === 'wide' ? 'Wide' : 'Full'}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}
        </div>
      </HoverMenu>
    </div>
  );
}
