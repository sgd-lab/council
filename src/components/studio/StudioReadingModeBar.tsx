import { AnimatePresence, motion } from 'motion/react';
import { Eye, EyeOff, ListTree, X } from 'lucide-react';
import { COUNCIL_MOTION } from '../../design/motion';
import { COUNCIL_THEMES, type CouncilTheme } from '../../design/theme';
import type { ReportFontStyle, ReportWidthMeasure } from './studioTypes';

interface StudioReadingModeBarProps {
  visible: boolean;
  readProgress: number;
  fontStyle: ReportFontStyle;
  onChangeFontStyle: (style: ReportFontStyle) => void;
  widthMeasure: ReportWidthMeasure;
  onChangeWidthMeasure: (width: ReportWidthMeasure) => void;
  theme?: CouncilTheme;
  onChangeTheme?: (theme: CouncilTheme) => void;
  showOutline?: boolean;
  headingsCount?: number;
  onToggleOutline?: () => void;
  showReferences?: boolean;
  onToggleReferences?: () => void;
  onExitReadingMode: () => void;
}

export function StudioReadingModeBar({
  visible,
  readProgress,
  fontStyle,
  onChangeFontStyle,
  widthMeasure,
  onChangeWidthMeasure,
  theme,
  onChangeTheme,
  showOutline = false,
  headingsCount = 0,
  onToggleOutline,
  showReferences = true,
  onToggleReferences,
  onExitReadingMode,
}: StudioReadingModeBarProps) {
  return (
    <>
      <AnimatePresence>
        {visible && (
          <motion.div
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={COUNCIL_MOTION.springSnappy}
            data-testid="reading-mode-bar"
            className="print-hide fixed top-4 left-1/2 -translate-x-1/2 z-50 max-w-[calc(100vw-2rem)] popover-surface rounded-full px-3 py-1.5 flex items-center gap-2 whitespace-nowrap"
          >
            <div className="inline-flex items-center p-0.5 rounded-full bg-recessed border border-hairline shrink-0">
              <button
                type="button"
                onClick={() => onChangeFontStyle('serif')}
                className={`px-2.5 py-0.5 rounded-full text-[11.5px] font-editorial transition-colors whitespace-nowrap ${
                  fontStyle === 'serif'
                    ? 'bg-elevated text-ink font-medium shadow-xs'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                Serif
              </button>
              <button
                type="button"
                onClick={() => onChangeFontStyle('sans')}
                className={`px-2.5 py-0.5 rounded-full text-[11.5px] transition-colors whitespace-nowrap ${
                  fontStyle === 'sans'
                    ? 'bg-elevated text-ink font-medium shadow-xs'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                Sans
              </button>
            </div>

            <div className="hidden sm:inline-flex items-center p-0.5 rounded-full bg-recessed border border-hairline shrink-0">
              {(['focused', 'wide'] as const).map((w) => (
                <button
                  key={w}
                  type="button"
                  onClick={() => onChangeWidthMeasure(w)}
                  className={`px-2 py-0.5 rounded-full text-[11px] capitalize transition-colors whitespace-nowrap ${
                    widthMeasure === w
                      ? 'bg-elevated text-ink font-medium shadow-xs'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {w}
                </button>
              ))}
            </div>

            {onChangeTheme && (
              <div className="inline-flex items-center gap-1 pl-1 border-l border-hairline shrink-0">
                {COUNCIL_THEMES.map((t) => {
                  const active = theme === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onChangeTheme(t.id)}
                      aria-label={`Switch paper theme to ${t.folioName}`}
                      title={t.folioName}
                      className={`w-5 h-5 rounded-full border transition-transform shrink-0 ${
                        active
                          ? 'border-accent scale-110 ring-2 ring-accent/25'
                          : 'border-hairline-strong hover:scale-105'
                      }`}
                      style={{ backgroundColor: t.swatchBg }}
                    />
                  );
                })}
              </div>
            )}

            {onToggleOutline && headingsCount > 0 && (
              <>
                <span className="w-px h-4 bg-hairline shrink-0" aria-hidden="true" />
                <button
                  type="button"
                  onClick={onToggleOutline}
                  aria-pressed={showOutline}
                  data-testid="reading-mode-toc-btn"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    showOutline
                      ? 'bg-accent-tint text-accent'
                      : 'text-ink-secondary hover:text-ink hover:bg-recessed'
                  }`}
                >
                  <ListTree className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="hidden sm:inline">Contents</span>
                </button>
              </>
            )}

            {onToggleReferences && (
              <>
                <span className="w-px h-4 bg-hairline shrink-0" aria-hidden="true" />
                <button
                  type="button"
                  onClick={onToggleReferences}
                  aria-pressed={!showReferences}
                  data-testid="reading-mode-sources-btn"
                  title={
                    showReferences
                      ? 'Hide inline citations and end-of-report sources'
                      : 'Show inline citations and end-of-report sources'
                  }
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    !showReferences
                      ? 'bg-accent-tint text-accent'
                      : 'text-ink-secondary hover:text-ink hover:bg-recessed'
                  }`}
                >
                  {showReferences ? (
                    <EyeOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <Eye className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span className="hidden sm:inline">
                    {showReferences ? 'Hide sources' : 'Show sources'}
                  </span>
                </button>
              </>
            )}

            <span className="w-px h-4 bg-hairline shrink-0" aria-hidden="true" />

            <motion.button
              type="button"
              whileTap={COUNCIL_MOTION.tactileTap}
              onClick={onExitReadingMode}
              data-testid="exit-reading-mode-btn"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium text-ink hover:bg-recessed transition-colors whitespace-nowrap shrink-0"
            >
              <X className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Exit Reading</span>
              <kbd className="kbd-keycap hidden sm:inline-flex">Esc</kbd>
            </motion.button>
          </motion.div>
        )}
      </AnimatePresence>

      {visible && readProgress > 0.5 && (
        <div
          aria-hidden="true"
          data-testid="report-reading-progress"
          className="print-hide pointer-events-none fixed top-0 left-0 right-0 h-[2px] z-40 bg-transparent overflow-hidden"
        >
          <div
            className="h-full bg-accent transition-[width] duration-75"
            style={{ width: `${readProgress}%` }}
          />
        </div>
      )}
    </>
  );
}
