import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Check,
  Copy,
  EyeOff,
  Plus,
  Quote,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { councilClient } from '../../council/client';
import {
  LIBRARY_NOTE_TAG_META,
  LIBRARY_NOTE_TAGS,
  type AlteredQuoteHit,
  type BorrowedWordingHit,
  type LibraryNoteRecord,
  type LibraryNoteTag,
  type QuoteGuardIndexStats,
  type QuoteGuardScanResult,
  type QuoteGuardSettings,
} from '../../council/quoteGuardTypes';
import {
  addDismissedQuoteGuardKey,
  clearDismissedQuoteGuardKeys,
  computeQuoteGuardDismissKey,
  getLatestQuoteGuardResult,
  loadDismissedQuoteGuardKeys,
  loadQuoteGuardSettings,
  publishQuoteGuardResult,
  QUOTE_GUARD_RESULT_EVENT,
  QUOTE_GUARD_SETTINGS_EVENT,
  requestForceQuoteGuardScan,
  requestJumpToQuoteGuardHit,
  saveQuoteGuardSettings,
  type QuoteGuardResultEventDetail,
  type QuoteGuardSettingsEventDetail,
} from '../editor/QuoteGuardExtension';
import { MyersCharDiffView } from '../editor/QuoteGuardPopover';
import type { StudioFeatureComponentProps } from './featurePanelRegistry';
import { SealCheckIcon } from '../icons';
import { Button, Spinner } from '../ui';
import { IssueStepperBar } from './IssueStepperBar';

type QuoteGuardTabId = 'altered' | 'borrowed' | 'notes';

const NOTE_TAG_BADGE_CLASSES: Record<LibraryNoteTag, string> = {
  quote: 'bg-done-tint text-signal-done border-done-border',
  paraphrase: 'bg-warn-tint text-signal-warn border-warn-border',
  my_thought: 'bg-desk text-ink border-hairline-strong',
};

export function QuoteGuardPanel({
  session,
  draftMarkdown,
  onClose,
  onInsertMarkdown,
  onOpenLibraryPassage,
  onShowToast,
}: StudioFeatureComponentProps) {
  const sessionId = session.id;
  const [activeTab, setActiveTab] = useState<QuoteGuardTabId>('altered');
  const [issueStepIdx, setIssueStepIdx] = useState(0);
  const [settings, setSettings] = useState<QuoteGuardSettings>(() => loadQuoteGuardSettings());
  const [dismissedKeys, setDismissedKeys] = useState<string[]>(() =>
    loadDismissedQuoteGuardKeys(sessionId),
  );

  // Latest scan snapshot (hydrated from live editor bus or direct panel scan)
  const initialLatest = getLatestQuoteGuardResult(sessionId);
  const [scanResult, setScanResult] = useState<QuoteGuardScanResult | null>(
    initialLatest?.result ?? null,
  );
  const [scanning, setScanning] = useState<boolean>(initialLatest?.scanning ?? false);
  const [scanError, setScanError] = useState<string | null>(initialLatest?.error ?? null);

  // Shingle index stats & reindex state
  const [indexStats, setIndexStats] = useState<QuoteGuardIndexStats | null>(null);
  const [reindexing, setReindexing] = useState(false);

  // Provenance notes state
  const [notes, setNotes] = useState<LibraryNoteRecord[]>([]);
  const [notesLoading, setNotesLoading] = useState(false);
  const [noteTagFilter, setNoteTagFilter] = useState<LibraryNoteTag | 'all'>('all');
  const [composerOpen, setComposerOpen] = useState(false);
  const [newNoteTag, setNewNoteTag] = useState<LibraryNoteTag>('quote');
  const [newNoteText, setNewNoteText] = useState('');
  const [newNoteVerbatim, setNewNoteVerbatim] = useState('');
  const [newNotePage, setNewNotePage] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [copiedNoteId, setCopiedNoteId] = useState<string | null>(null);

  const scanAbortRef = useRef<AbortController | null>(null);
  const activeSessionIdRef = useRef(sessionId);
  const copyTimerRef = useRef<number | null>(null);

  // Sync dismissed keys when session switches
  useEffect(() => {
    activeSessionIdRef.current = sessionId;
    setDismissedKeys(loadDismissedQuoteGuardKeys(sessionId));
    const snap = getLatestQuoteGuardResult(sessionId);
    setScanResult(snap?.result ?? null);
    setScanning(snap?.scanning ?? false);
    setScanError(snap?.error ?? null);
  }, [sessionId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Subscribe to live editor scan results & settings updates
  useEffect(() => {
    const onResult = (evt: Event) => {
      const custom = evt as CustomEvent<QuoteGuardResultEventDetail>;
      if (!custom.detail || custom.detail.sessionId !== sessionId) return;
      setScanResult(custom.detail.result);
      setScanning(custom.detail.scanning);
      setScanError(custom.detail.error);
    };
    const onSettings = (evt: Event) => {
      const custom = evt as CustomEvent<QuoteGuardSettingsEventDetail>;
      if (custom.detail?.settings) {
        setSettings(custom.detail.settings);
      }
    };
    window.addEventListener(QUOTE_GUARD_RESULT_EVENT, onResult);
    window.addEventListener(QUOTE_GUARD_SETTINGS_EVENT, onSettings);
    return () => {
      window.removeEventListener(QUOTE_GUARD_RESULT_EVENT, onResult);
      window.removeEventListener(QUOTE_GUARD_SETTINGS_EVENT, onSettings);
    };
  }, [sessionId]);

  // Load index stats & provenance notes on mount / session change
  const refreshNotes = useCallback(
    async (signal?: AbortSignal) => {
      setNotesLoading(true);
      try {
        const res = await councilClient.listLibraryNotes({ sessionId, limit: 200 }, signal);
        setNotes(res.notes ?? []);
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
      } finally {
        setNotesLoading(false);
      }
    },
    [sessionId],
  );

  const refreshStats = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await councilClient.getQuoteGuardStats(signal);
      setIndexStats(res.stats);
    } catch {
      // Ignore abort/offline errors
    }
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    void refreshNotes(ctrl.signal);
    void refreshStats(ctrl.signal);
    return () => ctrl.abort();
  }, [refreshNotes, refreshStats]);

  // Run an immediate zero-LLM scan when the drawer opens if no cached snapshot exists yet
  const runDirectScan = useCallback(
    async (overrideSettings?: QuoteGuardSettings) => {
      const effective = overrideSettings ?? settings;
      scanAbortRef.current?.abort();
      const ctrl = new AbortController();
      scanAbortRef.current = ctrl;
      setScanning(true);
      setScanError(null);
      try {
        const res = await councilClient.scanQuoteGuard(
          {
            sessionId,
            draftText: draftMarkdown,
            minBorrowedWords: effective.minBorrowedWords,
            jaccardThreshold: effective.jaccardThreshold,
          },
          ctrl.signal,
        );
        const dismissedSet = new Set(loadDismissedQuoteGuardKeys(sessionId));
        const filteredAltered = res.alteredQuotes.filter(
          (h) => !dismissedSet.has(computeQuoteGuardDismissKey('altered', h.docId, h.draftQuote)),
        );
        const filteredBorrowed = res.borrowedSpans.filter(
          (h) =>
            !dismissedSet.has(computeQuoteGuardDismissKey('borrowed', h.docId, h.draftExcerpt)),
        );
        if (ctrl.signal.aborted || activeSessionIdRef.current !== sessionId) return;
        const nextResult: QuoteGuardScanResult = {
          alteredQuotes: filteredAltered,
          borrowedSpans: filteredBorrowed,
          durationMs: res.durationMs,
          indexedDocCount: res.indexedDocCount,
          scannedWordCount: res.scannedWordCount,
          quotedSpanCount: res.quotedSpanCount,
        };
        setScanResult(nextResult);
        publishQuoteGuardResult({
          sessionId,
          result: nextResult,
          scanning: false,
          error: null,
        });
        void refreshStats();
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        if (activeSessionIdRef.current !== sessionId) return;
        setScanError(err instanceof Error ? err.message : 'Quote guard scan failed.');
      } finally {
        if (scanAbortRef.current === ctrl) {
          setScanning(false);
          scanAbortRef.current = null;
        }
      }
    },
    [draftMarkdown, refreshStats, sessionId, settings],
  );

  useEffect(() => {
    const snap = getLatestQuoteGuardResult(sessionId);
    if (!snap?.result && draftMarkdown.trim().length > 0) {
      void runDirectScan();
    }
    return () => {
      scanAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const handleToggleEnabled = () => {
    const next = saveQuoteGuardSettings(sessionId, {
      ...settings,
      enabled: !settings.enabled,
    });
    setSettings(next);
    if (next.enabled) {
      requestForceQuoteGuardScan(sessionId, false);
    }
  };

  const handleSensitivityChange = (minWords: number) => {
    const next = saveQuoteGuardSettings(sessionId, {
      ...settings,
      minBorrowedWords: minWords,
    });
    setSettings(next);
    if (next.enabled) {
      requestForceQuoteGuardScan(sessionId, true);
    }
  };

  const handleScanNow = () => {
    requestForceQuoteGuardScan(sessionId, true);
    void runDirectScan();
  };

  const handleReindex = async () => {
    const targetSessionId = sessionId;
    setReindexing(true);
    setScanError(null);
    try {
      const res = await councilClient.reindexQuoteGuard({ sessionId: targetSessionId, force: true });
      if (activeSessionIdRef.current !== targetSessionId) return;
      await refreshStats();
      onShowToast?.(
        `Reindexed ${res.indexedDocs} source${res.indexedDocs === 1 ? '' : 's'} (${res.totalShingles.toLocaleString()} shingles in ${res.durationMs}ms).`,
        3200,
      );
      requestForceQuoteGuardScan(targetSessionId, true);
      await runDirectScan();
    } catch (err) {
      if (activeSessionIdRef.current !== targetSessionId) return;
      setScanError(err instanceof Error ? err.message : 'Failed to reindex library.');
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setReindexing(false);
      }
    }
  };

  const handleDismissHit = (kind: 'altered' | 'borrowed', docId: string, excerpt: string) => {
    const key = computeQuoteGuardDismissKey(kind, docId, excerpt);
    const next = addDismissedQuoteGuardKey(sessionId, key);
    setDismissedKeys(next);
    requestForceQuoteGuardScan(sessionId, false);
    setScanResult((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        alteredQuotes:
          kind === 'altered'
            ? prev.alteredQuotes.filter(
                (h) => computeQuoteGuardDismissKey('altered', h.docId, h.draftQuote) !== key,
              )
            : prev.alteredQuotes,
        borrowedSpans:
          kind === 'borrowed'
            ? prev.borrowedSpans.filter(
                (h) => computeQuoteGuardDismissKey('borrowed', h.docId, h.draftExcerpt) !== key,
              )
            : prev.borrowedSpans,
      };
    });
  };

  const handleClearDismissed = () => {
    clearDismissedQuoteGuardKeys(sessionId);
    setDismissedKeys([]);
    requestForceQuoteGuardScan(sessionId, true);
    void runDirectScan();
  };

  const handleCreateNote = async () => {
    const trimmedText = newNoteText.trim();
    if (!trimmedText) return;
    const targetSessionId = sessionId;
    setSavingNote(true);
    try {
      const parsedPage = Number.parseInt(newNotePage.trim(), 10);
      const res = await councilClient.createLibraryNote({
        sessionId: targetSessionId,
        docId: null,
        page: Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : null,
        tag: newNoteTag,
        text: trimmedText,
        sourceVerbatim: newNoteVerbatim.trim(),
      });
      if (activeSessionIdRef.current !== targetSessionId) return;
      setNotes((prev) => [res.note, ...prev]);
      setNewNoteText('');
      setNewNoteVerbatim('');
      setNewNotePage('');
      setComposerOpen(false);
      onShowToast?.(`Saved ${LIBRARY_NOTE_TAG_META[newNoteTag].label} note.`, 2200);
    } catch (err) {
      if (activeSessionIdRef.current !== targetSessionId) return;
      setScanError(err instanceof Error ? err.message : 'Failed to save provenance note.');
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setSavingNote(false);
      }
    }
  };

  const handleChangeNoteTag = async (note: LibraryNoteRecord, nextTag: LibraryNoteTag) => {
    if (note.tag === nextTag) return;
    const targetSessionId = sessionId;
    try {
      const res = await councilClient.updateLibraryNote(note.id, { tag: nextTag });
      if (activeSessionIdRef.current !== targetSessionId) return;
      setNotes((prev) => prev.map((n) => (n.id === note.id ? res.note : n)));
    } catch (err) {
      if (activeSessionIdRef.current !== targetSessionId) return;
      setScanError(err instanceof Error ? err.message : 'Failed to update note tag.');
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    const targetSessionId = sessionId;
    try {
      await councilClient.deleteLibraryNote(noteId);
      if (activeSessionIdRef.current !== targetSessionId) return;
      setNotes((prev) => prev.filter((n) => n.id !== noteId));
    } catch (err) {
      if (activeSessionIdRef.current !== targetSessionId) return;
      setScanError(err instanceof Error ? err.message : 'Failed to delete provenance note.');
    }
  };

  const handleCopyNote = async (note: LibraryNoteRecord) => {
    const lines = [`[${LIBRARY_NOTE_TAG_META[note.tag].label.toUpperCase()}] ${note.text}`];
    if (note.sourceVerbatim.trim()) {
      lines.push(`Source verbatim: "${note.sourceVerbatim.trim()}"`);
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedNoteId(note.id);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedNoteId((prev) => (prev === note.id ? null : prev));
      }, 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleInsertNote = (note: LibraryNoteRecord) => {
    if (!onInsertMarkdown) return;
    if (note.tag === 'quote') {
      const verbatim = note.sourceVerbatim.trim() || note.text.trim();
      const pageSuffix = note.page ? ` (p. ${note.page})` : '';
      onInsertMarkdown(`"${verbatim}"${pageSuffix}`);
    } else {
      onInsertMarkdown(note.text.trim());
    }
    onShowToast?.('Inserted note into draft.', 2000);
  };

  const alteredQuotes: ReadonlyArray<AlteredQuoteHit> = scanResult?.alteredQuotes ?? [];
  const borrowedSpans: ReadonlyArray<BorrowedWordingHit> = scanResult?.borrowedSpans ?? [];

  const filteredNotes = useMemo(() => {
    if (noteTagFilter === 'all') return notes;
    return notes.filter((n) => n.tag === noteTagFilter);
  }, [notes, noteTagFilter]);

  return (
    <aside
      role="region"
      aria-label="Quote and Borrowed-Wording Guard"
      data-testid="quote-guard-panel"
      className="absolute inset-y-0 right-0 w-[min(860px,100%)] max-w-full min-w-0 h-full border-l border-hairline bg-surface shadow-[var(--shadow-popover)] flex flex-col z-30"
    >
      {/* Header */}
      <header className="px-4 py-3 border-b border-hairline bg-paper flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="size-7 rounded-lg bg-desk border border-hairline flex items-center justify-center shrink-0">
            <SealCheckIcon className="size-4 text-ink" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-semibold text-ink truncate">
                Quote &amp; Borrowed-Wording Guard
              </h2>
              <span className="font-mono text-[10px] uppercase tracking-[0.05em] px-1.5 py-0.5 rounded bg-desk border border-hairline text-ink-muted">
                0 LLM Tokens
              </span>
            </div>
            <p className="text-[11px] text-ink-muted truncate">
              Deterministic 5-gram Winnowing &amp; Myers character diff against your library
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="quote-guard-reindex-btn"
            disabled={reindexing}
            onClick={() => void handleReindex()}
            className="gap-1 whitespace-nowrap"
            title="Rebuild compact 32-bit winnowed 5-gram index for library documents"
          >
            {reindexing ? (
              <Spinner className="size-3" />
            ) : (
              <RotateCcw className="size-3" aria-hidden="true" />
            )}
            <span>Reindex Library</span>
          </Button>

          <Button
            type="button"
            variant="default"
            size="xs"
            data-testid="quote-guard-scan-now-btn"
            disabled={scanning}
            onClick={handleScanNow}
            className="gap-1 whitespace-nowrap"
          >
            {scanning ? (
              <Spinner className="size-3" />
            ) : (
              <RefreshCw className="size-3" aria-hidden="true" />
            )}
            <span>Scan Now</span>
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onClose}
            aria-label="Close Quote Guard panel"
          >
            <X className="size-4" />
          </Button>
        </div>
      </header>

      {/* Controls & Sensitivity Strip */}
      <div className="px-4 py-2.5 border-b border-hairline bg-desk/60 flex flex-wrap items-center justify-between gap-3 shrink-0 text-xs">
        <div className="flex items-center gap-4 flex-wrap">
          {/* Live Guard Toggle */}
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={handleToggleEnabled}
              data-testid="quote-guard-live-toggle"
              className="accent-ink size-3.5 rounded cursor-pointer"
            />
            <span className="font-medium text-ink">Live Guard</span>
          </label>

          {/* Sensitivity Slider (6-12 words) */}
          <div className="flex items-center gap-2">
            <label
              htmlFor="quote-guard-sensitivity"
              className="text-[11px] text-ink-muted whitespace-nowrap"
            >
              Borrowed threshold:
            </label>
            <input
              id="quote-guard-sensitivity"
              data-testid="quote-guard-sensitivity-slider"
              type="range"
              min={6}
              max={12}
              step={1}
              value={Math.max(6, Math.min(12, settings.minBorrowedWords))}
              onChange={(e) => handleSensitivityChange(Number(e.target.value))}
              className="w-24 accent-ink cursor-pointer"
            />
            <span
              className="font-mono tabular-nums text-[11px] font-medium text-ink w-14"
              data-testid="quote-guard-sensitivity-value"
            >
              {settings.minBorrowedWords} words
            </span>
          </div>
        </div>

        {/* Deterministic Performance Telemetry */}
        <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums text-ink-muted">
          {scanResult && (
            <>
              <span data-testid="quote-guard-latency">
                {scanResult.durationMs.toFixed(1)} ms
              </span>
              <span>·</span>
              <span>{scanResult.scannedWordCount.toLocaleString()} words</span>
              <span>·</span>
              <span>
                {indexStats?.indexedDocs ?? scanResult.indexedDocCount} indexed docs
              </span>
            </>
          )}
          {dismissedKeys.length > 0 && (
            <button
              type="button"
              onClick={handleClearDismissed}
              className="font-sans text-[11px] text-ink-secondary hover:text-ink underline underline-offset-2"
            >
              Reset {dismissedKeys.length} dismissed
            </button>
          )}
        </div>
      </div>

      {/* Error banner */}
      {scanError && (
        <div
          role="alert"
          data-testid="quote-guard-error"
          className="mx-4 mt-3 px-3 py-2 rounded-lg border border-error-border bg-error-tint text-signal-error text-xs flex items-center justify-between gap-2"
        >
          <span>{scanError}</span>
          <button
            type="button"
            onClick={() => setScanError(null)}
            className="text-signal-error/80 hover:text-signal-error"
            aria-label="Dismiss error"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {/* Tabs */}
      <nav
        aria-label="Quote Guard views"
        className="px-4 pt-2.5 border-b border-hairline bg-surface flex items-center gap-1 shrink-0"
      >
        {(
          [
            {
              id: 'altered' as const,
              label: 'Altered Quotes',
              count: alteredQuotes.length,
              tone: alteredQuotes.length > 0 ? 'text-signal-error' : 'text-ink-muted',
            },
            {
              id: 'borrowed' as const,
              label: 'Borrowed Wording',
              count: borrowedSpans.length,
              tone: borrowedSpans.length > 0 ? 'text-signal-warn' : 'text-ink-muted',
            },
            {
              id: 'notes' as const,
              label: 'Provenance Notes',
              count: notes.length,
              tone: 'text-ink-muted',
            },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              data-testid={`quote-guard-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                active
                  ? 'border-ink text-ink'
                  : 'border-transparent text-ink-muted hover:text-ink'
              }`}
            >
              <span>{tab.label}</span>
              <span
                data-testid={`quote-guard-count-${tab.id}`}
                className={`font-mono tabular-nums text-[10.5px] px-1.5 py-0.5 rounded bg-desk border border-hairline ${tab.tone}`}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </nav>

      {(activeTab === 'altered' ? alteredQuotes.length : activeTab === 'borrowed' ? borrowedSpans.length : 0) > 0 && (
        <IssueStepperBar
          total={activeTab === 'altered' ? alteredQuotes.length : borrowedSpans.length}
          currentIndex={issueStepIdx}
          label={activeTab === 'altered' ? 'Quote' : 'Match'}
          onStep={(idx) => {
            setIssueStepIdx(idx);
            const list = activeTab === 'altered' ? alteredQuotes : borrowedSpans;
            const hit = list[idx];
            if (hit) requestJumpToQuoteGuardHit(sessionId, activeTab === 'altered' ? 'altered' : 'borrowed', hit.id);
          }}
        />
      )}
      {/* Main Content */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
        {/* TAB 1: Altered Direct Quotes */}
        {activeTab === 'altered' && (
          <>
            {alteredQuotes.length === 0 ? (
              <div
                data-testid="quote-guard-altered-empty"
                className="rounded-xl border border-hairline bg-desk/50 p-6 text-center space-y-2"
              >
                <SealCheckIcon className="size-6 text-signal-done mx-auto" aria-hidden="true" />
                <p className="text-sm font-medium text-ink">All direct quotes match verbatim</p>
                <p className="text-xs text-ink-muted max-w-md mx-auto leading-relaxed">
                  {scanResult
                    ? `Checked ${scanResult.quotedSpanCount} quoted span${scanResult.quotedSpanCount === 1 ? '' : 's'} across ${scanResult.indexedDocCount} library source${scanResult.indexedDocCount === 1 ? '' : 's'}. Valid [...] ellipses and [sic] brackets are automatically respected.`
                    : 'Click Scan Now to check every quoted passage in your draft against your library.'}
                </p>
              </div>
            ) : (
              alteredQuotes.map((hit) => (
                <article
                  key={hit.id}
                  data-testid="quote-guard-altered-card"
                  className="rounded-xl border border-hairline bg-paper p-3.5 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10.5px] font-medium bg-error-tint text-signal-error border-error-border">
                          Altered Quote
                        </span>
                        <span className="text-xs font-medium text-ink truncate">
                          {hit.citationLabel}
                        </span>
                        {hit.page && (
                          <span className="font-mono tabular-nums text-[11px] text-ink-muted">
                            p. {hit.page}
                          </span>
                        )}
                        <span className="font-mono tabular-nums text-[10.5px] text-ink-muted">
                          · {Math.round(hit.similarity * 100)}% match
                        </span>
                      </div>
                      <p className="text-[11px] text-signal-error">{hit.changeSummary}</p>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        data-testid="quote-guard-jump-altered-btn"
                        onClick={() => requestJumpToQuoteGuardHit(sessionId, 'altered', hit.id)}
                        className="gap-1 whitespace-nowrap"
                      >
                        <ArrowUpRight className="size-3" aria-hidden="true" />
                        <span>Jump to Draft</span>
                      </Button>

                      {onOpenLibraryPassage && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() =>
                            onOpenLibraryPassage({
                              docId: hit.docId,
                              page: hit.page ?? undefined,
                              text: hit.sourceVerbatim,
                              title: hit.docTitle,
                            })
                          }
                          className="gap-1 whitespace-nowrap"
                        >
                          <BookOpen className="size-3" aria-hidden="true" />
                          <span>Source PDF</span>
                        </Button>
                      )}

                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        title="Dismiss alert"
                        aria-label="Dismiss altered quote alert"
                        onClick={() => handleDismissHit('altered', hit.docId, hit.draftQuote)}
                      >
                        <EyeOff className="size-3.5 text-ink-muted" />
                      </Button>
                    </div>
                  </div>

                  {/* Character-by-character Myers Diff */}
                  <div className="rounded-lg border border-hairline bg-desk p-2.5 space-y-1">
                    <span className="text-[10px] font-mono uppercase tracking-[0.04em] text-ink-faint block">
                      Character-Level Myers Diff
                    </span>
                    <MyersCharDiffView segments={hit.diffSegments} />
                  </div>

                  {/* Exact Source Verbatim */}
                  <div className="rounded-lg border border-hairline bg-surface p-2.5 space-y-0.5">
                    <span className="text-[10px] font-mono uppercase tracking-[0.04em] text-ink-faint block">
                      Exact Source Verbatim ({hit.docTitle})
                    </span>
                    <p className="font-serif text-xs text-ink-secondary leading-relaxed">
                      &ldquo;{hit.sourceVerbatim}&rdquo;
                    </p>
                  </div>
                </article>
              ))
            )}
          </>
        )}

        {/* TAB 2: Unquoted Borrowed Wording */}
        {activeTab === 'borrowed' && (
          <>
            {borrowedSpans.length === 0 ? (
              <div
                data-testid="quote-guard-borrowed-empty"
                className="rounded-xl border border-hairline bg-desk/50 p-6 text-center space-y-2"
              >
                <Quote className="size-6 text-signal-done mx-auto" aria-hidden="true" />
                <p className="text-sm font-medium text-ink">No unquoted borrowed wording found</p>
                <p className="text-xs text-ink-muted max-w-md mx-auto leading-relaxed">
                  Unquoted draft prose has no contiguous runs of {settings.minBorrowedWords}+
                  shared words or high-Jaccard overlap with indexed library passages.
                </p>
              </div>
            ) : (
              borrowedSpans.map((hit) => (
                <article
                  key={hit.id}
                  data-testid="quote-guard-borrowed-card"
                  className="rounded-xl border border-hairline bg-paper p-3.5 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10.5px] font-medium bg-warn-tint text-signal-warn border-warn-border">
                          Borrowed Wording
                        </span>
                        <span className="font-mono tabular-nums text-[11px] font-medium text-ink">
                          {hit.sharedWordCount} words · {hit.overlapPct}% overlap
                        </span>
                        <span className="text-xs text-ink-muted truncate">
                          {hit.citationLabel}
                          {hit.page ? ` · p. ${hit.page}` : ''}
                        </span>
                      </div>
                      <p className="text-[11px] text-ink-muted truncate">{hit.docTitle}</p>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        data-testid="quote-guard-jump-borrowed-btn"
                        onClick={() => requestJumpToQuoteGuardHit(sessionId, 'borrowed', hit.id)}
                        className="gap-1 whitespace-nowrap"
                      >
                        <ArrowUpRight className="size-3" aria-hidden="true" />
                        <span>Jump to Draft</span>
                      </Button>

                      {onOpenLibraryPassage && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() =>
                            onOpenLibraryPassage({
                              docId: hit.docId,
                              page: hit.page ?? undefined,
                              text: hit.sourceSnippet,
                              title: hit.docTitle,
                            })
                          }
                          className="gap-1 whitespace-nowrap"
                        >
                          <BookOpen className="size-3" aria-hidden="true" />
                          <span>Source PDF</span>
                        </Button>
                      )}

                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        title="Dismiss borrowed wording alert"
                        aria-label="Dismiss borrowed wording alert"
                        onClick={() => handleDismissHit('borrowed', hit.docId, hit.draftExcerpt)}
                      >
                        <EyeOff className="size-3.5 text-ink-muted" />
                      </Button>
                    </div>
                  </div>

                  {/* Side-by-side Draft vs Source comparison */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    <div className="rounded-lg border border-warn-border bg-warn-tint/50 p-2.5 space-y-1">
                      <span className="text-[10px] font-mono uppercase tracking-[0.04em] text-signal-warn block">
                        Unquoted in Your Draft
                      </span>
                      <p className="font-serif text-xs text-ink leading-relaxed">
                        {hit.draftExcerpt}
                      </p>
                    </div>
                    <div className="rounded-lg border border-hairline bg-desk p-2.5 space-y-1">
                      <span className="text-[10px] font-mono uppercase tracking-[0.04em] text-ink-faint block">
                        Matched Source Passage
                      </span>
                      <p className="font-serif text-xs text-ink-secondary leading-relaxed">
                        &ldquo;{hit.sourceSnippet}&rdquo;
                      </p>
                    </div>
                  </div>
                </article>
              ))
            )}
          </>
        )}

        {/* TAB 3: Provenance Notes (Quote | Paraphrase | My Thought) */}
        {activeTab === 'notes' && (
          <div className="space-y-3" data-testid="quote-guard-notes-tab">
            {/* Filter & New Note button */}
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1 flex-wrap">
                <button
                  type="button"
                  onClick={() => setNoteTagFilter('all')}
                  className={`px-2 py-1 rounded border text-[11px] font-medium transition-colors ${
                    noteTagFilter === 'all'
                      ? 'bg-ink text-surface border-ink'
                      : 'bg-paper text-ink-muted border-hairline hover:text-ink'
                  }`}
                >
                  All ({notes.length})
                </button>
                {LIBRARY_NOTE_TAGS.map((tag) => {
                  const count = notes.filter((n) => n.tag === tag).length;
                  const active = noteTagFilter === tag;
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => setNoteTagFilter(active ? 'all' : tag)}
                      className={`px-2 py-1 rounded border text-[11px] font-medium transition-colors ${
                        active
                          ? NOTE_TAG_BADGE_CLASSES[tag]
                          : 'bg-paper text-ink-muted border-hairline hover:text-ink'
                      }`}
                    >
                      {LIBRARY_NOTE_TAG_META[tag].label} ({count})
                    </button>
                  );
                })}
              </div>

              <Button
                type="button"
                variant="default"
                size="xs"
                data-testid="quote-guard-new-note-btn"
                onClick={() => setComposerOpen((prev) => !prev)}
                className="gap-1 whitespace-nowrap"
              >
                <Plus className="size-3" aria-hidden="true" />
                <span>Add Provenance Note</span>
              </Button>
            </div>

            {/* Inline Composer */}
            {composerOpen && (
              <div
                data-testid="quote-guard-note-composer"
                className="rounded-xl border border-hairline-strong bg-paper p-3.5 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1">
                    {LIBRARY_NOTE_TAGS.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        data-testid={`quote-guard-composer-tag-${tag}`}
                        onClick={() => setNewNoteTag(tag)}
                        className={`px-2 py-1 rounded border text-[11px] font-medium transition-colors ${
                          newNoteTag === tag
                            ? NOTE_TAG_BADGE_CLASSES[tag]
                            : 'bg-desk text-ink-muted border-hairline hover:text-ink'
                        }`}
                      >
                        {LIBRARY_NOTE_TAG_META[tag].label}
                      </button>
                    ))}
                  </div>
                  <input
                    type="number"
                    min={1}
                    value={newNotePage}
                    onChange={(e) => setNewNotePage(e.target.value)}
                    placeholder="Page #"
                    aria-label="Source page number"
                    className="w-20 h-7 rounded-md border border-hairline bg-desk px-2 text-xs text-ink font-mono tabular-nums focus:outline-none focus:border-ink"
                  />
                </div>

                <textarea
                  value={newNoteText}
                  onChange={(e) => setNewNoteText(e.target.value)}
                  data-testid="quote-guard-composer-text"
                  rows={3}
                  placeholder={
                    newNoteTag === 'quote'
                      ? 'Paste the exact direct quote from the source…'
                      : newNoteTag === 'paraphrase'
                        ? 'Write your paraphrase in your own words…'
                        : 'Write your original synthesis or critique…'
                  }
                  className="w-full rounded-lg border border-hairline bg-desk px-2.5 py-2 text-xs text-ink focus:outline-none focus:border-ink resize-none"
                />

                <textarea
                  value={newNoteVerbatim}
                  onChange={(e) => setNewNoteVerbatim(e.target.value)}
                  data-testid="quote-guard-composer-verbatim"
                  rows={2}
                  placeholder="Preserved source verbatim (kept attached even when you paraphrase or copy)…"
                  className="w-full rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-xs text-ink-secondary focus:outline-none focus:border-ink resize-none"
                />

                <div className="flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => setComposerOpen(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="default"
                    size="xs"
                    data-testid="quote-guard-composer-save-btn"
                    disabled={savingNote || !newNoteText.trim()}
                    onClick={() => void handleCreateNote()}
                  >
                    {savingNote ? 'Saving…' : 'Save Note'}
                  </Button>
                </div>
              </div>
            )}

            {/* Notes List */}
            {notesLoading ? (
              <div className="py-8 flex items-center justify-center gap-2 text-xs text-ink-muted">
                <Spinner className="size-3.5" />
                <span>Loading provenance notes…</span>
              </div>
            ) : filteredNotes.length === 0 ? (
              <div className="rounded-xl border border-hairline bg-desk/50 p-6 text-center space-y-2">
                <p className="text-sm font-medium text-ink">No provenance notes yet</p>
                <p className="text-xs text-ink-muted max-w-md mx-auto leading-relaxed">
                  Tag excerpts as Quote, Paraphrase, or My Thought here or in the PDF reader so
                  original source wording always stays attached when you write.
                </p>
              </div>
            ) : (
              filteredNotes.map((note) => (
                <article
                  key={note.id}
                  data-testid="quote-guard-note-card"
                  className="rounded-xl border border-hairline bg-paper p-3.5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5">
                      {LIBRARY_NOTE_TAGS.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => void handleChangeNoteTag(note, tag)}
                          className={`px-1.5 py-0.5 rounded border text-[10px] font-medium transition-colors ${
                            note.tag === tag
                              ? NOTE_TAG_BADGE_CLASSES[tag]
                              : 'bg-desk/60 text-ink-muted border-hairline hover:text-ink'
                          }`}
                        >
                          {LIBRARY_NOTE_TAG_META[tag].label}
                        </button>
                      ))}
                      {note.page && (
                        <span className="font-mono tabular-nums text-[10.5px] text-ink-muted ml-1">
                          p. {note.page}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => void handleCopyNote(note)}
                        className="gap-1"
                        title="Copy note with preserved source verbatim"
                      >
                        {copiedNoteId === note.id ? (
                          <>
                            <Check className="size-3 text-signal-done" />
                            <span className="text-signal-done">Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="size-3" />
                            <span>Copy</span>
                          </>
                        )}
                      </Button>

                      {onInsertMarkdown && (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => handleInsertNote(note)}
                          className="gap-1"
                        >
                          <Quote className="size-3" />
                          <span>Insert</span>
                        </Button>
                      )}

                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => void handleDeleteNote(note.id)}
                        aria-label="Delete provenance note"
                      >
                        <Trash2 className="size-3.5 text-ink-muted hover:text-signal-error" />
                      </Button>
                    </div>
                  </div>

                  <p className="text-xs text-ink leading-relaxed whitespace-pre-wrap">
                    {note.text}
                  </p>

                  {note.sourceVerbatim.trim() && (
                    <div className="rounded-lg border border-hairline bg-desk p-2 space-y-0.5">
                      <span className="text-[9.5px] font-mono uppercase tracking-[0.04em] text-ink-faint block">
                        Preserved Source Verbatim
                      </span>
                      <p className="font-serif text-[11.5px] italic text-ink-secondary leading-relaxed">
                        &ldquo;{note.sourceVerbatim}&rdquo;
                      </p>
                    </div>
                  )}
                </article>
              ))
            )}
          </div>
        )}
      </div>
    </aside>
  );
}

export default QuoteGuardPanel;
