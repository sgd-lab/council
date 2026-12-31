import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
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
  surfaceMode?: ReportSurfaceMode;
  evidenceCount?: number;
  citedEvidenceCount?: number;
  headingsCount?: number;
  blockTier4Sources?: boolean;
  nliAuditBusy?: boolean;
  auditBusy?: boolean;
  scholarlyToggleBusy?: boolean;
  onRunFullNliAudit?: () => void;
  onToggleScholarlyMode?: () => void;
  showOutline?: boolean;
  onToggleOutline?: () => void;
  onEnterReadingMode?: () => void;
  onEnterFocusMode?: () => void;
  onToggleFindReplace?: () => void;
  onOpenCitationsDossier?: () => void;
  showStyleSection?: boolean;
  onToggleStyleSection?: () => void;
  theme?: CouncilTheme;
  onChangeTheme?: (theme: CouncilTheme) => void;
  fontStyle: ReportFontStyle;
  onChangeFontStyle: (style: ReportFontStyle) => void;
  textScale: ReportTextScale;
  onChangeTextScale: (scale: ReportTextScale) => void;
  widthMeasure: ReportWidthMeasure;
  onChangeWidthMeasure: (width: ReportWidthMeasure) => void;
  pinnedFormatBar?: boolean;
  onTogglePinnedFormatBar?: () => void;
}

/**
 * Dedicated `Aa` Page Style popover for typography, text scale, reading measure,
 * paper tone, and floating-vs-pinned editor formatting bar preference.
 */
export function StudioMoreMenu({
  open,
  onToggle,
  onClose,
  theme,
  onChangeTheme,
  fontStyle,
  onChangeFontStyle,
  textScale,
  onChangeTextScale,
  widthMeasure,
  onChangeWidthMeasure,
  pinnedFormatBar = false,
  onTogglePinnedFormatBar,
}: StudioMoreMenuProps) {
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

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Page typography and reading style"
        data-testid="report-style-btn"
        title="Page typography, width, paper tone & formatting bar"
        className={`h-7 px-2 rounded-md text-xs font-editorial font-medium transition-colors inline-flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
          open
            ? 'bg-secondary text-foreground'
            : 'text-muted-foreground hover:text-foreground hover:bg-hover'
        }`}
      >
        Aa
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            role="dialog"
            aria-label="Page style and typography"
            initial={COUNCIL_MOTION.popoverSpring.initial}
            animate={COUNCIL_MOTION.popoverSpring.animate}
            exit={COUNCIL_MOTION.popoverSpring.exit}
            transition={COUNCIL_MOTION.popoverSpring.transition}
            data-testid="report-style-popover"
            className="absolute right-0 top-9 z-50 w-72 popover-surface rounded-xl p-3 space-y-3"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-foreground">Page Style</span>
              <span className="font-mono text-[10px] text-muted-foreground">Editorial</span>
            </div>

            {onChangeTheme && (
              <div className="space-y-1.5">
                <div className="text-[11px] text-muted-foreground">Paper Tone</div>
                <div className="grid grid-cols-3 gap-1">
                  {COUNCIL_THEMES.map((t) => {
                    const active = theme === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => onChangeTheme(t.id)}
                        className={`flex items-center gap-1.5 px-2 py-1.5 rounded-md border text-[11px] font-medium transition-colors ${
                          active
                            ? 'border-accent bg-accent-tint/70 text-foreground'
                            : 'border-hairline bg-desk/50 text-ink-secondary hover:border-hairline-strong hover:text-foreground'
                        }`}
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full border border-hairline-strong shrink-0"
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

            <div className="space-y-1.5">
              <div className="text-[11px] text-muted-foreground">Typography</div>
              <div className="grid grid-cols-2 gap-1 p-0.5 bg-desk border border-hairline rounded-md">
                <button
                  type="button"
                  onClick={() => onChangeFontStyle('serif')}
                  className={`py-1 text-[11.5px] font-medium rounded transition-colors font-editorial ${
                    fontStyle === 'serif'
                      ? 'bg-surface text-foreground shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Editorial Serif
                </button>
                <button
                  type="button"
                  onClick={() => onChangeFontStyle('sans')}
                  className={`py-1 text-[11.5px] font-medium rounded transition-colors ${
                    fontStyle === 'sans'
                      ? 'bg-surface text-foreground shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Swiss Sans
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5">
                <div className="text-[11px] text-muted-foreground">Text Size</div>
                <div className="grid grid-cols-3 gap-0.5 p-0.5 bg-desk border border-hairline rounded-md">
                  {(['compact', 'standard', 'large'] as const).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => onChangeTextScale(sz)}
                      className={`py-1 text-[10.5px] font-medium rounded transition-colors ${
                        textScale === sz
                          ? 'bg-surface text-foreground shadow-2xs'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {sz === 'compact' ? 'S' : sz === 'standard' ? 'M' : 'L'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] text-muted-foreground">Width</div>
                <div className="grid grid-cols-3 gap-0.5 p-0.5 bg-desk border border-hairline rounded-md">
                  {(['focused', 'wide', 'full'] as const).map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => onChangeWidthMeasure(w)}
                      className={`py-1 text-[10.5px] font-medium rounded transition-colors ${
                        widthMeasure === w
                          ? 'bg-surface text-foreground shadow-2xs'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {w === 'focused' ? 'Std' : w === 'wide' ? 'Wide' : 'Full'}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {onTogglePinnedFormatBar && (
              <div className="pt-2 border-t border-hairline flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11.5px] font-medium text-foreground">Formatting bar</div>
                  <div className="text-[10.5px] text-muted-foreground">
                    {pinnedFormatBar ? 'Pinned above manuscript' : 'Floats on text selection'}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={pinnedFormatBar}
                  onClick={onTogglePinnedFormatBar}
                  data-testid="toggle-pinned-format-bar-btn"
                  className={`h-6 px-2 rounded-md border font-mono text-[10.5px] transition-colors shrink-0 ${
                    pinnedFormatBar
                      ? 'border-accent bg-accent-tint/70 text-foreground'
                      : 'border-hairline bg-desk text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {pinnedFormatBar ? 'Pinned' : 'Floating'}
                </button>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
