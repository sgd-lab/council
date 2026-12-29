import { useEffect, useRef, useState } from 'react';
import { Target, X } from 'lucide-react';

interface WordGoalMeterProps {
  wordCount: number;
  targetWords: number;
  onChangeTargetWords: (nextTarget: number) => Promise<void> | void;
  projectWordCount?: number | null;
  projectTargetWords?: number | null;
  onChangeProjectTargetWords?: (nextTarget: number) => Promise<void> | void;
}

const CHAPTER_PRESETS = [500, 1500, 3000, 5000] as const;

export function WordGoalMeter({
  wordCount,
  targetWords,
  onChangeTargetWords,
  projectWordCount = null,
  projectTargetWords = null,
  onChangeProjectTargetWords,
}: WordGoalMeterProps) {
  const [open, setOpen] = useState(false);
  const [chapterInput, setChapterInput] = useState(targetWords > 0 ? String(targetWords) : '');
  const [thesisInput, setThesisInput] = useState(
    projectTargetWords && projectTargetWords > 0 ? String(projectTargetWords) : '',
  );
  const [saving, setSaving] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setChapterInput(targetWords > 0 ? String(targetWords) : '');
  }, [targetWords]);

  useEffect(() => {
    setThesisInput(projectTargetWords && projectTargetWords > 0 ? String(projectTargetWords) : '');
  }, [projectTargetWords]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pct = targetWords > 0 ? Math.min(100, Math.round((wordCount / targetWords) * 100)) : 0;
  const thesisPct =
    projectTargetWords && projectTargetWords > 0 && projectWordCount !== null
      ? Math.min(100, Math.round((projectWordCount / projectTargetWords) * 100))
      : null;

  const commitChapterGoal = async (next: number) => {
    const clean = Math.max(0, Math.min(500_000, Math.floor(next)));
    setSaving(true);
    try {
      await onChangeTargetWords(clean);
      setOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const commitThesisGoal = async (next: number) => {
    if (!onChangeProjectTargetWords) return;
    const clean = Math.max(0, Math.min(2_000_000, Math.floor(next)));
    setSaving(true);
    try {
      await onChangeProjectTargetWords(clean);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div ref={rootRef} className="relative inline-flex items-center">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        data-testid="word-goal-meter"
        title={
          targetWords > 0
            ? `Chapter goal: ${wordCount.toLocaleString()} / ${targetWords.toLocaleString()} words (${pct}%). Click to edit.`
            : 'Set a chapter or thesis word-count goal'
        }
        className="group inline-flex flex-col items-start gap-0.5 text-left text-xs font-mono tabular-nums text-muted-foreground hover:text-foreground transition-colors rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <span className="inline-flex items-center gap-1.5">
          {targetWords > 0 ? (
            <>
              <span className={pct >= 100 ? 'text-signal-done font-medium' : 'text-foreground/90'}>
                {wordCount.toLocaleString()} / {targetWords.toLocaleString()} words
              </span>
              <span className="text-[10.5px] text-ink-faint">({pct}%)</span>
            </>
          ) : (
            <>
              <span>{wordCount.toLocaleString()} words</span>
              <span className="text-[10.5px] text-ink-faint opacity-75 group-hover:opacity-100 underline decoration-dotted underline-offset-2">
                Set goal
              </span>
            </>
          )}
          {thesisPct !== null && projectWordCount !== null && projectTargetWords ? (
            <span className="hidden md:inline text-[10.5px] text-ink-faint">
              · Thesis {projectWordCount.toLocaleString()}/{projectTargetWords.toLocaleString()} ({thesisPct}%)
            </span>
          ) : null}
        </span>

        {targetWords > 0 && (
          <span
            aria-hidden="true"
            className="w-full min-w-[104px] h-[2px] rounded-full bg-hairline overflow-hidden"
          >
            <span
              className={`block h-full rounded-full transition-[width] duration-200 ${
                pct >= 100 ? 'bg-signal-done' : 'bg-accent'
              }`}
              style={{ width: `${pct}%` }}
            />
          </span>
        )}
      </button>

      {open && (
        <div
          data-testid="word-goal-popover"
          className="popover-surface absolute left-0 top-full mt-2 z-50 w-72 rounded-xl border border-hairline-strong p-3.5 shadow-xl space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
              <Target className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
              <span>Writing Goal</span>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close writing goal editor"
              className="p-0.5 rounded text-ink-muted hover:text-ink"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="space-y-2">
            <label
              htmlFor="chapter-word-goal-input"
              className="block text-[11px] font-medium text-ink-muted"
            >
              This chapter target (words)
            </label>
            <div className="flex items-center gap-1.5">
              <input
                id="chapter-word-goal-input"
                type="number"
                min={0}
                max={500000}
                step={100}
                value={chapterInput}
                onChange={(e) => setChapterInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void commitChapterGoal(Number(chapterInput || 0));
                  }
                }}
                placeholder="e.g. 1500"
                data-testid="word-goal-chapter-input"
                className="flex-1 h-8 px-2.5 rounded-lg bg-desk border border-hairline text-[12px] font-mono tabular-nums text-ink focus:outline-none focus:border-accent"
              />
              <button
                type="button"
                disabled={saving}
                onClick={() => void commitChapterGoal(Number(chapterInput || 0))}
                data-testid="word-goal-save-btn"
                className="h-8 px-3 rounded-lg bg-primary text-on-primary text-[11.5px] font-medium hover:opacity-90 disabled:opacity-45 transition-opacity"
              >
                Save
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {CHAPTER_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={saving}
                  data-testid={`word-goal-preset-${preset}`}
                  onClick={() => void commitChapterGoal(preset)}
                  className={`px-2 py-0.5 rounded-md text-[11px] font-mono tabular-nums border transition-colors ${
                    targetWords === preset
                      ? 'bg-accent-tint text-accent border-accent/40 font-semibold'
                      : 'bg-desk text-ink-muted border-hairline hover:text-ink'
                  }`}
                >
                  {preset.toLocaleString()}
                </button>
              ))}
              {targetWords > 0 && (
                <button
                  type="button"
                  disabled={saving}
                  data-testid="word-goal-clear-btn"
                  onClick={() => void commitChapterGoal(0)}
                  className="px-2 py-0.5 rounded-md text-[11px] text-ink-muted hover:text-signal-error transition-colors"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {onChangeProjectTargetWords && (
            <div className="pt-2.5 border-t border-hairline space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <label htmlFor="thesis-word-goal-input" className="font-medium text-ink-muted">
                  Whole-thesis target
                </label>
                {projectWordCount !== null && (
                  <span className="font-mono tabular-nums text-ink-faint">
                    {projectWordCount.toLocaleString()}w total
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  id="thesis-word-goal-input"
                  type="number"
                  min={0}
                  max={2000000}
                  step={500}
                  value={thesisInput}
                  onChange={(e) => setThesisInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void commitThesisGoal(Number(thesisInput || 0));
                    }
                  }}
                  placeholder="e.g. 12000"
                  data-testid="word-goal-thesis-input"
                  className="flex-1 h-8 px-2.5 rounded-lg bg-desk border border-hairline text-[12px] font-mono tabular-nums text-ink focus:outline-none focus:border-accent"
                />
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void commitThesisGoal(Number(thesisInput || 0))}
                  data-testid="word-goal-thesis-save-btn"
                  className="h-8 px-2.5 rounded-lg border border-hairline bg-desk text-[11.5px] font-medium text-ink hover:bg-recessed disabled:opacity-45 transition-colors"
                >
                  Set
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
