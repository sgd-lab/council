import { AnimatePresence, motion } from 'motion/react';
import { Save, X } from 'lucide-react';
import { COUNCIL_MOTION } from '../../design/motion';
import { COUNCIL_THEMES, type CouncilTheme } from '../../design/theme';
import type { ReportFontStyle, ReportWidthMeasure } from './studioTypes';

interface FocusWritingBarProps {
  visible: boolean;
  wordCount: number;
  targetWords: number;
  isDirty: boolean;
  saving: boolean;
  fontStyle: ReportFontStyle;
  onChangeFontStyle: (style: ReportFontStyle) => void;
  widthMeasure: ReportWidthMeasure;
  onChangeWidthMeasure: (width: ReportWidthMeasure) => void;
  theme?: CouncilTheme;
  onChangeTheme?: (theme: CouncilTheme) => void;
  onSave: () => void;
  onExitFocusMode: () => void;
}

export function FocusWritingBar({
  visible,
  wordCount,
  targetWords,
  isDirty,
  saving,
  fontStyle,
  onChangeFontStyle,
  widthMeasure,
  onChangeWidthMeasure,
  theme,
  onChangeTheme,
  onSave,
  onExitFocusMode,
}: FocusWritingBarProps) {
  const pct = targetWords > 0 ? Math.min(100, Math.round((wordCount / targetWords) * 100)) : null;

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          initial={{ opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -10 }}
          transition={COUNCIL_MOTION.springSnappy}
          data-testid="focus-writing-bar"
          className="print-hide fixed top-4 left-1/2 -translate-x-1/2 z-50 max-w-[calc(100vw-2rem)] popover-surface rounded-full px-3.5 py-1.5 flex items-center gap-2.5 whitespace-nowrap shadow-md"
        >
          {/* Live word count & goal progress */}
          <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-ink-secondary shrink-0">
            <span className="font-medium text-ink">{wordCount.toLocaleString()}w</span>
            {targetWords > 0 && pct !== null && (
              <>
                <span className="text-ink-faint">/ {targetWords.toLocaleString()}</span>
                <span
                  aria-hidden="true"
                  className="hidden sm:inline-block w-12 h-[3px] rounded-full bg-hairline overflow-hidden"
                >
                  <span
                    className={`block h-full rounded-full ${pct >= 100 ? 'bg-signal-done' : 'bg-accent'}`}
                    style={{ width: `${pct}%` }}
                  />
                </span>
              </>
            )}
          </div>

          <span className="w-px h-4 bg-hairline shrink-0" aria-hidden="true" />

          {/* Serif / Sans */}
          <div className="inline-flex items-center p-0.5 rounded-full bg-recessed border border-hairline shrink-0">
            <button
              type="button"
              onClick={() => onChangeFontStyle('serif')}
              className={`px-2 py-0.5 rounded-full text-[11px] font-editorial transition-colors ${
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
              className={`px-2 py-0.5 rounded-full text-[11px] transition-colors ${
                fontStyle === 'sans'
                  ? 'bg-elevated text-ink font-medium shadow-xs'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              Sans
            </button>
          </div>

          {/* Focused / Wide measure */}
          <div className="hidden md:inline-flex items-center p-0.5 rounded-full bg-recessed border border-hairline shrink-0">
            {(['focused', 'wide'] as const).map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => onChangeWidthMeasure(w)}
                className={`px-2 py-0.5 rounded-full text-[11px] capitalize transition-colors ${
                  widthMeasure === w
                    ? 'bg-elevated text-ink font-medium shadow-xs'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                {w}
              </button>
            ))}
          </div>

          {/* Paper themes */}
          {onChangeTheme && (
            <div className="hidden sm:inline-flex items-center gap-1 pl-1.5 border-l border-hairline shrink-0">
              {COUNCIL_THEMES.map((t) => {
                const active = theme === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onChangeTheme(t.id)}
                    aria-label={`Switch paper theme to ${t.folioName}`}
                    title={t.folioName}
                    className={`w-4 h-4 rounded-full border transition-transform shrink-0 ${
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

          {isDirty && (
            <>
              <span className="w-px h-4 bg-hairline shrink-0" aria-hidden="true" />
              <button
                type="button"
                disabled={saving}
                onClick={onSave}
                data-testid="focus-writing-save-btn"
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-primary text-on-primary text-[11px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity shrink-0"
              >
                <Save className="w-3 h-3" aria-hidden="true" />
                <span>{saving ? 'Saving…' : 'Save'}</span>
              </button>
            </>
          )}

          <span className="w-px h-4 bg-hairline shrink-0" aria-hidden="true" />

          <motion.button
            type="button"
            whileTap={COUNCIL_MOTION.tactileTap}
            onClick={onExitFocusMode}
            data-testid="exit-focus-mode-btn"
            className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11.5px] font-medium text-ink hover:bg-recessed transition-colors shrink-0"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Exit Focus</span>
            <kbd className="kbd-keycap hidden sm:inline-flex">Esc</kbd>
          </motion.button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
