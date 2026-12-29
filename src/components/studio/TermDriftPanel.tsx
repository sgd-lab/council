import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  Check,
  Edit3,
  EyeOff,
  HelpCircle,
  Lock,
  Maximize2,
  Minimize2,
  Navigation,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { councilClient } from '../../council/client';
import { scanDraftForTermDrift } from '../../council/termDriftScanner';
import {
  TERM_COMPATIBILITIES,
  TERM_COMPATIBILITY_META,
  type ListTermsResponse,
  type TermCompatibility,
  type TermDriftWarning,
  type TermSourceDefinition,
  type TrackedTermWithSources,
} from '../../council/termDriftTypes';
import { useAbortableQuery } from '../../hooks/useAbortableQuery';
import {
  TERM_DRIFT_CHANGED_EVENT,
  addIgnoredTermDriftKey,
  clearIgnoredTermDriftKeys,
  loadIgnoredTermDriftKeys,
  notifyTermDriftChanged,
  requestJumpToTermDriftWarning,
  type TermDriftChangedDetail,
} from '../editor/TermDriftExtension';
import { FeatherQuillIcon } from '../icons';
import { useVirtualRows } from '../matrix/useVirtualRows';
import type { StudioFeatureComponentProps } from './featurePanelRegistry';
import { Button, Input, Spinner } from '../ui';
import { IssueStepperBar } from './IssueStepperBar';

type SortColumn = 'citationLabel' | 'measurementInstrument' | 'compatibility';

const COMPAT_ORDER: Record<TermCompatibility, number> = {
  incompatible: 0,
  narrower: 1,
  broader: 2,
  unclear: 3,
  aligned: 4,
};

const COMPAT_STYLE: Record<
  TermCompatibility,
  { bg: string; text: string; border: string }
> = {
  aligned: {
    bg: 'bg-done-tint',
    text: 'text-signal-done',
    border: 'border-done-border',
  },
  narrower: {
    bg: 'bg-warn-tint',
    text: 'text-signal-warn',
    border: 'border-warn-border',
  },
  broader: {
    bg: 'bg-warn-tint',
    text: 'text-signal-warn',
    border: 'border-warn-border',
  },
  incompatible: {
    bg: 'bg-error-tint',
    text: 'text-signal-error',
    border: 'border-error-border',
  },
  unclear: {
    bg: 'bg-recessed',
    text: 'text-ink-secondary',
    border: 'border-hairline',
  },
};

function CompatibilityBadge({ compatibility }: { compatibility: TermCompatibility }) {
  const meta = TERM_COMPATIBILITY_META[compatibility];
  const style = COMPAT_STYLE[compatibility];
  return (
    <span
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[11px] font-medium whitespace-nowrap ${style.bg} ${style.text} ${style.border}`}
      title={meta.description}
    >
      {compatibility === 'aligned' ? (
        <Check className="size-3 shrink-0" aria-hidden="true" />
      ) : compatibility === 'unclear' ? (
        <HelpCircle className="size-3 shrink-0" aria-hidden="true" />
      ) : (
        <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
      )}
      <span>{meta.shortLabel}</span>
    </span>
  );
}

function compareSourceDefs(
  a: TermSourceDefinition,
  b: TermSourceDefinition,
  column: SortColumn,
  dir: 'asc' | 'desc',
): number {
  const factor = dir === 'asc' ? 1 : -1;
  if (column === 'compatibility') {
    const diff = COMPAT_ORDER[a.compatibility] - COMPAT_ORDER[b.compatibility];
    return diff !== 0 ? diff * factor : a.citationLabel.localeCompare(b.citationLabel);
  }
  const sa = String(a[column] ?? '').toLowerCase();
  const sb = String(b[column] ?? '').toLowerCase();
  const cmp = sa.localeCompare(sb);
  return cmp !== 0 ? cmp * factor : a.citationLabel.localeCompare(b.citationLabel);
}

export default function TermDriftPanel({
  session,
  draftMarkdown,
  onClose,
  onOpenLibraryPassage,
  onShowToast,
}: StudioFeatureComponentProps) {
  const [expanded, setExpanded] = useState(false);
  const [termInput, setTermInput] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [updatingCanonicalDocId, setUpdatingCanonicalDocId] = useState<string | null>(null);
  const [deletingTermId, setDeletingTermId] = useState<string | null>(null);
  const [selectedTermId, setSelectedTermId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Canonical manual editor state
  const [editingCanonical, setEditingCanonical] = useState(false);
  const [canonicalDefDraft, setCanonicalDefDraft] = useState('');
  const [canonicalMeasureDraft, setCanonicalMeasureDraft] = useState('');

  // Table filtering, sorting & expanded quote state
  const [tableSearch, setTableSearch] = useState('');
  const [compatFilter, setCompatFilter] = useState<'all' | TermCompatibility>('all');
  const [sortColumn, setSortColumn] = useState<SortColumn>('compatibility');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [expandedQuoteIds, setExpandedQuoteIds] = useState<Record<string, boolean>>({});

  // Warnings state & ignored keys
  const [ignoredKeys, setIgnoredKeys] = useState<string[]>(() =>
    loadIgnoredTermDriftKeys(session.id),
  );
  const [warningFilterTermOnly, setWarningFilterTermOnly] = useState(false);
  const [warningStepIdx, setWarningStepIdx] = useState(0);
  const [serverScanning, setServerScanning] = useState(false);
  const [lastScanMs, setLastScanMs] = useState<number | null>(null);
  const [termsOverride, setTermsOverride] = useState<TrackedTermWithSources[] | null>(null);

  const actionAbortRef = useRef<AbortController | null>(null);
  const activeSessionIdRef = useRef(session.id);

  useEffect(() => {
    activeSessionIdRef.current = session.id;
    actionAbortRef.current?.abort();
    actionAbortRef.current = null;
    setIgnoredKeys(loadIgnoredTermDriftKeys(session.id));
    setTermsOverride(null);
    setSelectedTermId(null);
    setErrorMessage(null);
    setExtracting(false);
    setUpdatingCanonicalDocId(null);
    setDeletingTermId(null);
    setServerScanning(false);
    setLastScanMs(null);
    setCompatFilter('all');
    setTableSearch('');
    setExpandedQuoteIds({});
  }, [session.id]);

  useEffect(() => {
    return () => {
      actionAbortRef.current?.abort();
    };
  }, []);

  const termsQuery = useAbortableQuery<ListTermsResponse>({
    key: `term-drift:${session.id}`,
    enabled: Boolean(session.id),
    fetcher: (signal) => councilClient.listTrackedTerms(session.id, signal),
  });

  // Listen for external term drift changes (e.g. "Ignore for This Sentence" in TipTap popover)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<TermDriftChangedDetail>).detail;
      if (!detail || detail.sessionId !== session.id) return;
      setIgnoredKeys(loadIgnoredTermDriftKeys(session.id));
    };
    window.addEventListener(TERM_DRIFT_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(TERM_DRIFT_CHANGED_EVENT, onChanged);
  }, [session.id]);

  const terms = useMemo<TrackedTermWithSources[]>(() => {
    if (termsOverride !== null) return termsOverride;
    return termsQuery.data?.terms ?? [];
  }, [termsOverride, termsQuery.data?.terms]);

  const suggestedTerms = useMemo(() => {
    const trackedLower = new Set(terms.map((t) => t.term.trim().toLowerCase()));
    return (termsQuery.data?.suggestedTerms ?? []).filter(
      (s) => !trackedLower.has(s.trim().toLowerCase()),
    );
  }, [terms, termsQuery.data?.suggestedTerms]);

  // Keep a valid selected term whenever terms list updates
  useEffect(() => {
    if (terms.length === 0) {
      setSelectedTermId(null);
      return;
    }
    if (!selectedTermId || !terms.some((t) => t.id === selectedTermId)) {
      setSelectedTermId(terms[0].id);
    }
  }, [terms, selectedTermId]);

  const activeTerm = useMemo(
    () => terms.find((t) => t.id === selectedTermId) ?? terms[0] ?? null,
    [terms, selectedTermId],
  );

  // Sync manual canonical editor fields when active term changes
  useEffect(() => {
    if (!activeTerm) {
      setCanonicalDefDraft('');
      setCanonicalMeasureDraft('');
      setEditingCanonical(false);
      return;
    }
    setCanonicalDefDraft(activeTerm.canonicalDefinition);
    setCanonicalMeasureDraft(activeTerm.canonicalMeasure);
    setEditingCanonical(false);
  }, [activeTerm?.id, activeTerm?.canonicalDefinition, activeTerm?.canonicalMeasure]);

  // Debounce draftMarkdown before running deterministic drift scan so rapid typing never stalls TipTap
  const [debouncedDraftMarkdown, setDebouncedDraftMarkdown] = useState(draftMarkdown);

  useEffect(() => {
    setDebouncedDraftMarkdown(draftMarkdown);
    // Reset immediately on session switch without waiting for debounce
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);

  useEffect(() => {
    if (draftMarkdown === debouncedDraftMarkdown) return;
    const timer = window.setTimeout(() => {
      setDebouncedDraftMarkdown(draftMarkdown);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [draftMarkdown, debouncedDraftMarkdown]);

  const flatSourceDefs = useMemo(
    () => terms.flatMap((t) => t.sourceDefinitions),
    [terms],
  );

  // Live deterministic zero-LLM drift scan on debounced draftMarkdown
  const liveWarnings = useMemo<TermDriftWarning[]>(() => {
    if (!debouncedDraftMarkdown.trim() || terms.length === 0) return [];
    return scanDraftForTermDrift(debouncedDraftMarkdown, terms, flatSourceDefs, {
      evidence: session.evidence,
      ignoredSentenceKeys: ignoredKeys,
    });
  }, [debouncedDraftMarkdown, terms, flatSourceDefs, session.evidence, ignoredKeys]);

  const warningCountByTermId = useMemo(() => {
    const map = new Map<string, number>();
    for (const w of liveWarnings) {
      map.set(w.termId, (map.get(w.termId) ?? 0) + 1);
    }
    return map;
  }, [liveWarnings]);

  const visibleWarnings = useMemo(() => {
    if (warningFilterTermOnly && activeTerm) {
      return liveWarnings.filter((w) => w.termId === activeTerm.id);
    }
    return liveWarnings;
  }, [liveWarnings, warningFilterTermOnly, activeTerm]);

  const activeSources = activeTerm?.sourceDefinitions ?? [];

  const compatCounts = useMemo(() => {
    const counts: Record<TermCompatibility, number> = {
      aligned: 0,
      narrower: 0,
      broader: 0,
      incompatible: 0,
      unclear: 0,
    };
    for (const def of activeSources) {
      counts[def.compatibility] += 1;
    }
    return counts;
  }, [activeSources]);

  const filteredSources = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    const list = activeSources.filter((row) => {
      if (compatFilter !== 'all' && row.compatibility !== compatFilter) return false;
      if (!q) return true;
      const haystack = `${row.citationLabel} ${row.definitionText} ${row.measurementInstrument} ${row.quote}`.toLowerCase();
      return haystack.includes(q);
    });
    return [...list].sort((a, b) => compareSourceDefs(a, b, sortColumn, sortDir));
  }, [activeSources, compatFilter, tableSearch, sortColumn, sortDir]);

  const shouldVirtualize = filteredSources.length > 50;
  const virtual = useVirtualRows({
    totalCount: filteredSources.length,
    estimatedRowHeight: 68,
    overscan: 8,
    defaultViewportHeight: 340,
  });

  const visibleSources = useMemo(() => {
    if (!shouldVirtualize) return filteredSources;
    return filteredSources.slice(virtual.startIndex, virtual.endIndex + 1);
  }, [shouldVirtualize, filteredSources, virtual.startIndex, virtual.endIndex]);

  const lockedSource = useMemo(() => {
    if (!activeTerm?.lockedSourceDocId) return null;
    return (
      activeTerm.sourceDefinitions.find((s) => s.docId === activeTerm.lockedSourceDocId) ??
      null
    );
  }, [activeTerm]);

  const upsertTermInLocalState = useCallback((updated: TrackedTermWithSources) => {
    setTermsOverride((prev) => {
      const base = prev ?? termsQuery.data?.terms ?? [];
      const exists = base.some((t) => t.id === updated.id);
      if (exists) {
        return base.map((t) => (t.id === updated.id ? updated : t));
      }
      return [updated, ...base];
    });
  }, [termsQuery.data?.terms]);

  const handleExtractTerm = useCallback(
    async (e?: FormEvent, overrideTerm?: string) => {
      e?.preventDefault();
      const targetTerm = (overrideTerm ?? termInput).trim();
      if (targetTerm.length < 2) {
        setErrorMessage('Enter a construct or term of at least 2 characters.');
        return;
      }

      const targetSessionId = session.id;
      actionAbortRef.current?.abort();
      const ctrl = new AbortController();
      actionAbortRef.current = ctrl;

      setExtracting(true);
      setErrorMessage(null);
      try {
        const res = await councilClient.extractTrackedTerm(
          {
            sessionId: targetSessionId,
            term: targetTerm,
          },
          { signal: ctrl.signal },
        );
        if (ctrl.signal.aborted || activeSessionIdRef.current !== targetSessionId) return;
        upsertTermInLocalState(res.term);
        setSelectedTermId(res.term.id);
        setTermInput('');
        setCompatFilter('all');
        setTableSearch('');
        notifyTermDriftChanged(targetSessionId);
        termsQuery.refetch();
        onShowToast?.(
          `Extracted ${res.term.sourceDefinitions.length} source ${res.term.sourceDefinitions.length === 1 ? 'definition' : 'definitions'} for "${res.term.term}".`,
          2800,
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (activeSessionIdRef.current !== targetSessionId) return;
        setErrorMessage(
          err instanceof Error ? err.message : 'Failed to extract term definitions.',
        );
      } finally {
        if (actionAbortRef.current === ctrl) {
          setExtracting(false);
          actionAbortRef.current = null;
        }
      }
    },
    [termInput, session.id, upsertTermInLocalState, termsQuery, onShowToast],
  );

  const handleUseSourceAsCanonical = useCallback(
    async (source: TermSourceDefinition) => {
      if (!activeTerm) return;
      const definitionText =
        source.definitionText.trim() ||
        source.quote.trim() ||
        `${activeTerm.term} as operationalized by ${source.citationLabel}`;

      const targetSessionId = session.id;
      actionAbortRef.current?.abort();
      const ctrl = new AbortController();
      actionAbortRef.current = ctrl;

      setUpdatingCanonicalDocId(source.docId);
      setErrorMessage(null);
      try {
        const res = await councilClient.updateCanonicalTerm(
          activeTerm.id,
          {
            canonicalDefinition: definitionText,
            canonicalMeasure: source.measurementInstrument,
            lockedSourceDocId: source.docId,
          },
          { signal: ctrl.signal },
        );
        if (ctrl.signal.aborted || activeSessionIdRef.current !== targetSessionId) return;
        upsertTermInLocalState(res.term);
        notifyTermDriftChanged(targetSessionId);
        termsQuery.refetch();
        onShowToast?.(
          `Locked "${activeTerm.term}" to ${source.citationLabel} — reclassified ${res.reclassifiedCount} ${res.reclassifiedCount === 1 ? 'source' : 'sources'}.`,
          3000,
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (activeSessionIdRef.current !== targetSessionId) return;
        setErrorMessage(
          err instanceof Error ? err.message : 'Failed to update canonical definition.',
        );
      } finally {
        if (actionAbortRef.current === ctrl) {
          setUpdatingCanonicalDocId(null);
          actionAbortRef.current = null;
        }
      }
    },
    [activeTerm, session.id, upsertTermInLocalState, termsQuery, onShowToast],
  );

  const handleSaveManualCanonical = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (!activeTerm) return;
      const nextDef = canonicalDefDraft.trim();
      if (!nextDef) {
        setErrorMessage('Canonical definition cannot be empty.');
        return;
      }

      const targetSessionId = session.id;
      actionAbortRef.current?.abort();
      const ctrl = new AbortController();
      actionAbortRef.current = ctrl;

      setUpdatingCanonicalDocId('__manual__');
      setErrorMessage(null);
      try {
        const res = await councilClient.updateCanonicalTerm(
          activeTerm.id,
          {
            canonicalDefinition: nextDef,
            canonicalMeasure: canonicalMeasureDraft.trim(),
            lockedSourceDocId: null,
          },
          { signal: ctrl.signal },
        );
        if (ctrl.signal.aborted || activeSessionIdRef.current !== targetSessionId) return;
        upsertTermInLocalState(res.term);
        setEditingCanonical(false);
        notifyTermDriftChanged(targetSessionId);
        termsQuery.refetch();
        onShowToast?.(
          `Updated canonical definition for "${activeTerm.term}" (${res.reclassifiedCount} sources checked).`,
          2800,
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (activeSessionIdRef.current !== targetSessionId) return;
        setErrorMessage(
          err instanceof Error ? err.message : 'Failed to save canonical definition.',
        );
      } finally {
        if (actionAbortRef.current === ctrl) {
          setUpdatingCanonicalDocId(null);
          actionAbortRef.current = null;
        }
      }
    },
    [
      activeTerm,
      canonicalDefDraft,
      canonicalMeasureDraft,
      session.id,
      upsertTermInLocalState,
      termsQuery,
      onShowToast,
    ],
  );

  const handleDeleteTerm = useCallback(
    async (term: TrackedTermWithSources) => {
      const targetSessionId = session.id;
      setDeletingTermId(term.id);
      setErrorMessage(null);
      try {
        await councilClient.deleteTrackedTerm(term.id);
        if (activeSessionIdRef.current !== targetSessionId) return;
        setTermsOverride((prev) => {
          const base = prev ?? termsQuery.data?.terms ?? [];
          return base.filter((t) => t.id !== term.id);
        });
        if (selectedTermId === term.id) {
          setSelectedTermId(null);
        }
        notifyTermDriftChanged(targetSessionId);
        termsQuery.refetch();
        onShowToast?.(`Removed tracked construct "${term.term}".`, 2400);
      } catch (err) {
        if (activeSessionIdRef.current !== targetSessionId) return;
        setErrorMessage(
          err instanceof Error ? err.message : 'Failed to delete tracked construct.',
        );
      } finally {
        if (activeSessionIdRef.current === targetSessionId) {
          setDeletingTermId(null);
        }
      }
    },
    [selectedTermId, session.id, termsQuery, onShowToast],
  );

  const handleRescanServer = useCallback(async () => {
    if (!session.id || terms.length === 0) return;
    const targetSessionId = session.id;
    actionAbortRef.current?.abort();
    const ctrl = new AbortController();
    actionAbortRef.current = ctrl;

    setServerScanning(true);
    setErrorMessage(null);
    try {
      const res = await councilClient.scanDraftForTermDrift(
        targetSessionId,
        {
          draftMarkdown,
          ignoredSentenceKeys: ignoredKeys,
        },
        { signal: ctrl.signal },
      );
      if (ctrl.signal.aborted || activeSessionIdRef.current !== targetSessionId) return;
      setLastScanMs(res.scanDurationMs);
      notifyTermDriftChanged(targetSessionId);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (activeSessionIdRef.current !== targetSessionId) return;
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to scan draft for construct drift.',
      );
    } finally {
      if (actionAbortRef.current === ctrl) {
        setServerScanning(false);
        actionAbortRef.current = null;
      }
    }
  }, [session.id, terms.length, draftMarkdown, ignoredKeys]);

  const handleOpenSourcePdf = useCallback(
    (docId: string, citationLabel: string, quote: string, page: number | null) => {
      if (!onOpenLibraryPassage) return;
      onOpenLibraryPassage({
        docId,
        page: page ?? undefined,
        text: quote || undefined,
        title: citationLabel,
      });
    },
    [onOpenLibraryPassage],
  );

  const handleIgnoreWarning = useCallback(
    (warning: TermDriftWarning) => {
      const next = addIgnoredTermDriftKey(session.id, warning.sentenceKey);
      setIgnoredKeys(next);
      onShowToast?.(`Ignored drift warning for "${warning.term}" in this sentence.`, 2400);
    },
    [session.id, onShowToast],
  );

  const handleRestoreIgnored = useCallback(() => {
    clearIgnoredTermDriftKeys(session.id);
    setIgnoredKeys([]);
    onShowToast?.('Restored ignored construct drift warnings.', 2400);
  }, [session.id, onShowToast]);

  const toggleSort = useCallback((column: SortColumn) => {
    setSortColumn((prev) => {
      if (prev === column) {
        setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
        return prev;
      }
      setSortDir('asc');
      return column;
    });
  }, []);

  const renderSortIcon = (col: SortColumn) => {
    if (sortColumn !== col) return null;
    return sortDir === 'asc' ? (
      <ArrowUp className="size-3 inline-block ml-0.5 text-ink" aria-hidden="true" />
    ) : (
      <ArrowDown className="size-3 inline-block ml-0.5 text-ink" aria-hidden="true" />
    );
  };

  return (
    <aside
      data-testid="term-drift-panel"
      aria-label="Construct and Definition Consistency Guard"
      className={`absolute inset-y-0 right-0 ${
        expanded ? 'w-[min(1080px,100%)]' : 'w-[min(860px,100%)]'
      } max-w-full min-w-0 h-full border-l border-hairline bg-surface shadow-[var(--shadow-popover)] flex flex-col z-30`}
    >
      {/* Top Drawer Bar */}
      <header className="h-11 px-4 border-b border-hairline bg-desk shrink-0 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <FeatherQuillIcon className="size-4 text-ink shrink-0" aria-hidden="true" />
          <h2 className="text-[13px] font-semibold text-ink truncate">
            Same Word, Different Meaning
          </h2>
          <span
            data-testid="term-drift-warning-counter"
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[11px] font-medium tabular-nums shrink-0 ${
              liveWarnings.length > 0
                ? 'bg-warn-tint text-signal-warn border-warn-border'
                : 'bg-recessed text-ink-muted border-hairline'
            }`}
          >
            {liveWarnings.length > 0 ? (
              <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
            ) : (
              <Check className="size-3 shrink-0" aria-hidden="true" />
            )}
            <span>
              {liveWarnings.length}{' '}
              {liveWarnings.length === 1 ? 'drift warning' : 'drift warnings'}
            </span>
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {terms.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => void handleRescanServer()}
              disabled={serverScanning}
              aria-label="Rescan draft for construct drift"
              title={
                lastScanMs !== null
                  ? `Rescan draft (last scan ${lastScanMs.toFixed(1)} ms)`
                  : 'Rescan draft for construct drift'
              }
            >
              <RefreshCw
                className={`size-3.5 ${serverScanning ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </Button>
          )}

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => setExpanded((v) => !v)}
            aria-label={expanded ? 'Collapse terms drawer' : 'Expand terms drawer'}
            title={expanded ? 'Compact width' : 'Wide view'}
          >
            {expanded ? (
              <Minimize2 className="size-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="size-3.5" aria-hidden="true" />
            )}
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onClose}
            aria-label="Close construct consistency drawer"
            title="Close (Alt+T)"
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </header>

      {/* Scrollable Body */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5 space-y-4">
        {/* Track / Extract Construct Form */}
        <section className="rounded-lg border border-hairline bg-desk p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="term-drift-input"
              className="text-xs font-medium text-ink"
            >
              Track a construct or technical term across your sources
            </label>
            <span className="text-[11px] text-ink-muted tabular-nums">
              {terms.length} tracked
              {activeSources.length > 0
                ? ` · ${activeSources.length} matched ${activeSources.length === 1 ? 'source' : 'sources'}`
                : session.evidence.length > 0
                  ? ` · ${session.evidence.length} session ${session.evidence.length === 1 ? 'source' : 'sources'}`
                  : ''}
            </span>
          </div>

          <form onSubmit={(e) => void handleExtractTerm(e)} className="flex items-center gap-2">
            <Input
              id="term-drift-input"
              data-testid="term-drift-input"
              value={termInput}
              onChange={(e) => setTermInput(e.target.value)}
              placeholder="e.g., resilience, cognitive load, burnout, adherence…"
              disabled={extracting}
              className="h-8 text-xs flex-1 min-w-0 bg-surface"
            />
            <Button
              type="submit"
              variant="default"
              size="sm"
              data-testid="term-drift-extract-btn"
              disabled={extracting || termInput.trim().length < 2}
              className="h-8 px-3 text-xs shrink-0 whitespace-nowrap"
            >
              {extracting ? (
                <>
                  <Spinner className="size-3 mr-1.5" />
                  <span>Extracting…</span>
                </>
              ) : (
                <span>Extract Definitions</span>
              )}
            </Button>
          </form>

          {suggestedTerms.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
              <span className="text-[11px] text-ink-muted">Suggested from draft:</span>
              {suggestedTerms.slice(0, 6).map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  disabled={extracting}
                  onClick={() => void handleExtractTerm(undefined, suggestion)}
                  className="px-2 py-0.5 rounded border border-hairline bg-surface hover:border-hairline-strong hover:text-ink text-[11px] text-ink-secondary transition-colors"
                >
                  + {suggestion}
                </button>
              ))}
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="rounded-md border border-error-border bg-error-tint px-2.5 py-1.5 text-xs text-signal-error flex items-center justify-between gap-2"
            >
              <span>{errorMessage}</span>
              <button
                type="button"
                onClick={() => setErrorMessage(null)}
                aria-label="Dismiss error"
                className="text-signal-error/80 hover:text-signal-error"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </section>

        {/* Loading State */}
        {termsQuery.isLoading && terms.length === 0 && (
          <div className="py-12 flex flex-col items-center justify-center gap-2 text-xs text-ink-muted">
            <Spinner className="size-4" />
            <span>Loading tracked constructs…</span>
          </div>
        )}

        {/* Empty State */}
        {!termsQuery.isLoading && terms.length === 0 && (
          <div className="rounded-lg border border-dashed border-hairline bg-desk/60 px-6 py-10 text-center space-y-2">
            <FeatherQuillIcon className="size-6 text-ink-muted mx-auto" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-ink">
              No constructs tracked in this manuscript yet
            </h3>
            <p className="text-xs text-ink-muted max-w-md mx-auto leading-relaxed">
              Enter a core term above to pull every cited paper&apos;s explicit definition and
              measurement scale side-by-side. Lock your canonical definition to flag silent
              construct drift inline in your draft.
            </p>
          </div>
        )}

        {/* Tracked Term List Strip */}
        {terms.length > 0 && (
          <section className="space-y-3">
            <div
              role="tablist"
              aria-label="Tracked constructs"
              className="flex items-center gap-1.5 flex-wrap"
            >
              {terms.map((item) => {
                const isSelected = activeTerm?.id === item.id;
                const warnCount = warningCountByTermId.get(item.id) ?? 0;
                const isDeleting = deletingTermId === item.id;
                return (
                  <div
                    key={item.id}
                    className={`inline-flex items-center rounded-md border text-xs transition-colors ${
                      isSelected
                        ? 'border-ink bg-desk text-ink font-medium'
                        : 'border-hairline bg-surface text-ink-secondary hover:border-hairline-strong hover:text-ink'
                    }`}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isSelected}
                      data-testid={`tracked-term-tab-${item.id}`}
                      onClick={() => setSelectedTermId(item.id)}
                      className="px-2.5 py-1.5 flex items-center gap-1.5"
                    >
                      <span>{item.term}</span>
                      <span className="text-[10.5px] font-mono tabular-nums text-ink-muted">
                        ({item.sourceDefinitions.length})
                      </span>
                      {warnCount > 0 && (
                        <span
                          className="inline-flex items-center gap-0.5 text-[10.5px] font-mono tabular-nums text-signal-warn"
                          title={`${warnCount} draft drift ${warnCount === 1 ? 'warning' : 'warnings'}`}
                        >
                          <AlertTriangle className="size-3" aria-hidden="true" />
                          {warnCount}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => void handleDeleteTerm(item)}
                      aria-label={`Remove tracked construct ${item.term}`}
                      title={`Delete "${item.term}"`}
                      className="pr-2 pl-1 py-1.5 text-ink-muted hover:text-signal-error transition-colors"
                    >
                      <Trash2 className="size-3" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Active Term Details */}
            {activeTerm && (
              <>
                {/* Canonical Definition Card */}
                <div
                  data-testid="term-canonical-card"
                  className="rounded-lg border border-hairline bg-desk p-3.5 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-semibold text-ink">
                          Your Canonical Definition · &ldquo;{activeTerm.term}&rdquo;
                        </span>
                        {lockedSource && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-signal-done font-medium">
                            <Lock className="size-3 shrink-0" aria-hidden="true" />
                            <span>Locked to {lockedSource.citationLabel}</span>
                          </span>
                        )}
                      </div>
                      {activeTerm.canonicalMeasure && !editingCanonical && (
                        <p className="text-[11px] text-ink-muted">
                          Canonical measure:{' '}
                          <span className="font-mono text-ink">
                            {activeTerm.canonicalMeasure}
                          </span>
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setEditingCanonical((v) => !v)}
                        className="gap-1 text-xs"
                      >
                        <Edit3 className="size-3" aria-hidden="true" />
                        <span>{editingCanonical ? 'Cancel' : 'Edit'}</span>
                      </Button>
                    </div>
                  </div>

                  {!editingCanonical ? (
                    <p
                      data-testid="canonical-definition-text"
                      className="text-xs text-ink-secondary leading-relaxed"
                    >
                      {activeTerm.canonicalDefinition || (
                        <span className="text-ink-muted italic">
                          No canonical definition locked yet. Click &ldquo;Use as My
                          Definition&rdquo; on any source row below or click Edit to write
                          your own.
                        </span>
                      )}
                    </p>
                  ) : (
                    <form onSubmit={(e) => void handleSaveManualCanonical(e)} className="space-y-2">
                      <div>
                        <label
                          htmlFor="canonical-def-textarea"
                          className="block text-[11px] font-medium text-ink-muted mb-1"
                        >
                          Canonical definition
                        </label>
                        <textarea
                          id="canonical-def-textarea"
                          rows={2}
                          value={canonicalDefDraft}
                          onChange={(e) => setCanonicalDefDraft(e.target.value)}
                          placeholder="Define the exact construct scope used in your paper…"
                          className="w-full rounded-md border border-hairline bg-surface px-2.5 py-1.5 text-xs text-ink focus:outline-none focus:ring-2 focus:ring-accent"
                        />
                      </div>
                      <div className="flex items-end gap-2">
                        <div className="flex-1 min-w-0">
                          <label
                            htmlFor="canonical-measure-input"
                            className="block text-[11px] font-medium text-ink-muted mb-1"
                          >
                            Measurement scale / instrument (optional)
                          </label>
                          <Input
                            id="canonical-measure-input"
                            value={canonicalMeasureDraft}
                            onChange={(e) => setCanonicalMeasureDraft(e.target.value)}
                            placeholder="e.g., CD-RISC-25, BRS, PHQ-9"
                            className="h-8 text-xs bg-surface"
                          />
                        </div>
                        <Button
                          type="submit"
                          variant="default"
                          size="sm"
                          disabled={
                            updatingCanonicalDocId !== null || !canonicalDefDraft.trim()
                          }
                          className="h-8 px-3 text-xs shrink-0"
                        >
                          {updatingCanonicalDocId === '__manual__' ? (
                            <>
                              <Spinner className="size-3 mr-1.5" />
                              <span>Reclassifying…</span>
                            </>
                          ) : (
                            <span>Lock &amp; Reclassify</span>
                          )}
                        </Button>
                      </div>
                    </form>
                  )}
                </div>

                {/* Source Definition Comparison Table */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <h3 className="text-xs font-semibold text-ink">
                        Source Definition Comparison
                      </h3>
                      <span className="text-[11px] text-ink-muted tabular-nums">
                        {filteredSources.length} of {activeSources.length} sources
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => setCompatFilter('all')}
                        className={`px-2 py-0.5 rounded text-[11px] border transition-colors ${
                          compatFilter === 'all'
                            ? 'border-ink bg-desk text-ink font-medium'
                            : 'border-hairline bg-surface text-ink-muted hover:text-ink'
                        }`}
                      >
                        All ({activeSources.length})
                      </button>
                      {TERM_COMPATIBILITIES.map((c) => {
                        const count = compatCounts[c];
                        if (count === 0) return null;
                        return (
                          <button
                            key={c}
                            type="button"
                            onClick={() => setCompatFilter(c)}
                            className={`px-2 py-0.5 rounded text-[11px] border tabular-nums transition-colors ${
                              compatFilter === c
                                ? 'border-ink bg-desk text-ink font-medium'
                                : 'border-hairline bg-surface text-ink-muted hover:text-ink'
                            }`}
                          >
                            {TERM_COMPATIBILITY_META[c].shortLabel} ({count})
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {activeSources.length > 5 && (
                    <div className="relative">
                      <Search
                        className="size-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                        aria-hidden="true"
                      />
                      <Input
                        value={tableSearch}
                        onChange={(e) => setTableSearch(e.target.value)}
                        placeholder="Filter sources by author, definition, or measurement scale…"
                        className="h-7 pl-8 text-xs bg-surface"
                      />
                    </div>
                  )}

                  {activeSources.length === 0 ? (
                    <div className="rounded-lg border border-hairline bg-desk/50 p-4 text-xs text-ink-muted text-center">
                      No session sources or vault passages mentioned &ldquo;{activeTerm.term}&rdquo;
                      yet. Attach papers in Library or Evidence, then re-extract.
                    </div>
                  ) : (
                    <div
                      ref={shouldVirtualize ? virtual.containerRef : undefined}
                      onScroll={shouldVirtualize ? virtual.onScroll : undefined}
                      className={`rounded-lg border border-hairline overflow-x-auto ${
                        shouldVirtualize ? 'max-h-[380px] overflow-y-auto' : ''
                      }`}
                    >
                      <table
                        data-testid="term-comparison-table"
                        className="w-full border-collapse text-left text-xs"
                      >
                        <thead className="bg-desk border-b border-hairline sticky top-0 z-10">
                          <tr>
                            <th className="py-2 px-3 font-medium text-ink-muted w-[22%] whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => toggleSort('citationLabel')}
                                className="hover:text-ink transition-colors"
                              >
                                Source{renderSortIcon('citationLabel')}
                              </button>
                            </th>
                            <th className="py-2 px-3 font-medium text-ink-muted w-[36%]">
                              Definition
                            </th>
                            <th className="py-2 px-3 font-medium text-ink-muted w-[20%] whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => toggleSort('measurementInstrument')}
                                className="hover:text-ink transition-colors"
                              >
                                Measurement Scale{renderSortIcon('measurementInstrument')}
                              </button>
                            </th>
                            <th className="py-2 px-3 font-medium text-ink-muted w-[22%] whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => toggleSort('compatibility')}
                                className="hover:text-ink transition-colors"
                              >
                                Compatibility{renderSortIcon('compatibility')}
                              </button>
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-hairline bg-surface">
                          {shouldVirtualize && virtual.topSpacerHeight > 0 && (
                            <tr aria-hidden="true">
                              <td colSpan={4} style={{ height: virtual.topSpacerHeight }} />
                            </tr>
                          )}

                          {visibleSources.map((source) => {
                            const isLocked = activeTerm.lockedSourceDocId === source.docId;
                            const isSavingThis = updatingCanonicalDocId === source.docId;
                            const quoteOpen = Boolean(expandedQuoteIds[source.id]);

                            return (
                              <tr
                                key={source.id}
                                data-testid={`term-source-row-${source.docId}`}
                                className="align-top hover:bg-desk/50 transition-colors"
                              >
                                <td className="py-2.5 px-3">
                                  <div className="space-y-1">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleOpenSourcePdf(
                                          source.docId,
                                          source.citationLabel,
                                          source.quote,
                                          source.page,
                                        )
                                      }
                                      className="text-left font-medium text-ink hover:text-accent transition-colors leading-snug line-clamp-3"
                                      title={`${source.citationLabel} — open source passage`}
                                    >
                                      {source.citationLabel}
                                    </button>
                                    {source.page !== null && (
                                      <div className="text-[10.5px] font-mono tabular-nums text-ink-muted">
                                        p. {source.page}
                                      </div>
                                    )}
                                  </div>
                                </td>

                                <td className="py-2.5 px-3 space-y-1">
                                  <p className="text-xs text-ink-secondary leading-relaxed">
                                    {source.definitionText || (
                                      <span className="text-ink-muted italic">
                                        No explicit definition stated.
                                      </span>
                                    )}
                                  </p>
                                  {source.quote && (
                                    <div>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setExpandedQuoteIds((prev) => ({
                                            ...prev,
                                            [source.id]: !prev[source.id],
                                          }))
                                        }
                                        className="text-[10.5px] text-ink-muted hover:text-ink underline decoration-dotted"
                                      >
                                        {quoteOpen ? 'Hide verbatim quote' : 'Show verbatim quote'}
                                      </button>
                                      {quoteOpen && (
                                        <blockquote className="mt-1 pl-2 border-l border-hairline-strong text-[11px] text-ink-muted italic leading-relaxed">
                                          &ldquo;{source.quote}&rdquo;
                                        </blockquote>
                                      )}
                                    </div>
                                  )}
                                </td>

                                <td className="py-2.5 px-3">
                                  {source.measurementInstrument ? (
                                    <span className="font-mono text-[11px] text-ink break-words leading-snug block">
                                      {source.measurementInstrument}
                                    </span>
                                  ) : (
                                    <span className="text-[11px] text-ink-muted">—</span>
                                  )}
                                </td>

                                <td className="py-2.5 px-3">
                                  <div className="flex flex-col items-start gap-2">
                                    <CompatibilityBadge compatibility={source.compatibility} />
                                    {isLocked ? (
                                      <span
                                        data-testid={`locked-definition-${source.docId}`}
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-done-border bg-done-tint text-[11px] font-medium text-signal-done whitespace-nowrap"
                                      >
                                        <Lock className="size-3 shrink-0" aria-hidden="true" />
                                        <span>My Definition</span>
                                      </span>
                                    ) : (
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="xs"
                                        data-testid={`use-as-definition-${source.docId}`}
                                        disabled={updatingCanonicalDocId !== null}
                                        onClick={() => void handleUseSourceAsCanonical(source)}
                                        className="whitespace-nowrap text-[11px] h-6 px-2"
                                      >
                                        {isSavingThis ? (
                                          <>
                                            <Spinner className="size-3 mr-1" />
                                            <span>Locking…</span>
                                          </>
                                        ) : (
                                          <span>Use as My Definition</span>
                                        )}
                                      </Button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}

                          {shouldVirtualize && virtual.bottomSpacerHeight > 0 && (
                            <tr aria-hidden="true">
                              <td colSpan={4} style={{ height: virtual.bottomSpacerHeight }} />
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            )}
          </section>
        )}

        {/* Live Draft Drift Warnings Section */}
        {terms.length > 0 && (
          <section
            data-testid="term-drift-warnings-section"
            className="space-y-2 pt-2 border-t border-hairline"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-semibold text-ink">
                  Draft Drift Warnings
                </h3>
                <span className="text-[11px] text-ink-muted tabular-nums">
                  {visibleWarnings.length}{' '}
                  {visibleWarnings.length === 1 ? 'sentence' : 'sentences'} flagged
                </span>
              </div>

              <div className="flex items-center gap-2">
                {activeTerm && terms.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setWarningFilterTermOnly((v) => !v)}
                    className="text-[11px] text-ink-muted hover:text-ink underline decoration-dotted"
                  >
                    {warningFilterTermOnly
                      ? 'Show all terms'
                      : `Filter to "${activeTerm.term}"`}
                  </button>
                )}
                {ignoredKeys.length > 0 && (
                  <button
                    type="button"
                    data-testid="term-drift-restore-ignored-btn"
                    onClick={handleRestoreIgnored}
                    className="inline-flex items-center gap-1 text-[11px] text-ink-muted hover:text-ink"
                  >
                    <RotateCcw className="size-3" aria-hidden="true" />
                    <span>Restore {ignoredKeys.length} ignored</span>
                  </button>
                )}
              </div>
            </div>

            {visibleWarnings.length === 0 ? (
              <div className="rounded-lg border border-hairline bg-desk/50 px-3.5 py-3 flex items-center gap-2 text-xs text-ink-muted">
                <Check className="size-3.5 text-signal-done shrink-0" aria-hidden="true" />
                <span>
                  No construct drift detected in the current draft. Citations aligned with
                  your canonical definition produce zero warnings.
                </span>
              </div>
            ) : (
              <div className="space-y-2">
                <IssueStepperBar
                  total={visibleWarnings.length}
                  currentIndex={warningStepIdx}
                  label="Drift"
                  onStep={(idx) => {
                    setWarningStepIdx(idx);
                    const w = visibleWarnings[idx];
                    if (w) requestJumpToTermDriftWarning(session.id, w.id);
                  }}
                />
                <ul className="space-y-2">
                  {visibleWarnings.map((warning) => (
                  <li
                    key={warning.id}
                    data-testid={`term-drift-warning-item-${warning.id}`}
                    className="rounded-lg border border-hairline bg-desk p-3 space-y-2 hover:border-hairline-strong transition-colors"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <CompatibilityBadge compatibility={warning.compatibility} />
                        <span className="font-mono text-[11px] text-ink font-medium">
                          &ldquo;{warning.matchedTermText}&rdquo;
                        </span>
                        <span className="text-[11px] text-ink-muted">
                          with{' '}
                          <span className="text-ink font-medium">
                            {warning.citationLabel}
                          </span>{' '}
                          <span className="font-mono">{warning.citationToken}</span>
                        </span>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          data-testid={`jump-warning-${warning.id}`}
                          onClick={() =>
                            requestJumpToTermDriftWarning(session.id, warning.id)
                          }
                          className="gap-1 text-[11px] whitespace-nowrap"
                        >
                          <Navigation className="size-3" aria-hidden="true" />
                          <span>Jump</span>
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          onClick={() =>
                            handleOpenSourcePdf(
                              warning.docId,
                              warning.citationLabel,
                              warning.sourceQuote,
                              warning.sourcePage,
                            )
                          }
                          aria-label={`Open source ${warning.citationLabel}`}
                          title="Open Source PDF"
                        >
                          <BookOpen className="size-3.5" aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => handleIgnoreWarning(warning)}
                          aria-label="Ignore warning for this sentence"
                          title="Ignore for This Sentence"
                        >
                          <EyeOff className="size-3.5" aria-hidden="true" />
                        </Button>
                      </div>
                    </div>

                    <p className="text-xs text-ink-secondary leading-relaxed line-clamp-2">
                      &ldquo;{warning.sentenceText}&rdquo;
                    </p>

                    {(warning.canonicalMeasure || warning.sourceMeasure) && (
                      <div className="flex items-center gap-3 flex-wrap text-[11px] text-ink-muted pt-0.5">
                        {warning.canonicalMeasure && (
                          <span>
                            Yours:{' '}
                            <span className="font-mono text-ink">
                              {warning.canonicalMeasure}
                            </span>
                          </span>
                        )}
                        {warning.sourceMeasure && (
                          <span>
                            Cited:{' '}
                            <span className="font-mono text-signal-warn">
                              {warning.sourceMeasure}
                            </span>
                          </span>
                        )}
                      </div>
                    )}
                  </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}
      </div>
    </aside>
  );
}
