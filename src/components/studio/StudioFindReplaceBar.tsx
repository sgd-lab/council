import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ChevronDown,
  ChevronUp,
  Loader2,
  Replace,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { COUNCIL_MOTION } from '../../design/motion';
import { councilClient } from '../../council/client';
import {
  findMatchesInText,
  replaceAllMatchesInText,
  replaceSingleMatchInText,
  type FindMatchItem,
} from '../../council/findReplaceEngine';
import { SegmentedControl } from '../ui/segmented-control';

export type FindScope = 'chapter' | 'project';

interface ProjectChapterMatchGroup {
  chapterId: string;
  sessionId: string;
  title: string;
  orderIndex: number;
  matchCount: number;
  matches: Array<{
    index: number;
    length?: number;
    lineNumber: number;
    matchedText: string;
    previewBefore: string;
    previewAfter: string;
  }>;
}

interface StudioFindReplaceBarProps {
  open: boolean;
  initialShowReplace?: boolean;
  draftMarkdown: string;
  currentSessionId: string;
  projectId?: string | null;
  projectName?: string | null;
  onChangeMarkdown: (nextMarkdown: string) => void;
  onSelectChapterSession?: (sessionId: string) => void;
  onRefreshCurrentSession?: () => Promise<void> | void;
  onClose: () => void;
}

export function StudioFindReplaceBar({
  open,
  initialShowReplace = false,
  draftMarkdown,
  currentSessionId,
  projectId,
  projectName,
  onChangeMarkdown,
  onSelectChapterSession,
  onRefreshCurrentSession,
  onClose,
}: StudioFindReplaceBarProps) {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [showReplace, setShowReplace] = useState(initialShowReplace);
  const [scope, setScope] = useState<FindScope>('chapter');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [wrapPulse, setWrapPulse] = useState(false);

  // Project-wide search state
  const [projectLoading, setProjectLoading] = useState(false);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [projectTotalMatches, setProjectTotalMatches] = useState(0);
  const [projectChapters, setProjectChapters] = useState<ProjectChapterMatchGroup[]>([]);
  const [replacing, setReplacing] = useState(false);

  // Undo state for Replace All (either local chapter or cross-chapter snapshots)
  const [undoState, setUndoState] = useState<
    | { kind: 'chapter'; previousMarkdown: string; count: number }
    | {
        kind: 'project';
        projectId: string;
        snapshots: Array<{ sessionId: string; previousMarkdown: string }>;
        totalReplacements: number;
        affectedChapters: number;
      }
    | null
  >(null);

  const findInputRef = useRef<HTMLInputElement>(null);
  const wrapPulseTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const activeSessionIdRef = useRef(currentSessionId);
  const activeProjectIdRef = useRef(projectId);
  const draftMarkdownRef = useRef(draftMarkdown);
  activeSessionIdRef.current = currentSessionId;
  activeProjectIdRef.current = projectId;
  draftMarkdownRef.current = draftMarkdown;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (wrapPulseTimerRef.current !== null) {
        window.clearTimeout(wrapPulseTimerRef.current);
        wrapPulseTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setShowReplace((prev) => prev || initialShowReplace);
    const timer = window.setTimeout(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [open, initialShowReplace]);

  useEffect(() => {
    if (!projectId && scope === 'project') {
      setScope('chapter');
    }
  }, [projectId, scope]);

  // Escape closes bar cleanly
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const localResult = useMemo(() => {
    if (!open || !query) {
      return { matches: [] as FindMatchItem[], error: undefined as string | undefined };
    }
    return findMatchesInText(draftMarkdown, query, {
      caseSensitive,
      wholeWord,
      useRegex,
    });
  }, [open, draftMarkdown, query, caseSensitive, wholeWord, useRegex]);

  useEffect(() => {
    if (localResult.matches.length === 0) {
      setActiveMatchIndex(0);
    } else if (activeMatchIndex >= localResult.matches.length) {
      setActiveMatchIndex(0);
    }
  }, [localResult.matches.length, activeMatchIndex]);

  // Cross-chapter debounced search
  useEffect(() => {
    if (!open || scope !== 'project' || !projectId) {
      setProjectError(null);
      return;
    }
    if (!query) {
      setProjectChapters([]);
      setProjectTotalMatches(0);
      setProjectError(null);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setProjectLoading(true);
      setProjectError(null);
      void councilClient
        .findAcrossProject(
          projectId,
          { query, caseSensitive, wholeWord, useRegex },
          controller.signal,
        )
        .then((res) => {
          if (controller.signal.aborted) return;
          setProjectTotalMatches(res.totalMatches);
          setProjectChapters(res.chapters);
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          setProjectError(err instanceof Error ? err.message : 'Cross-chapter search failed.');
          setProjectChapters([]);
          setProjectTotalMatches(0);
        })
        .finally(() => {
          if (!controller.signal.aborted) setProjectLoading(false);
        });
    }, 180);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, scope, projectId, query, caseSensitive, wholeWord, useRegex]);

  const activeError = scope === 'chapter' ? localResult.error : projectError;
  const totalMatches = scope === 'chapter' ? localResult.matches.length : projectTotalMatches;

  const stepMatch = useCallback(
    (delta: 1 | -1) => {
      const len = localResult.matches.length;
      if (len === 0) return;
      setActiveMatchIndex((prev) => {
        const wrapped =
          len > 1 && ((delta === 1 && prev >= len - 1) || (delta === -1 && prev <= 0));
        if (wrapped) {
          setWrapPulse(true);
          if (wrapPulseTimerRef.current !== null) {
            window.clearTimeout(wrapPulseTimerRef.current);
          }
          wrapPulseTimerRef.current = window.setTimeout(() => {
            wrapPulseTimerRef.current = null;
            if (mountedRef.current) setWrapPulse(false);
          }, 260);
        }
        return (prev + delta + len) % len;
      });
    },
    [localResult.matches.length],
  );

  const handleReplaceOne = useCallback(() => {
    if (scope !== 'chapter' || localResult.matches.length === 0) return;
    const idx = Math.min(activeMatchIndex, localResult.matches.length - 1);
    const previousMarkdown = draftMarkdown;
    const res = replaceSingleMatchInText(draftMarkdown, query, replacement, idx, {
      caseSensitive,
      wholeWord,
      useRegex,
    });
    if (res.replacedCount > 0) {
      setUndoState({ kind: 'chapter', previousMarkdown, count: res.replacedCount });
      onChangeMarkdown(res.nextText);
    }
  }, [
    scope,
    localResult.matches.length,
    activeMatchIndex,
    draftMarkdown,
    query,
    caseSensitive,
    wholeWord,
    useRegex,
    replacement,
    onChangeMarkdown,
  ]);

  const handleReplaceAll = useCallback(async () => {
    if (!query || replacing) return;
    if (scope === 'chapter') {
      const previousMarkdown = draftMarkdown;
      const res = replaceAllMatchesInText(draftMarkdown, query, replacement, {
        caseSensitive,
        wholeWord,
        useRegex,
      });
      if (res.replacedCount > 0) {
        setUndoState({ kind: 'chapter', previousMarkdown, count: res.replacedCount });
        onChangeMarkdown(res.nextText);
      }
      return;
    }

    if (!projectId) return;
    const reqProjectId = projectId;
    const reqSessionId = currentSessionId;
    setReplacing(true);
    setProjectError(null);
    try {
      const res = await councilClient.replaceAcrossProject(reqProjectId, {
        query,
        replacement,
        caseSensitive,
        wholeWord,
        useRegex,
      });
      if (!mountedRef.current || activeProjectIdRef.current !== reqProjectId) return;
      if (res.totalReplacements > 0) {
        setUndoState({
          kind: 'project',
          projectId: reqProjectId,
          snapshots: res.undoSnapshots.map((s) => ({
            sessionId: s.sessionId,
            previousMarkdown: s.previousMarkdown,
          })),
          totalReplacements: res.totalReplacements,
          affectedChapters: res.affectedChapters,
        });
        // Also update the open chapter immediately if it is still active and was affected
        const touchedCurrent = res.undoSnapshots.some((s) => s.sessionId === reqSessionId);
        if (touchedCurrent && activeSessionIdRef.current === reqSessionId) {
          const localUpdated = replaceAllMatchesInText(draftMarkdownRef.current, query, replacement, {
            caseSensitive,
            wholeWord,
            useRegex,
          });
          onChangeMarkdown(localUpdated.nextText);
          await onRefreshCurrentSession?.();
        }
        // Refresh project matches
        const refreshed = await councilClient.findAcrossProject(reqProjectId, {
          query,
          caseSensitive,
          wholeWord,
          useRegex,
        });
        if (!mountedRef.current || activeProjectIdRef.current !== reqProjectId) return;
        setProjectTotalMatches(refreshed.totalMatches);
        setProjectChapters(refreshed.chapters);
      }
    } catch (err) {
      if (mountedRef.current) {
        setProjectError(err instanceof Error ? err.message : 'Cross-chapter replace failed.');
      }
    } finally {
      if (mountedRef.current) {
        setReplacing(false);
      }
    }
  }, [
    query,
    replacing,
    scope,
    draftMarkdown,
    caseSensitive,
    wholeWord,
    useRegex,
    replacement,
    onChangeMarkdown,
    projectId,
    currentSessionId,
    onRefreshCurrentSession,
  ]);

  const handleUndo = useCallback(async () => {
    if (!undoState || replacing) return;
    if (undoState.kind === 'chapter') {
      onChangeMarkdown(undoState.previousMarkdown);
      setUndoState(null);
      return;
    }

    const reqProjectId = undoState.projectId;
    const reqSessionId = currentSessionId;
    setReplacing(true);
    setProjectError(null);
    try {
      await councilClient.undoProjectReplace(reqProjectId, undoState.snapshots);
      if (!mountedRef.current || activeProjectIdRef.current !== reqProjectId) return;
      const currentSnap = undoState.snapshots.find((s) => s.sessionId === reqSessionId);
      if (currentSnap && activeSessionIdRef.current === reqSessionId) {
        onChangeMarkdown(currentSnap.previousMarkdown);
      }
      await onRefreshCurrentSession?.();
      if (!mountedRef.current || activeProjectIdRef.current !== reqProjectId) return;
      setUndoState(null);
      if (query) {
        const refreshed = await councilClient.findAcrossProject(reqProjectId, {
          query,
          caseSensitive,
          wholeWord,
          useRegex,
        });
        if (!mountedRef.current || activeProjectIdRef.current !== reqProjectId) return;
        setProjectTotalMatches(refreshed.totalMatches);
        setProjectChapters(refreshed.chapters);
      }
    } catch (err) {
      if (mountedRef.current) {
        setProjectError(err instanceof Error ? err.message : 'Undo failed.');
      }
    } finally {
      if (mountedRef.current) {
        setReplacing(false);
      }
    }
  }, [
    undoState,
    replacing,
    onChangeMarkdown,
    currentSessionId,
    onRefreshCurrentSession,
    query,
    caseSensitive,
    wholeWord,
    useRegex,
  ]);

  const activeLocalMatch = localResult.matches[activeMatchIndex];

  return (
    <>
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={COUNCIL_MOTION.springSnappy}
          role="search"
          aria-label="Find and replace in manuscript"
          data-testid="studio-find-replace-bar"
          className="print-hide sticky top-2 z-40 mx-auto mb-3 w-[min(96%,560px)] popover-surface rounded-xl border border-hairline-strong shadow-lg p-2.5 space-y-2"
        >
          {/* Top row: Scope + Close */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {projectId ? (
                <SegmentedControl<FindScope>
                  ariaLabel="Find and replace scope"
                  layoutId="find-replace-scope"
                  size="xs"
                  value={scope}
                  onChange={setScope}
                  options={[
                    { value: 'chapter', label: 'This Chapter', testId: 'find-scope-chapter' },
                    {
                      value: 'project',
                      label: projectName ? `All Chapters` : 'All Chapters',
                      testId: 'find-scope-project',
                    },
                  ]}
                />
              ) : (
                <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted px-1">
                  Find &amp; Replace
                </span>
              )}

              <button
                type="button"
                onClick={() => setShowReplace((v) => !v)}
                aria-expanded={showReplace}
                data-testid="find-toggle-replace-btn"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium text-ink-secondary hover:text-ink hover:bg-recessed transition-colors"
              >
                <Replace className="w-3 h-3" aria-hidden="true" />
                <span>{showReplace ? 'Hide replace' : 'Replace'}</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <span
                data-testid="find-match-counter"
                className="text-[11px] font-mono tabular-nums text-ink-muted"
              >
                {projectLoading ? (
                  <Loader2 className="w-3 h-3 inline animate-spin" aria-hidden="true" />
                ) : !query ? (
                  '0 matches'
                ) : scope === 'chapter' ? (
                  totalMatches > 0 ? `${activeMatchIndex + 1} / ${totalMatches}` : '0 matches'
                ) : (
                  `${totalMatches} in ${projectChapters.filter((c) => c.matchCount > 0).length} ch.`
                )}
              </span>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close find and replace"
                data-testid="find-replace-close-btn"
                className="p-1 rounded-md text-ink-muted hover:text-ink hover:bg-recessed transition-colors"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Find Input Row */}
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1 min-w-0">
              <Search
                className="w-3.5 h-3.5 text-ink-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                ref={findInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && scope === 'chapter') {
                    e.preventDefault();
                    stepMatch(e.shiftKey ? -1 : 1);
                  }
                }}
                placeholder="Find text or pattern…"
                aria-label="Find query"
                data-testid="find-query-input"
                className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-desk border border-hairline text-[12.5px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent transition-colors"
              />
            </div>

            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                aria-pressed={caseSensitive}
                onClick={() => setCaseSensitive((v) => !v)}
                title="Match case"
                data-testid="find-opt-case"
                className={`h-8 px-2 rounded-lg text-[11px] font-mono border transition-colors ${
                  caseSensitive
                    ? 'bg-accent-tint text-accent border-accent/40 font-semibold'
                    : 'bg-desk text-ink-muted border-hairline hover:text-ink'
                }`}
              >
                Aa
              </button>
              <button
                type="button"
                aria-pressed={wholeWord}
                onClick={() => setWholeWord((v) => !v)}
                title="Match whole word"
                data-testid="find-opt-word"
                className={`h-8 px-2 rounded-lg text-[11px] font-mono border transition-colors ${
                  wholeWord
                    ? 'bg-accent-tint text-accent border-accent/40 font-semibold'
                    : 'bg-desk text-ink-muted border-hairline hover:text-ink'
                }`}
              >
                \b
              </button>
              <button
                type="button"
                aria-pressed={useRegex}
                onClick={() => setUseRegex((v) => !v)}
                title="Use regular expression"
                data-testid="find-opt-regex"
                className={`h-8 px-2 rounded-lg text-[11px] font-mono border transition-colors ${
                  useRegex
                    ? 'bg-accent-tint text-accent border-accent/40 font-semibold'
                    : 'bg-desk text-ink-muted border-hairline hover:text-ink'
                }`}
              >
                .*
              </button>
            </div>

            {scope === 'chapter' && (
              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  disabled={localResult.matches.length === 0}
                  onClick={() => stepMatch(-1)}
                  aria-label="Previous match"
                  data-testid="find-prev-btn"
                  className="h-8 w-7 inline-flex items-center justify-center rounded-lg border border-hairline bg-desk text-ink-muted hover:text-ink disabled:opacity-40 transition-colors"
                >
                  <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={localResult.matches.length === 0}
                  onClick={() => stepMatch(1)}
                  aria-label="Next match"
                  data-testid="find-next-btn"
                  className="h-8 w-7 inline-flex items-center justify-center rounded-lg border border-hairline bg-desk text-ink-muted hover:text-ink disabled:opacity-40 transition-colors"
                >
                  <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>

          {/* Replace Input Row */}
          {showReplace && (
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
                placeholder="Replace with…"
                aria-label="Replacement text"
                data-testid="find-replace-input"
                className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-desk border border-hairline text-[12.5px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent transition-colors"
              />
              {scope === 'chapter' && (
                <button
                  type="button"
                  disabled={!query || localResult.matches.length === 0 || replacing}
                  onClick={handleReplaceOne}
                  data-testid="find-replace-one-btn"
                  className="h-8 px-2.5 rounded-lg border border-hairline bg-desk text-[11.5px] font-medium text-ink hover:bg-recessed disabled:opacity-40 transition-colors whitespace-nowrap"
                >
                  Replace
                </button>
              )}
              <button
                type="button"
                disabled={!query || totalMatches === 0 || replacing}
                onClick={() => void handleReplaceAll()}
                data-testid="find-replace-all-btn"
                className="h-8 px-3 rounded-lg bg-accent text-white text-[11.5px] font-medium hover:opacity-90 disabled:opacity-40 transition-opacity whitespace-nowrap inline-flex items-center gap-1.5"
              >
                {replacing && <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />}
                <span>{scope === 'project' ? 'Replace All Chapters' : 'Replace All'}</span>
              </button>
            </div>
          )}

          {/* Validation error */}
          {activeError && (
            <p role="alert" className="text-[11.5px] text-signal-error px-1">
              {activeError}
            </p>
          )}

          {/* Active single-chapter match snippet */}
          {scope === 'chapter' && activeLocalMatch && (
            <div
              data-testid="find-active-snippet"
              className="rounded-lg border border-hairline bg-desk/75 px-2.5 py-1.5 text-[11.5px] font-mono text-ink-secondary truncate"
            >
              <span className="text-ink-faint mr-2">L{activeLocalMatch.lineNumber}</span>
              <span>{activeLocalMatch.previewBefore}</span>
              <mark className="bg-accent-tint text-accent font-semibold px-0.5 rounded">
                {activeLocalMatch.matchedText}
              </mark>
              <span>{activeLocalMatch.previewAfter}</span>
            </div>
          )}

          {/* Cross-chapter results preview */}
          {scope === 'project' &&
            query &&
            !projectLoading &&
            projectChapters.some((ch) => ch.matchCount > 0) && (
              <div
                data-testid="find-project-results"
                className="max-h-44 overflow-y-auto divide-y divide-hairline rounded-lg border border-hairline bg-desk/60"
              >
                {projectChapters
                  .filter((ch) => ch.matchCount > 0)
                  .map((ch) => (
                    <button
                      key={ch.chapterId}
                      type="button"
                      data-testid={`find-chapter-hit-${ch.sessionId}`}
                      onClick={() => onSelectChapterSession?.(ch.sessionId)}
                      className="w-full text-left px-2.5 py-1.5 hover:bg-recessed transition-colors space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11.5px] font-medium text-ink truncate">
                          {ch.title}
                          {ch.sessionId === currentSessionId && (
                            <span className="ml-1.5 text-[10px] text-ink-faint">(open)</span>
                          )}
                        </span>
                        <span className="text-[10.5px] font-mono tabular-nums text-accent shrink-0">
                          {ch.matchCount} {ch.matchCount === 1 ? 'hit' : 'hits'}
                        </span>
                      </div>
                      {ch.matches[0] && (
                        <div className="text-[11px] font-mono text-ink-muted truncate">
                          {ch.matches[0].previewBefore}
                          <span className="text-accent font-semibold">
                            {ch.matches[0].matchedText}
                          </span>
                          {ch.matches[0].previewAfter}
                        </div>
                      )}
                    </button>
                  ))}
              </div>
            )}

          {/* 1-click Undo banner after Replace / Replace All */}
          {undoState && (
            <div
              data-testid="find-replace-undo-banner"
              className="flex items-center justify-between gap-2 rounded-lg border border-accent/30 bg-accent-tint/50 px-2.5 py-1.5 text-[11.5px] text-ink"
            >
              <span>
                {undoState.kind === 'chapter'
                  ? `Replaced ${undoState.count} ${undoState.count === 1 ? 'occurrence' : 'occurrences'} in this chapter.`
                  : `Replaced ${undoState.totalReplacements} across ${undoState.affectedChapters} ${undoState.affectedChapters === 1 ? 'chapter' : 'chapters'}.`}
              </span>
              <button
                type="button"
                disabled={replacing}
                onClick={() => void handleUndo()}
                data-testid="find-replace-undo-btn"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-surface border border-hairline-strong text-[11px] font-medium text-ink hover:bg-recessed transition-colors shrink-0"
              >
                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                <span>Undo</span>
              </button>
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
    {open && scope === 'chapter' && localResult.matches.length > 0 && draftMarkdown.length > 0 && (
      <div
        aria-hidden="true"
        data-testid="find-scrollbar-ticks"
        className={`print-hide pointer-events-none fixed right-1 top-24 bottom-8 w-2 z-[60] transition-opacity ${
          wrapPulse ? 'opacity-100 scale-x-125' : 'opacity-85'
        }`}
      >
        {localResult.matches.slice(0, 140).map((m, idx) => {
          const pct = Math.max(0, Math.min(99, (m.index / Math.max(1, draftMarkdown.length)) * 100));
          const isCurrent = idx === activeMatchIndex;
          return (
            <span
              key={`${m.index}-${idx}`}
              style={{ top: `${pct}%` }}
              className={`absolute left-0 right-0 rounded-full ${
                isCurrent ? 'h-[3px] bg-signal-warn' : 'h-[2px] bg-signal-warn/55'
              }`}
            />
          );
        })}
      </div>
    )}
    </>
  );
}
