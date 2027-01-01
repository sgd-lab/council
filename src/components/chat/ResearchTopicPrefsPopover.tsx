import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Check, Plus, SlidersHorizontal, X } from 'lucide-react';
import {
  loadUserResearchPreferences,
  normalizeTopics,
  QUICK_TOPIC_PRESETS,
  saveUserResearchPreferences,
  subscribeUserResearchPreferences,
  type UserResearchPreferences,
} from '../../council/personalizedSuggestions';
import { Button } from '../ui';

const VISIT_SEED_KEY = 'council.suggestions.visitSeed';

export function useUserResearchPreferences() {
  const [preferences, setPreferences] = useState<UserResearchPreferences>(() =>
    loadUserResearchPreferences(),
  );

  useEffect(() => {
    return subscribeUserResearchPreferences((next) => {
      setPreferences(next);
    });
  }, []);

  const updatePreferences = useCallback(
    (updater: (prev: UserResearchPreferences) => UserResearchPreferences) => {
      setPreferences((prev) => {
        const next = updater(prev);
        return saveUserResearchPreferences(next);
      });
    },
    [],
  );

  return { preferences, updatePreferences };
}

export function getNextSessionSuggestionSeed(): number {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 0;
    const raw = window.localStorage.getItem(VISIT_SEED_KEY);
    const prev = raw ? Number.parseInt(raw, 10) : 0;
    const next = (Number.isFinite(prev) ? prev : 0) + 1;
    window.localStorage.setItem(VISIT_SEED_KEY, String(next));
    return next;
  } catch {
    return 0;
  }
}

const FOCUS_STYLES: ReadonlyArray<{
  id: UserResearchPreferences['focusStyle'];
  label: string;
}> = [
  { id: 'balanced', label: 'Balanced' },
  { id: 'comparative', label: 'Compare' },
  { id: 'technical', label: 'Technical' },
  { id: 'literature', label: 'Literature' },
  { id: 'policy', label: 'Policy' },
];

interface ResearchTopicPrefsPopoverProps {
  preferences: UserResearchPreferences;
  onUpdatePreferences: (
    updater: (prev: UserResearchPreferences) => UserResearchPreferences,
  ) => void;
  testIdPrefix?: string;
  align?: 'left' | 'right';
}

export const ResearchTopicPrefsPopover = memo(function ResearchTopicPrefsPopover({
  preferences,
  onUpdatePreferences,
  testIdPrefix = 'topic-prefs',
  align = 'right',
}: ResearchTopicPrefsPopoverProps) {
  const [open, setOpen] = useState(false);
  const [topicDraft, setTopicDraft] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => inputRef.current?.focus());
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleAddTopic = () => {
    const trimmed = topicDraft.trim();
    if (!trimmed) return;
    onUpdatePreferences((prev) => ({
      ...prev,
      topics: normalizeTopics([trimmed, ...prev.topics]),
    }));
    setTopicDraft('');
    inputRef.current?.focus();
  };

  const handleToggleTopic = (topic: string) => {
    const key = topic.toLowerCase();
    onUpdatePreferences((prev) => {
      const exists = prev.topics.some((t) => t.toLowerCase() === key);
      return {
        ...prev,
        topics: exists
          ? prev.topics.filter((t) => t.toLowerCase() !== key)
          : normalizeTopics([topic, ...prev.topics]),
      };
    });
  };

  const handleChangeStyle = (focusStyle: UserResearchPreferences['focusStyle']) => {
    onUpdatePreferences((prev) => ({ ...prev, focusStyle }));
  };

  const topicCount = preferences.topics.length;

  return (
    <div ref={containerRef} className="relative inline-flex">
      <Button
        type="button"
        variant="ghost"
        size="micro"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Personalize research topics and prompt style"
        data-testid={`${testIdPrefix}-trigger`}
        className="text-muted-foreground hover:text-foreground gap-1"
      >
        <SlidersHorizontal className="size-3" aria-hidden="true" />
        <span>{topicCount > 0 ? `Topics (${topicCount})` : 'Personalize'}</span>
      </Button>

      {open && (
        <div
          role="dialog"
          aria-label="Personalize research suggestions"
          data-testid={`${testIdPrefix}-popover`}
          className={`absolute top-full mt-1.5 z-50 w-80 max-w-[calc(100vw-2rem)] popover-surface rounded-xl border border-border-strong p-3 space-y-3 text-left ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-medium text-foreground">Research interests</div>
              <p className="text-[11px] text-muted-foreground">
                Tailors suggested briefs and composer prompts.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close research interests"
              className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-recessed transition-colors"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <label htmlFor={`${testIdPrefix}-input`} className="sr-only">
              Add a research topic
            </label>
            <input
              id={`${testIdPrefix}-input`}
              ref={inputRef}
              type="text"
              value={topicDraft}
              onChange={(e) => setTopicDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddTopic();
                }
              }}
              placeholder="Add topic (e.g. Quantum Error Correction)"
              data-testid={`${testIdPrefix}-input`}
              className="flex-1 min-w-0 h-8 rounded-md border border-input bg-surface px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-accent"
            />
            <Button
              type="button"
              variant="default"
              size="xs"
              disabled={!topicDraft.trim()}
              onClick={handleAddTopic}
              data-testid={`${testIdPrefix}-add-btn`}
              className="h-8 shrink-0"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>Add</span>
            </Button>
          </div>

          {preferences.topics.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>Your active topics</span>
                <button
                  type="button"
                  onClick={() => onUpdatePreferences((prev) => ({ ...prev, topics: [] }))}
                  className="hover:text-foreground transition-colors"
                >
                  Clear all
                </button>
              </div>
              <div className="flex flex-wrap gap-1">
                {preferences.topics.map((topic) => (
                  <span
                    key={topic}
                    data-testid={`${testIdPrefix}-active-topic`}
                    className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-md border border-border-strong bg-recessed text-[11px] font-medium text-foreground"
                  >
                    <span className="truncate max-w-[180px]">{topic}</span>
                    <button
                      type="button"
                      onClick={() => handleToggleTopic(topic)}
                      aria-label={`Remove topic ${topic}`}
                      className="p-0.5 rounded hover:bg-surface text-muted-foreground hover:text-foreground transition-colors"
                    >
                      <X className="size-3" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="text-[11px] text-muted-foreground">Quick domains</div>
            <div className="flex flex-wrap gap-1">
              {QUICK_TOPIC_PRESETS.map((preset) => {
                const selected = preferences.topics.some(
                  (t) => t.toLowerCase() === preset.toLowerCase(),
                );
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => handleToggleTopic(preset)}
                    aria-pressed={selected}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] transition-colors ${
                      selected
                        ? 'border-accent bg-accent-tint text-accent font-medium'
                        : 'border-border bg-surface text-muted-foreground hover:text-foreground hover:border-border-strong'
                    }`}
                  >
                    {selected && <Check className="size-2.5 shrink-0" aria-hidden="true" />}
                    <span>{preset}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5 pt-1 border-t border-border">
            <div className="text-[11px] text-muted-foreground">Preferred research angle</div>
            <div className="flex flex-wrap gap-1">
              {FOCUS_STYLES.map((style) => {
                const active = preferences.focusStyle === style.id;
                return (
                  <button
                    key={style.id}
                    type="button"
                    onClick={() => handleChangeStyle(style.id)}
                    aria-pressed={active}
                    className={`px-2 py-0.5 rounded-md border text-[11px] transition-colors ${
                      active
                        ? 'border-border-strong bg-recessed text-foreground font-medium'
                        : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-recessed/60'
                    }`}
                  >
                    {style.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
