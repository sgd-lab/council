import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import type {
  CitationCheck,
  ClaimReviewDecision,
  CslStyleId,
  EvidenceRecord,
  ProjectWithChaptersRecord,
  ReportProvenanceResponse,
  SentenceProvenanceRecord,
} from '../council/types';
import type { DocumentStarterTemplate } from '../council/documentTemplates';
import { buildCitationStatusMaps } from '../council/citationStatus';
import { registerCustomCslStyles } from '../council/cslFormatter';
import { countMarkdownWords } from '../council/protocol';
import {
  buildReportToc,
  moveOutlineSectionInMarkdown,
  type TocNode,
} from '../council/reportToc';
import { stripManuscriptReferences } from '../council/referenceVisibility';
import { councilClient } from '../council/client';
import { resolveOutlineDisplayMode } from '../design/editorialLayoutHelpers';
import { RevisionHistoryDrawer } from './RevisionHistoryDrawer';
import { ReportCommentsDrawer } from './studio/ReportCommentsDrawer';
import type { ReportExcerptActionMode, ReportExcerptPayload } from './RichReportEditor';
import { WorkspaceViewFallback } from './app/WorkspaceViewFallback';

const ExtractionMatrixPanel = lazy(() =>
  import('./ExtractionMatrixPanel').then((m) => ({ default: m.ExtractionMatrixPanel })),
);
const StormRoundtablePanel = lazy(() =>
  import('./StormRoundtablePanel').then((m) => ({ default: m.StormRoundtablePanel })),
);
const CustomCslStylesDrawer = lazy(() =>
  import('./studio/CustomCslStylesDrawer').then((m) => ({ default: m.CustomCslStylesDrawer })),
);
import {
  buildCitedEvidenceList,
  buildMatrixMarkdownForSlash,
  formatUpdatedDateLabel,
  isOrchestrationRunning,
  triggerDownloadUrl,
  type ExportFormatKind,
  type ReportFontStyle,
  type ReportStudioViewProps,
  type ReportSurfaceMode,
  type ReportTextScale,
  type ReportWidthMeasure,
  type RightPaneLayoutSize,
} from './studio/studioTypes';
import { useStudioDraftState } from './studio/useStudioDraftState';
import { StudioReadingModeBar } from './studio/StudioReadingModeBar';
import { FocusWritingBar } from './studio/FocusWritingBar';
import { StudioFindReplaceBar } from './studio/StudioFindReplaceBar';
import { StudioToolbar } from './studio/StudioToolbar';
import { StudioBanners } from './studio/StudioBanners';
import { StudioRunningPlaceholder } from './studio/StudioRunningPlaceholder';
import { StudioOutlineSidebar } from './studio/StudioOutlineSidebar';
import { StudioDocumentHost } from './studio/StudioDocumentHost';
import { StudioMarkdownSourceEditor } from './studio/StudioMarkdownSourceEditor';
import { StudioEvidenceDossierDrawer } from './studio/StudioEvidenceDossierDrawer';
import { ClaimProvenanceDrawer } from './studio/ClaimProvenanceDrawer';
import { StudioFeatureHost } from './studio/StudioFeatureHost';
import {
  notifyProjectsChanged,
  OPEN_REVISION_HISTORY_EVENT,
  useStudioFeatureOpenRequests,
  type OpenRevisionHistoryDetail,
  type OpenStudioFeatureDetail,
} from './studio/featurePanelRegistry';
import {
  filterProvenanceClaims,
  type ReviewerFilterKind,
} from './studio/ReviewerModeSurface';

export type {
  ReportExcerptActionMode,
  ReportExcerptPayload,
  ReportSurfaceMode,
  ReportFontStyle,
  ReportTextScale,
  ReportWidthMeasure,
  RightPaneLayoutSize,
};

interface StudioScrollChannel {
  readProgress: number;
  activeHeadingId: string | null;
  progressListeners: Set<(progress: number) => void>;
  outlineListeners: Set<() => void>;
}

const StudioReadProgressBar = memo(function StudioReadProgressBar({
  channel,
  visible,
  mode,
}: {
  channel: StudioScrollChannel;
  visible: boolean;
  mode: 'reading' | 'toolbar';
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const syncDom = (progress: number) => {
      const container = containerRef.current;
      const fill = fillRef.current;
      if (!container || !fill) return;
      const show = visible && progress > 0.5;
      container.style.opacity = show ? '1' : '0';
      fill.style.width = `${progress}%`;
    };
    syncDom(channel.readProgress);
    channel.progressListeners.add(syncDom);
    return () => {
      channel.progressListeners.delete(syncDom);
    };
  }, [channel, visible]);

  if (!visible) return null;

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      data-testid="report-reading-progress"
      style={{ opacity: channel.readProgress > 0.5 ? 1 : 0 }}
      className={
        mode === 'reading'
          ? 'print-hide pointer-events-none fixed top-0 left-0 right-0 h-[2px] z-40 bg-transparent overflow-hidden'
          : 'print-hide pointer-events-none absolute left-0 right-0 top-10 -mt-[2px] h-[2px] z-40 bg-transparent overflow-hidden'
      }
    >
      <div
        ref={fillRef}
        className="h-full bg-accent transition-[width] duration-75"
        style={{ width: `${channel.readProgress}%` }}
      />
    </div>
  );
});

const ScrollAwareOutlineSidebar = memo(function ScrollAwareOutlineSidebar({
  channel,
  visible,
  isOverlayMode,
  tree,
  flatNodes,
  wordCount,
  readMinutes,
  onJumpToNode,
  onReorderSection,
  onClose,
}: {
  channel: StudioScrollChannel;
  visible: boolean;
  isOverlayMode?: boolean;
  tree: TocNode[];
  flatNodes: TocNode[];
  wordCount: number;
  readMinutes: number;
  onJumpToNode: (node: TocNode) => void;
  onReorderSection?: (sourceId: string, targetId: string, position: 'before' | 'after') => void;
  onClose: () => void;
}) {
  const [snapshot, setSnapshot] = useState<{ readProgress: number; activeHeadingId: string | null }>(() => ({
    readProgress: Math.round(channel.readProgress),
    activeHeadingId: channel.activeHeadingId,
  }));

  useEffect(() => {
    if (!visible) return;
    const sync = () => {
      const rounded = Math.round(channel.readProgress);
      const heading = channel.activeHeadingId;
      setSnapshot((prev) =>
        prev.readProgress === rounded && prev.activeHeadingId === heading
          ? prev
          : { readProgress: rounded, activeHeadingId: heading },
      );
    };
    sync();
    channel.outlineListeners.add(sync);
    return () => {
      channel.outlineListeners.delete(sync);
    };
  }, [channel, visible]);

  return (
    <StudioOutlineSidebar
      visible={visible}
      isOverlayMode={isOverlayMode}
      tree={tree}
      flatNodes={flatNodes}
      activeHeadingId={snapshot.activeHeadingId}
      readProgress={snapshot.readProgress}
      wordCount={wordCount}
      readMinutes={readMinutes}
      onJumpToNode={onJumpToNode}
      onReorderSection={onReorderSection}
      onClose={onClose}
    />
  );
});

export const ReportStudioView = memo(function ReportStudioView({
  session,
  models = [],
  scopedDocIds,
  layoutSize,
  onChangeLayoutSize,
  onSaveReport,
  onSessionUpdated,
  surfaceMode: controlledSurfaceMode,
  onChangeSurfaceMode,
  activeRightPanelTab = 'report',
  onSelectRightPanelTab,
  hasPdfDoc = false,
  theme,
  onChangeTheme,
  readingMode: controlledReadingMode,
  onChangeReadingMode,
  onRunCitationAudit,
  auditBusy,
  onOpenOverview,
  onOpenProtocol,
  onOpenLibraryPassage,
  onAskChatWithExcerpt,
  pendingChatAction,
  onConsumePendingChatAction,
  openExportMenuSignal,
  summaries,
  onSelectSession,
  libraryDocuments,
  onOpenImportManuscript,
  onOpenWholeThesisExport,
  onOpenPdfBesideDraft,
  besideDraftOpen = false,
  onClosePdfBesideDraft,
}: ReportStudioViewProps) {
  const [localSurfaceMode, setLocalSurfaceMode] = useState<ReportSurfaceMode>('document');
  const [localReadingMode, setLocalReadingMode] = useState(false);

  const surfaceMode = controlledSurfaceMode ?? localSurfaceMode;
  const setSurfaceMode = useCallback(
    (next: ReportSurfaceMode) => {
      if (onChangeSurfaceMode) onChangeSurfaceMode(next);
      else setLocalSurfaceMode(next);
    },
    [onChangeSurfaceMode],
  );

  const readingMode = controlledReadingMode ?? localReadingMode;
  const setReadingMode = useCallback(
    (next: boolean) => {
      if (onChangeReadingMode) onChangeReadingMode(next);
      else setLocalReadingMode(next);
    },
    [onChangeReadingMode],
  );

  const [fontStyle, setFontStyle] = useState<ReportFontStyle>('serif');
  const [textScale, setTextScale] = useState<ReportTextScale>('standard');
  const [widthMeasure, setWidthMeasure] = useState<ReportWidthMeasure>('focused');
  const [showOutline, setShowOutline] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      const saved = window.localStorage.getItem('council-report-toc-open');
      if (saved === 'true') return true;
      if (saved === 'false') return false;
    } catch {
      // ignore storage errors
    }
    return false;
  });
  const [pinnedFormatBar, setPinnedFormatBar] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem('council-studio-pinned-format-bar') === 'true';
    } catch {
      return false;
    }
  });
  const studioRootRef = useRef<HTMLDivElement>(null);
  const [studioContainerWidth, setStudioContainerWidth] = useState<number>(1024);

  useEffect(() => {
    const el = studioRootRef.current;
    if (!el) return;
    const syncWidth = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setStudioContainerWidth(w);
    };
    syncWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          setStudioContainerWidth(entry.contentRect.width);
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const togglePinnedFormatBar = useCallback(() => {
    setPinnedFormatBar((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('council-studio-pinned-format-bar', String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 't') {
        const target = e.target as HTMLElement | null;
        if (target?.closest('[role="dialog"]')) return;
        e.preventDefault();
        togglePinnedFormatBar();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePinnedFormatBar]);

  const outlineDisplayMode = resolveOutlineDisplayMode(studioContainerWidth, readingMode);
  const [readingOutlineOpen, setReadingOutlineOpen] = useState(false);
  const [focusWritingMode, setFocusWritingMode] = useState(false);
  const [findReplaceOpen, setFindReplaceOpen] = useState(false);
  const [findReplaceShowReplace, setFindReplaceShowReplace] = useState(false);
  const [showCustomCslDrawer, setShowCustomCslDrawer] = useState(false);
  const [cslStylesVersion, setCslStylesVersion] = useState(0);
  const [wordGoal, setWordGoal] = useState(0);
  const [activeProject, setActiveProject] = useState<ProjectWithChaptersRecord | null>(null);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showStyleSection, setShowStyleSection] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [exportIncludeReferences, setExportIncludeReferences] = useState(false);
  const [exportIncludeComments, setExportIncludeComments] = useState(false);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [historyTargetRevisionId, setHistoryTargetRevisionId] = useState<string | null>(null);
  const [showCommentsDrawer, setShowCommentsDrawer] = useState(false);
  const [activeFeatureDrawerId, setActiveFeatureDrawerId] = useState<string | null>(null);
  const [activeFeatureClaimText, setActiveFeatureClaimText] = useState<string | undefined>(undefined);
  const [openCommentsCount, setOpenCommentsCount] = useState(0);
  const [cslStyle, setCslStyle] = useState<CslStyleId>('apa');
  const [nliAuditBusy, setNliAuditBusy] = useState(false);
  const [scholarlyToggleBusy, setScholarlyToggleBusy] = useState(false);
  const [epistemicToast, setEpistemicToast] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [inspectedEvidenceId, setInspectedEvidenceId] = useState<string | null>(null);
  const [reviewerMode, setReviewerMode] = useState(false);
  const [reviewerFilter, setReviewerFilter] = useState<ReviewerFilterKind>('all');
  const [provenanceData, setProvenanceData] = useState<ReportProvenanceResponse | null>(null);
  const [provenanceLoading, setProvenanceLoading] = useState(false);
  const [provenanceError, setProvenanceError] = useState<string | null>(null);
  const [selectedClaimId, setSelectedClaimId] = useState<string | null>(null);
  const [expandedRefSnippets, setExpandedRefSnippets] = useState<Record<string, boolean>>({});

  const scrollChannelRef = useRef<StudioScrollChannel | null>(null);
  if (scrollChannelRef.current === null) {
    scrollChannelRef.current = {
      readProgress: 0,
      activeHeadingId: null,
      progressListeners: new Set(),
      outlineListeners: new Set(),
    };
  }
  const scrollChannel = scrollChannelRef.current;

  const publishScrollState = useCallback(
    (nextProgress: number, nextHeadingId?: string | null) => {
      const ch = scrollChannelRef.current!;
      const progressChanged = Math.abs(ch.readProgress - nextProgress) >= 0.25 || (nextProgress === 0 && ch.readProgress !== 0);
      const roundedChanged = Math.round(ch.readProgress) !== Math.round(nextProgress);
      const headingChanged =
        nextHeadingId !== undefined && nextHeadingId !== ch.activeHeadingId;

      if (progressChanged) {
        ch.readProgress = nextProgress;
        for (const fn of ch.progressListeners) fn(nextProgress);
      }
      if (headingChanged) {
        ch.activeHeadingId = nextHeadingId ?? null;
      }
      if (roundedChanged || headingChanged) {
        for (const fn of ch.outlineListeners) fn();
      }
    },
    [],
  );

  const prevBesideDraftOpenRef = useRef(besideDraftOpen);
  useEffect(() => {
    if (besideDraftOpen && !prevBesideDraftOpenRef.current) {
      setShowOutline(false);
    }
    prevBesideDraftOpenRef.current = besideDraftOpen;
  }, [besideDraftOpen]);

  const outlineVisible =
    !focusWritingMode &&
    (readingMode ? readingOutlineOpen : showOutline) &&
    (surfaceMode === 'document' || surfaceMode === 'source');
  const outlineVisibleRef = useRef(outlineVisible);
  outlineVisibleRef.current = outlineVisible;

  const editorContainerRef = useRef<HTMLDivElement>(null);
  const paperViewportRef = useRef<HTMLDivElement>(null);
  const sourceTextareaRef = useRef<HTMLTextAreaElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const scrollLockUntilRef = useRef<number>(0);
  const scrollRafRef = useRef<number | null>(null);

  const handleToggleOutline = useCallback(() => {
    setShowOutline((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('council-report-toc-open', String(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const handleCloseOutline = useCallback(() => {
    setShowOutline(false);
    try {
      window.localStorage.setItem('council-report-toc-open', 'false');
    } catch {
      // ignore
    }
  }, []);

  const showToast = useCallback((message: string, durationMs = 3200) => {
    setEpistemicToast(message);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setEpistemicToast(null);
      toastTimerRef.current = null;
    }, durationMs);
  }, []);

  const handleToggleFeatureDrawer = useCallback((featureId: string) => {
    setShowHistoryDrawer(false);
    setShowCommentsDrawer(false);
    setInspectedEvidenceId(null);
    setSelectedClaimId(null);
    setActiveFeatureDrawerId((prev) => (prev === featureId ? null : featureId));
  }, []);

  const handleOpenFeatureRequest = useCallback((detail: OpenStudioFeatureDetail) => {
    setShowHistoryDrawer(false);
    setShowCommentsDrawer(false);
    setInspectedEvidenceId(null);
    setSelectedClaimId(null);
    setActiveFeatureClaimText(detail.claimText);
    setActiveFeatureDrawerId((prev) =>
      detail.toggle && prev === detail.featureId ? null : detail.featureId,
    );
  }, []);

  useStudioFeatureOpenRequests(handleOpenFeatureRequest);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
      if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current);
    };
  }, []);

  // Always enter distraction-free reading mode with the outline drawer collapsed
  useEffect(() => {
    if (readingMode) {
      setReadingOutlineOpen(false);
    }
  }, [readingMode]);

  // Open export menu when triggered from Chat Header "Export Report"
  useEffect(() => {
    if (!openExportMenuSignal) return;
    setShowMoreMenu(false);
    setShowExportMenu(true);
  }, [openExportMenuSignal]);

  // Open RevisionHistoryDrawer focused on a specific revision snapshot (e.g., from Writing Record timeline)
  useEffect(() => {
    const onOpenRevision = (event: Event) => {
      const custom = event as CustomEvent<OpenRevisionHistoryDetail>;
      const detail = custom.detail;
      if (!detail || (detail.sessionId && detail.sessionId !== session.id)) return;
      setActiveFeatureDrawerId(null);
      setShowCommentsDrawer(false);
      setInspectedEvidenceId(null);
      setSelectedClaimId(null);
      setHistoryTargetRevisionId(detail.revisionId ?? null);
      setShowHistoryDrawer(true);
    };
    window.addEventListener(OPEN_REVISION_HISTORY_EVENT, onOpenRevision);
    return () => window.removeEventListener(OPEN_REVISION_HISTORY_EVENT, onOpenRevision);
  }, [session.id]);

  const resetSessionSelection = useCallback(() => {
    setInspectedEvidenceId(null);
    setSelectedClaimId(null);
    setProvenanceData(null);
    setProvenanceError(null);
    setProvenanceLoading(false);
    setReviewerMode(false);
    setScholarlyToggleBusy(false);
    setNliAuditBusy(false);
    setShowHistoryDrawer(false);
    setShowCommentsDrawer(false);
    setActiveFeatureDrawerId(null);
    setActiveFeatureClaimText(undefined);
    setExportingFormat(null);
    publishScrollState(0, null);
  }, [publishScrollState]);

  const {
    draftMarkdown,
    setDraftMarkdown,
    showReferences,
    setShowReferences,
    toggleReferences,
    manuscriptSplit,
    visibleMarkdown,
    handleChangeVisibleMarkdown,
    syncedRevision,
    autosaveStatus,
    isDirty,
    saving,
    savedToast,
    pendingChatPatch,
    setPendingChatPatch,
    pendingRemoteUpdate,
    handleSave,
    handleRevertDraft,
    handleApplyRemoteUpdate,
    handleKeepMyDraft,
    handleAcceptChatPatch,
    handleApplyStormPatch,
    handleInsertTableIntoManuscript,
    handleRestoreSnapshot,
    ensureSavedBeforeAction,
  } = useStudioDraftState({
    session,
    onSaveReport,
    setSurfaceMode,
    showToast,
    onResetSessionSelection: resetSessionSelection,
    pendingChatAction,
    onConsumePendingChatAction,
  });

  useEffect(() => {
    if (!inspectedEvidenceId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setInspectedEvidenceId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inspectedEvidenceId]);

  useEffect(() => {
    if (!readingMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !inspectedEvidenceId &&
        !selectedClaimId &&
        !showHistoryDrawer &&
        !showCommentsDrawer &&
        !activeFeatureDrawerId &&
        !readingOutlineOpen
      ) {
        e.preventDefault();
        setReadingMode(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    readingMode,
    setReadingMode,
    inspectedEvidenceId,
    selectedClaimId,
    showHistoryDrawer,
    showCommentsDrawer,
    activeFeatureDrawerId,
    readingOutlineOpen,
  ]);

  useEffect(() => {
    if (!focusWritingMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        setFocusWritingMode(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusWritingMode]);

  // Phase 4 keyboard shortcuts: ⌘F (Find), ⌘H (Replace), ⌘⇧F (Focus Writing Mode)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('[role="dialog"]')) return;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const lower = e.key.toLowerCase();
      if (lower === 'f' && e.shiftKey && !e.altKey) {
        e.preventDefault();
        setReadingMode(false);
        setSurfaceMode('document');
        setFocusWritingMode((prev) => !prev);
        return;
      }
      if (lower === 'f' && !e.shiftKey && !e.altKey && (surfaceMode === 'document' || surfaceMode === 'source')) {
        e.preventDefault();
        setFindReplaceShowReplace(false);
        setFindReplaceOpen(true);
        return;
      }
      if (lower === 'h' && !e.shiftKey && !e.altKey && (surfaceMode === 'document' || surfaceMode === 'source')) {
        e.preventDefault();
        setFindReplaceShowReplace(true);
        setFindReplaceOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [surfaceMode, setReadingMode, setSurfaceMode]);

  // Hydrate custom .csl styles from SQLite once on mount
  useEffect(() => {
    const ctrl = new AbortController();
    void councilClient
      .listCustomCslStyles(ctrl.signal)
      .then((res) => {
        if (ctrl.signal.aborted) return;
        registerCustomCslStyles(res.styles);
        setCslStylesVersion((v) => v + 1);
      })
      .catch(() => {
        // Non-fatal: built-in 7 CSL styles remain available
      });
    return () => ctrl.abort();
  }, []);

  // Load per-chapter word goal and owning thesis/paper project
  useEffect(() => {
    const ctrl = new AbortController();
    void councilClient
      .getSessionWritingGoal(session.id, ctrl.signal)
      .then((res) => {
        if (!ctrl.signal.aborted) setWordGoal(res.targetWords || 0);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setWordGoal(0);
      });
    void councilClient
      .listProjects({ sessionId: session.id, limit: 1 }, ctrl.signal)
      .then((res) => {
        if (!ctrl.signal.aborted) {
          setActiveProject(res.projects[0] ?? null);
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setActiveProject(null);
      });
    return () => ctrl.abort();
  }, [session.id]);

  const pendingPrintRef = useRef(false);
  useEffect(() => {
    if (!pendingPrintRef.current || surfaceMode !== 'document') return;
    pendingPrintRef.current = false;
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        window.print();
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, [surfaceMode]);

  const evidenceMap = useMemo(
    () => new Map(session.evidence.map((e) => [e.id, e])),
    [session.evidence],
  );
  const { verdictMap, citationMap } = useMemo(
    () => buildCitationStatusMaps(session.citations),
    [session.citations],
  );
  const citedEvidence = useMemo(
    () => buildCitedEvidenceList(draftMarkdown, evidenceMap, session.evidence),
    [draftMarkdown, evidenceMap, session.evidence],
  );
  const referencesCount = Math.max(manuscriptSplit.referenceCount, citedEvidence.length);
  const toc = useMemo(
    () =>
      buildReportToc(surfaceMode === 'source' ? draftMarkdown : visibleMarkdown, {
        verdictMap,
        referencesCount,
      }),
    [surfaceMode, draftMarkdown, visibleMarkdown, verdictMap, referencesCount],
  );
  const headings = toc.flat;
  const wordCount = useMemo(() => countMarkdownWords(draftMarkdown), [draftMarkdown]);
  const readMinutes = Math.max(1, Math.ceil(wordCount / 220));
  const verifiedCitations = useMemo(
    () => session.citations.filter((c) => c.verdict === 'verified').length,
    [session.citations],
  );
  const verifiedPct =
    session.citations.length > 0
      ? Math.round((verifiedCitations / session.citations.length) * 100)
      : null;
  const visualFigureCount = useMemo(
    () => (draftMarkdown.match(/```(?:council-visual|council-figure)\b/g) ?? []).length,
    [draftMarkdown],
  );
  const updatedLabel = useMemo(
    () => formatUpdatedDateLabel(session.report.updatedAt, session.updatedAt),
    [session.report.updatedAt, session.updatedAt],
  );

  const fetchProvenance = useCallback(async () => {
    const targetSessionId = session.id;
    setProvenanceLoading(true);
    setProvenanceError(null);
    try {
      const res = await councilClient.getReportProvenance(targetSessionId);
      if (activeSessionIdRef.current !== targetSessionId) return null;
      setProvenanceData(res);
      return res;
    } catch (err) {
      if (activeSessionIdRef.current !== targetSessionId) return null;
      setProvenanceError(
        err instanceof Error ? err.message : 'Unable to load sentence-level provenance.',
      );
      return null;
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setProvenanceLoading(false);
      }
    }
  }, [session.id]);

  useEffect(() => {
    let cancelled = false;
    councilClient
      .listReportComments(session.id, { status: 'open' })
      .then((res) => {
        if (!cancelled) setOpenCommentsCount(res.counts.open);
      })
      .catch(() => {
        // non-fatal comment badge fetch
      });
    return () => {
      cancelled = true;
    };
  }, [session.id]);

  useEffect(() => {
    if (!reviewerMode && !selectedClaimId) return;
    void fetchProvenance();
  }, [reviewerMode, selectedClaimId, session.report.revision, fetchProvenance]);

  const filteredReviewerClaims = useMemo(
    () => filterProvenanceClaims(provenanceData?.sentences ?? [], reviewerFilter),
    [provenanceData?.sentences, reviewerFilter],
  );

  const selectedClaim = useMemo(
    () => provenanceData?.sentences.find((s) => s.claimId === selectedClaimId) ?? null,
    [provenanceData?.sentences, selectedClaimId],
  );

  const selectedClaimIndex = useMemo(
    () =>
      selectedClaim
        ? filteredReviewerClaims.findIndex((s) => s.claimId === selectedClaim.claimId)
        : -1,
    [filteredReviewerClaims, selectedClaim],
  );

  const handleNavigateClaim = useCallback(
    (direction: 'prev' | 'next') => {
      const queue =
        filteredReviewerClaims.length > 0
          ? filteredReviewerClaims
          : (provenanceData?.sentences ?? []);
      if (queue.length === 0) return;
      const currentIdx = selectedClaimId
        ? queue.findIndex((c) => c.claimId === selectedClaimId)
        : -1;
      const nextIdx =
        currentIdx < 0
          ? direction === 'next'
            ? 0
            : queue.length - 1
          : (currentIdx + (direction === 'next' ? 1 : -1) + queue.length) % queue.length;
      setInspectedEvidenceId(null);
      setShowHistoryDrawer(false);
      setShowCommentsDrawer(false);
      setActiveFeatureDrawerId(null);
      setSelectedClaimId(queue[nextIdx].claimId);
    },
    [filteredReviewerClaims, provenanceData?.sentences, selectedClaimId],
  );

  const handleSaveClaimReview = useCallback(
    async (params: {
      claim: SentenceProvenanceRecord;
      decision: ClaimReviewDecision;
      note: string;
    }) => {
      const targetSessionId = session.id;
      const res = await councilClient.upsertClaimReview(targetSessionId, params.claim.claimId, {
        sentenceHash: params.claim.sentenceHash,
        sentenceText: params.claim.sentenceText,
        decision: params.decision,
        note: params.note.trim() ? params.note.trim() : null,
        evidenceIds: params.claim.evidenceIds,
      });
      if (activeSessionIdRef.current !== targetSessionId) return;
      setProvenanceData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          summary: res.summary,
          sentences: prev.sentences.map((s) =>
            s.claimId === params.claim.claimId
              ? { ...s, review: { ...res.review, stale: false }, reviewStale: false }
              : s,
          ),
        };
      });
      showToast(
        params.decision === 'approved'
          ? 'Claim approved for future drafts.'
          : params.decision === 'rejected'
            ? 'Claim rejected — future drafts will remove or re-ground it.'
            : 'Claim marked needs revision.',
        2800,
      );
    },
    [session.id, showToast],
  );

  const handleDeleteClaimReview = useCallback(
    async (claimId: string) => {
      const targetSessionId = session.id;
      const res = await councilClient.deleteClaimReview(targetSessionId, claimId);
      if (activeSessionIdRef.current !== targetSessionId) return;
      setProvenanceData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          summary: res.summary,
          sentences: prev.sentences.map((s) =>
            s.claimId === claimId ? { ...s, review: null, reviewStale: false } : s,
          ),
        };
      });
      showToast('Claim review cleared.', 2400);
    },
    [session.id, showToast],
  );

  const handleInspectClaimFromDossier = useCallback(
    async (claimCheck: CitationCheck) => {
      const targetSessionId = session.id;
      setInspectedEvidenceId(null);
      setShowHistoryDrawer(false);
      setShowCommentsDrawer(false);
      setActiveFeatureDrawerId(null);
      const data = provenanceData ?? (await fetchProvenance());
      if (activeSessionIdRef.current !== targetSessionId) return;
      if (!data) return;
      const byExact = data.sentences.find(
        (s) =>
          (claimCheck.claimId && s.claimId === claimCheck.claimId) ||
          (claimCheck.sentenceHash && s.sentenceHash === claimCheck.sentenceHash),
      );
      const byText =
        byExact ??
        data.sentences.find(
          (s) =>
            s.evidenceIds.includes(claimCheck.evidenceId) &&
            s.sentenceText
              .toLowerCase()
              .includes(claimCheck.claimText.slice(0, 36).toLowerCase()),
        ) ??
        data.sentences.find((s) => s.evidenceIds.includes(claimCheck.evidenceId));
      if (byText) {
        setSelectedClaimId(byText.claimId);
      } else {
        showToast('Could not match that citation check to a sentence in the current draft.', 3200);
      }
    },
    [session.id, provenanceData, fetchProvenance, showToast],
  );

  const inspectedEvidence = inspectedEvidenceId ? evidenceMap.get(inspectedEvidenceId) ?? null : null;
  const inspectedIndex = inspectedEvidence
    ? citedEvidence.findIndex((e) => e.id === inspectedEvidence.id)
    : -1;
  const inspectedCitationClaims = useMemo(
    () =>
      inspectedEvidence
        ? session.citations.filter((c) => c.evidenceId === inspectedEvidence.id)
        : [],
    [inspectedEvidence, session.citations],
  );

  const isRunning = isOrchestrationRunning(session.orchestrationStage);

  const handleExportFormat = async (kind: ExportFormatKind, filename: string) => {
    setShowExportMenu(false);
    if (exportingFormat) return;
    const targetSessionId = session.id;
    setExportingFormat(kind);
    try {
      await ensureSavedBeforeAction();
      if (activeSessionIdRef.current !== targetSessionId) return;
      const baseUrl =
        kind === 'csv'
          ? councilClient.getExportUrl(targetSessionId, 'csv')
          : kind === 'share-html'
            ? councilClient.getShareHtmlUrl(targetSessionId, cslStyle, {
                includeReferences: exportIncludeReferences,
                includeComments: exportIncludeComments,
                includeProvenance: true,
              })
            : kind === 'overleaf-zip'
              ? councilClient.getOverleafZipUrl(targetSessionId, cslStyle, exportIncludeReferences)
              : kind === 'project-bundle'
                ? councilClient.getProjectBundleExportUrl(targetSessionId)
                : councilClient.getPublicationExportUrl(targetSessionId, kind, cslStyle);
      const supportsRefToggle =
        kind === 'docx' ||
        kind === 'typst' ||
        kind === 'tex' ||
        kind === 'md' ||
        kind === 'proof-html';
      const url = supportsRefToggle
        ? `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}includeReferences=${exportIncludeReferences ? 'true' : 'false'}`
        : baseUrl;
      const result = await triggerDownloadUrl(url, filename);
      if (activeSessionIdRef.current === targetSessionId) {
        showToast(`Downloaded ${result.filename}`, 2600);
      }
    } catch (err) {
      if (activeSessionIdRef.current === targetSessionId) {
        showToast(
          err instanceof Error ? err.message : `Unable to export ${filename}.`,
          4500,
        );
      }
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setExportingFormat(null);
      }
    }
  };

  const handlePrintPdf = useCallback(async () => {
    setShowExportMenu(false);
    try {
      await ensureSavedBeforeAction();
    } catch {
      // still allow printing current view
    }
    if (surfaceMode !== 'document') {
      pendingPrintRef.current = true;
      setSurfaceMode('document');
      return;
    }
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        window.print();
      });
    });
  }, [ensureSavedBeforeAction, surfaceMode, setSurfaceMode]);

  const handlePrintWithProvenance = useCallback(async () => {
    setShowExportMenu(false);
    const url = councilClient.getShareHtmlUrl(session.id, cslStyle, {
      includeReferences: true,
      includeComments: exportIncludeComments,
      includeProvenance: true,
      print: true,
    });
    const previewWin = window.open('about:blank', '_blank');
    if (previewWin) {
      try {
        previewWin.opener = null;
      } catch {
        // ignore cross-context opener guard
      }
    }
    try {
      await ensureSavedBeforeAction();
    } catch {
      // still allow opening last saved copy for printing
    }
    if (previewWin && !previewWin.closed) {
      previewWin.location.replace(url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }, [ensureSavedBeforeAction, session.id, cslStyle, exportIncludeComments]);

  const activeSessionIdRef = useRef(session.id);
  activeSessionIdRef.current = session.id;

  const handleLinkLibraryDoc = useCallback(
    async (docId: string): Promise<EvidenceRecord | null> => {
      const targetSessionId = session.id;
      const res = await councilClient.linkLibraryDocToEvidence(targetSessionId, { docId });
      if (activeSessionIdRef.current !== targetSessionId) return res.evidence;
      onSessionUpdated?.(res.session);
      showToast(`Cited "${res.evidence.title}" from Library.`, 2400);
      return res.evidence;
    },
    [session.id, onSessionUpdated, showToast],
  );

  const handleApplyStarterTemplate = useCallback(
    (template: DocumentStarterTemplate) => {
      handleChangeVisibleMarkdown(template.markdown);
      void onSaveReport(template.markdown, template.defaultTitle);
      showToast(`Applied ${template.label} starter template.`, 2400);
    },
    [handleChangeVisibleMarkdown, onSaveReport, showToast],
  );

  const handleToggleScholarlyMode = async () => {
    if (scholarlyToggleBusy) return;
    const targetSessionId = session.id;
    setScholarlyToggleBusy(true);
    try {
      const nextValue = !Boolean(session.blockTier4Sources);
      const res = await councilClient.updateEpistemicSettings(targetSessionId, {
        blockTier4Sources: nextValue,
      });
      if (activeSessionIdRef.current !== targetSessionId) return;
      onSessionUpdated?.(res.session);
      showToast(
        nextValue
          ? 'Scholarly Mode enabled: Tier-4 social/blog sources blocked from synthesis.'
          : 'Scholarly Mode disabled: all source tiers permitted.',
        3200,
      );
    } catch (err) {
      if (activeSessionIdRef.current !== targetSessionId) return;
      showToast(
        err instanceof Error ? err.message : 'Unable to update Scholarly Mode setting.',
        4500,
      );
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setScholarlyToggleBusy(false);
      }
    }
  };

  const handleRunFullNliAudit = async () => {
    if (nliAuditBusy || auditBusy) return;
    const targetSessionId = session.id;
    setNliAuditBusy(true);
    try {
      await ensureSavedBeforeAction();
      if (activeSessionIdRef.current !== targetSessionId) return;
      const res = await councilClient.runFullNliAudit(targetSessionId);
      if (activeSessionIdRef.current !== targetSessionId) return;
      onSessionUpdated?.(res.session);
      showToast(
        `Full NLI audit complete: ${res.summary.verified} verified, ${res.summary.partiallySupported} partial, ${res.summary.contradicted} conflicts, ${res.summary.unsupported} unsupported.`,
        4500,
      );
    } catch (err) {
      if (activeSessionIdRef.current !== targetSessionId) return;
      if (onRunCitationAudit) {
        await onRunCitationAudit();
      } else {
        showToast(err instanceof Error ? err.message : 'Full NLI audit failed.', 4500);
      }
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setNliAuditBusy(false);
      }
    }
  };

  const handleBuildMatrixMarkdownForSlash = useCallback(
    () => buildMatrixMarkdownForSlash(session, evidenceMap),
    [session, evidenceMap],
  );

  const handleCopyMarkdown = async () => {
    try {
      const textToCopy = exportIncludeReferences
        ? draftMarkdown
        : stripManuscriptReferences(draftMarkdown);
      await navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch {
      showToast('Unable to copy to clipboard.', 2500);
    }
  };

  const scrollViewportToElement = useCallback((target: HTMLElement) => {
    const viewport = paperViewportRef.current;
    scrollLockUntilRef.current = Date.now() + 750;
    if (viewport) {
      const vRect = viewport.getBoundingClientRect();
      const tRect = target.getBoundingClientRect();
      const targetScrollTop = Math.max(0, viewport.scrollTop + (tRect.top - vRect.top) - 24);
      viewport.scrollTo({ top: targetScrollTop, behavior: 'smooth' });
    } else {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    target.classList.remove('ink-sweep-highlight');
    void target.offsetWidth;
    target.classList.add('ink-sweep-highlight');
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => {
      target.classList.remove('ink-sweep-highlight');
      highlightTimerRef.current = null;
    }, 1500);
  }, []);

  const jumpToReferences = useCallback(() => {
    publishScrollState(scrollChannelRef.current!.readProgress, 'report-references-dossier');
    if (surfaceMode !== 'document') {
      setSurfaceMode('document');
    }
    if (!showReferences) {
      setShowReferences(true);
    }
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const el = document.getElementById('report-references-dossier');
        if (el) scrollViewportToElement(el);
      });
    });
  }, [publishScrollState, surfaceMode, setSurfaceMode, showReferences, setShowReferences, scrollViewportToElement]);

  const jumpToTocNode = useCallback(
    (node: TocNode) => {
      publishScrollState(scrollChannelRef.current!.readProgress, node.id);
      if (node.isReferences) {
        jumpToReferences();
        return;
      }

      if (surfaceMode === 'source') {
        const textarea = sourceTextareaRef.current;
        if (textarea) {
          textarea.focus();
          const endOffset = Math.min(draftMarkdown.length, node.charOffset + node.text.length + node.level + 2);
          textarea.setSelectionRange(node.charOffset, endOffset);
          const totalLines = Math.max(1, draftMarkdown.split('\n').length);
          const ratio = node.lineIndex / totalLines;
          textarea.scrollTop = Math.max(0, ratio * textarea.scrollHeight - 40);
        }
        return;
      }

      const scrollToHeadingInEditor = () => {
        const container = editorContainerRef.current;
        if (!container) return;

        // Primary lookup: deterministic data-toc-id / id set by ReportHeadingExtension
        const byId =
          container.querySelector<HTMLElement>(`[data-toc-id="${CSS.escape(node.id)}"]`) ??
          document.getElementById(node.id);
        if (byId) {
          scrollViewportToElement(byId);
          return;
        }

        // Fallback lookup by normalized heading text
        const targetLower = node.text.trim().toLowerCase();
        const headingEls = Array.from(container.querySelectorAll<HTMLElement>('h1, h2, h3, h4'));
        const matched = headingEls.find(
          (el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase() === targetLower,
        );
        if (matched) {
          scrollViewportToElement(matched);
        }
      };

      if (reviewerMode) {
        setReviewerMode(false);
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(scrollToHeadingInEditor);
        });
        return;
      }

      scrollToHeadingInEditor();
    },
    [surfaceMode, reviewerMode, draftMarkdown, jumpToReferences, scrollViewportToElement],
  );

  // IntersectionObserver scroll-spy for accurate active heading tracking
  useEffect(() => {
    if (surfaceMode !== 'document' || reviewerMode) return;
    const viewport = paperViewportRef.current;
    const container = editorContainerRef.current;
    if (!viewport || !container || toc.flat.length === 0) return;

    const observed = Array.from(
      container.querySelectorAll<HTMLElement>('[data-toc-id], h1, h2, h3, h4'),
    );
    const refsEl = document.getElementById('report-references-dossier');
    if (refsEl) observed.push(refsEl);
    if (observed.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (Date.now() < scrollLockUntilRef.current) return;
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length > 0) {
          const el = visible[0].target as HTMLElement;
          const id = el.getAttribute('data-toc-id') || el.id;
          if (id) publishScrollState(scrollChannelRef.current!.readProgress, id);
        }
      },
      {
        root: viewport,
        rootMargin: '-6% 0px -74% 0px',
        threshold: [0, 0.25],
      },
    );

    for (const el of observed) observer.observe(el);
    return () => observer.disconnect();
  }, [surfaceMode, reviewerMode, toc.flat, syncedRevision, showReferences, publishScrollState]);

  const toggleRefSnippet = useCallback((evId: string) => {
    setExpandedRefSnippets((prev) => ({ ...prev, [evId]: !prev[evId] }));
  }, []);

  const handleInspectEvidenceFromDoc = useCallback((id: string) => {
    setShowHistoryDrawer(false);
    setShowCommentsDrawer(false);
    setActiveFeatureDrawerId(null);
    setSelectedClaimId(null);
    setInspectedEvidenceId(id);
  }, []);

  const handleSelectClaimFromDoc = useCallback((claim: SentenceProvenanceRecord) => {
    setShowHistoryDrawer(false);
    setShowCommentsDrawer(false);
    setActiveFeatureDrawerId(null);
    setInspectedEvidenceId(null);
    setSelectedClaimId(claim.claimId);
  }, []);

  const handleRefreshProvenance = useCallback(() => {
    void fetchProvenance();
  }, [fetchProvenance]);

  const handleExitReviewerMode = useCallback(() => {
    setReviewerMode(false);
    setSelectedClaimId(null);
  }, []);

  const handleRejectChatPatch = useCallback(() => {
    setPendingChatPatch(null);
  }, [setPendingChatPatch]);

  const handleCloseReadingOutline = useCallback(() => {
    setReadingOutlineOpen(false);
  }, []);

  const handleOpenCitationsDossier = () => {
    setShowHistoryDrawer(false);
    setShowCommentsDrawer(false);
    setActiveFeatureDrawerId(null);
    setSelectedClaimId(null);
    if (surfaceMode !== 'document') {
      setSurfaceMode('document');
    }
    if (citedEvidence.length > 0) {
      setInspectedEvidenceId(citedEvidence[0].id);
    } else {
      jumpToReferences();
    }
  };

  const handlePaperScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = paperViewportRef.current;
      if (!el) return;
      const maxScroll = el.scrollHeight - el.clientHeight;
      const nextProgress =
        maxScroll <= 16 ? 0 : Math.min(100, Math.max(0, (el.scrollTop / maxScroll) * 100));

      let currentId: string | undefined;
      if (outlineVisibleRef.current && Date.now() >= scrollLockUntilRef.current) {
        const container = editorContainerRef.current;
        if (container) {
          const viewportTop = el.getBoundingClientRect().top + 96;
          const nodes = Array.from(container.querySelectorAll<HTMLElement>('[data-toc-id]'));
          const refsEl = document.getElementById('report-references-dossier');
          if (refsEl) nodes.push(refsEl);
          for (const node of nodes) {
            if (node.getBoundingClientRect().top <= viewportTop) {
              currentId = node.getAttribute('data-toc-id') || node.id;
            } else {
              break;
            }
          }
        }
      }

      publishScrollState(nextProgress, currentId);
    });
  }, [publishScrollState]);

  const projectWordCount = useMemo(() => {
    if (!activeProject) return null;
    return activeProject.chapters.reduce((sum, ch) => {
      if (ch.sessionId === session.id) return sum + wordCount;
      return sum + (ch.wordCount ?? 0);
    }, 0);
  }, [activeProject, session.id, wordCount]);

  const projectWordGoal =
    typeof activeProject?.metadata?.targetWordCount === 'number'
      ? activeProject.metadata.targetWordCount
      : null;

  const handleChangeWordGoal = useCallback(
    async (targetWords: number) => {
      const res = await councilClient.setSessionWritingGoal(session.id, targetWords);
      setWordGoal(res.targetWords);
    },
    [session.id],
  );

  const handleChangeProjectWordGoal = useCallback(
    async (targetWords: number) => {
      if (!activeProject) return;
      const nextMeta = {
        ...activeProject.metadata,
        targetWordCount: targetWords > 0 ? targetWords : undefined,
      };
      const res = await councilClient.updateProject(activeProject.id, { metadata: nextMeta });
      setActiveProject(res.project);
      notifyProjectsChanged(res.project.id);
    },
    [activeProject],
  );

  const handleReorderSection = useCallback(
    (sourceId: string, targetId: string, position: 'before' | 'after') => {
      const result = moveOutlineSectionInMarkdown(draftMarkdown, sourceId, targetId, position);
      if (!result.moved) return;
      setDraftMarkdown(result.markdown);
      showToast('Reordered outline section.', 2600);
    },
    [draftMarkdown, setDraftMarkdown, showToast],
  );

  const handleRefreshCurrentSession = useCallback(async () => {
    try {
      const fresh = await councilClient.getCouncil(session.id);
      if (fresh) {
        onSessionUpdated?.(fresh);
      }
    } catch {
      // ignore transient refresh failure
    }
  }, [session.id, onSessionUpdated]);

  const isFullscreenOverlay = readingMode || focusWritingMode;

  return (
    <div
      ref={studioRootRef}
      data-testid="report-studio-root"
      data-reading-mode={readingMode ? 'true' : 'false'}
      data-focus-writing-mode={focusWritingMode ? 'true' : 'false'}
      data-outline-mode={outlineDisplayMode}
      className={
        isFullscreenOverlay
          ? 'fixed inset-0 z-50 h-screen w-screen flex flex-col bg-surface min-w-0'
          : 'h-full flex flex-col bg-surface min-w-0 relative'
      }
    >
      <StudioReadingModeBar
        visible={readingMode && surfaceMode === 'document'}
        readProgress={0}
        fontStyle={fontStyle}
        onChangeFontStyle={setFontStyle}
        widthMeasure={widthMeasure}
        onChangeWidthMeasure={setWidthMeasure}
        theme={theme}
        onChangeTheme={onChangeTheme}
        showOutline={readingOutlineOpen}
        headingsCount={headings.length}
        onToggleOutline={() => setReadingOutlineOpen((v) => !v)}
        showReferences={showReferences}
        onToggleReferences={toggleReferences}
        onExitReadingMode={() => setReadingMode(false)}
      />

      <FocusWritingBar
        visible={focusWritingMode && surfaceMode === 'document'}
        wordCount={wordCount}
        targetWords={wordGoal}
        isDirty={isDirty}
        saving={saving}
        fontStyle={fontStyle}
        onChangeFontStyle={setFontStyle}
        widthMeasure={widthMeasure}
        onChangeWidthMeasure={setWidthMeasure}
        theme={theme}
        onChangeTheme={onChangeTheme}
        onSave={() => void handleSave()}
        onExitFocusMode={() => setFocusWritingMode(false)}
      />

      {!isFullscreenOverlay && surfaceMode !== 'review' && (
        <StudioToolbar
          sessionId={session.id}
          surfaceMode={surfaceMode}
          onChangeSurfaceMode={setSurfaceMode}
          activeRightPanelTab={activeRightPanelTab}
          onSelectRightPanelTab={onSelectRightPanelTab}
          hasPdfDoc={hasPdfDoc}
          pinnedFormatBar={pinnedFormatBar}
          onTogglePinnedFormatBar={togglePinnedFormatBar}
          readProgress={0}
          isDirty={isDirty}
          autosaveStatus={autosaveStatus}
          saving={saving}
          savedToast={savedToast}
          onRevertDraft={handleRevertDraft}
          onSave={() => void handleSave()}
          showHistoryDrawer={showHistoryDrawer}
          onToggleHistoryDrawer={() => {
            setInspectedEvidenceId(null);
            setSelectedClaimId(null);
            setShowCommentsDrawer(false);
            setActiveFeatureDrawerId(null);
            setShowHistoryDrawer((v) => !v);
          }}
          showCommentsDrawer={showCommentsDrawer}
          onToggleCommentsDrawer={() => {
            setInspectedEvidenceId(null);
            setSelectedClaimId(null);
            setShowHistoryDrawer(false);
            setActiveFeatureDrawerId(null);
            setShowCommentsDrawer((v) => !v);
          }}
          openCommentsCount={openCommentsCount}
          showReferences={showReferences}
          onToggleReferences={toggleReferences}
          referencesCount={referencesCount}
          reviewerMode={reviewerMode}
          onToggleReviewerMode={() => {
            setShowHistoryDrawer(false);
            setShowCommentsDrawer(false);
            setActiveFeatureDrawerId(null);
            setInspectedEvidenceId(null);
            setReviewerMode((prev) => {
              const next = !prev;
              if (!next) setSelectedClaimId(null);
              return next;
            });
          }}
          disagreementCount={provenanceData?.summary.disagreementCount ?? 0}
          exportIncludeReferences={exportIncludeReferences}
          onToggleExportIncludeReferences={() => setExportIncludeReferences((v) => !v)}
          exportIncludeComments={exportIncludeComments}
          onToggleExportIncludeComments={() => setExportIncludeComments((v) => !v)}
          showExportMenu={showExportMenu}
          onToggleExportMenu={() => {
            setShowMoreMenu(false);
            setShowExportMenu((v) => !v);
          }}
          onCloseExportMenu={() => setShowExportMenu(false)}
          copied={copied}
          onCopyMarkdown={() => void handleCopyMarkdown()}
          cslStyle={cslStyle}
          onChangeCslStyle={setCslStyle}
          exportingFormat={exportingFormat}
          onExportFormat={(kind, filename) => void handleExportFormat(kind, filename)}
          onPrintPdf={() => void handlePrintPdf()}
          onPrintWithProvenance={() => void handlePrintWithProvenance()}
          onOpenProtocol={onOpenProtocol}
          showMoreMenu={showMoreMenu}
          onToggleMoreMenu={() => {
            setShowExportMenu(false);
            setShowMoreMenu((v) => !v);
          }}
          onCloseMoreMenu={() => setShowMoreMenu(false)}
          evidenceCount={session.evidence.length}
          citedEvidenceCount={citedEvidence.length}
          headingsCount={headings.length}
          blockTier4Sources={Boolean(session.blockTier4Sources)}
          nliAuditBusy={nliAuditBusy}
          auditBusy={auditBusy}
          scholarlyToggleBusy={scholarlyToggleBusy}
          onRunFullNliAudit={() => void handleRunFullNliAudit()}
          onToggleScholarlyMode={() => void handleToggleScholarlyMode()}
          showOutline={showOutline}
          onToggleOutline={handleToggleOutline}
          onEnterReadingMode={() => setReadingMode(true)}
          onOpenCitationsDossier={handleOpenCitationsDossier}
          showStyleSection={showStyleSection}
          onToggleStyleSection={() => setShowStyleSection((v) => !v)}
          theme={theme}
          onChangeTheme={onChangeTheme}
          fontStyle={fontStyle}
          onChangeFontStyle={setFontStyle}
          textScale={textScale}
          onChangeTextScale={setTextScale}
          widthMeasure={widthMeasure}
          onChangeWidthMeasure={setWidthMeasure}
          layoutSize={layoutSize}
          onChangeLayoutSize={onChangeLayoutSize}
          sessionTitle={session.title}
          onSelectSession={onSelectSession}
          activeFeatureDrawerId={activeFeatureDrawerId}
          onToggleFeatureDrawer={handleToggleFeatureDrawer}
          onOpenImportManuscript={onOpenImportManuscript}
          onOpenWholeThesisExport={
            onOpenWholeThesisExport ? () => onOpenWholeThesisExport() : undefined
          }
          onOpenCustomCslStyles={() => setShowCustomCslDrawer(true)}
          cslStylesVersion={cslStylesVersion}
          findReplaceOpen={findReplaceOpen}
          onToggleFindReplace={() => {
            setFindReplaceShowReplace(false);
            setFindReplaceOpen((v) => !v);
          }}
          focusWritingMode={focusWritingMode}
          onEnterFocusMode={() => {
            setReadingMode(false);
            setSurfaceMode('document');
            setFocusWritingMode(true);
          }}
          libraryDocuments={libraryDocuments}
          besideDraftOpen={besideDraftOpen}
          onOpenPdfBesideDraft={onOpenPdfBesideDraft}
          onClosePdfBesideDraft={onClosePdfBesideDraft}
        />
      )}

      <StudioReadProgressBar
        channel={scrollChannel}
        visible={surfaceMode === 'document'}
        mode={isFullscreenOverlay ? 'reading' : 'toolbar'}
      />

      <StudioBanners
        epistemicToast={epistemicToast}
        onDismissToast={() => setEpistemicToast(null)}
        pendingRemoteUpdate={pendingRemoteUpdate}
        onApplyRemoteUpdate={handleApplyRemoteUpdate}
        onKeepMyDraft={handleKeepMyDraft}
        truncated={session.report.truncated}
        truncationWarning={session.report.truncationWarning}
      />

      {!draftMarkdown.trim() && surfaceMode === 'document' && isRunning ? (
        <StudioRunningPlaceholder stage={session.orchestrationStage} />
      ) : (
        <div
          data-testid="report-studio-body"
          className="flex-1 min-h-0 flex overflow-hidden relative"
        >
          <ScrollAwareOutlineSidebar
            channel={scrollChannel}
            visible={outlineVisible}
            isOverlayMode={outlineDisplayMode === 'overlay'}
            tree={toc.tree}
            flatNodes={toc.flat}
            wordCount={wordCount}
            readMinutes={readMinutes}
            onJumpToNode={jumpToTocNode}
            onReorderSection={!readingMode ? handleReorderSection : undefined}
            onClose={readingMode ? handleCloseReadingOutline : handleCloseOutline}
          />

          {surfaceMode === 'document' ? (
            <StudioDocumentHost
              session={session}
              cslStyle={cslStyle}
              cslStylesVersion={cslStylesVersion}
              onChangeCslStyle={setCslStyle}
              onOpenCustomCslStyles={() => setShowCustomCslDrawer(true)}
              libraryDocuments={libraryDocuments}
              onLinkLibraryDoc={handleLinkLibraryDoc}
              onApplyStarterTemplate={handleApplyStarterTemplate}
              onOpenImportManuscript={onOpenImportManuscript}
              draftMarkdown={draftMarkdown}
              visibleMarkdown={visibleMarkdown}
              showReferences={showReferences}
              onToggleReferences={toggleReferences}
              referencesCount={referencesCount}
              exportIncludeReferences={exportIncludeReferences}
              syncedRevision={syncedRevision}
              evidence={session.evidence}
              citedEvidence={citedEvidence}
              verdictMap={verdictMap}
              citationMap={citationMap}
              inspectedEvidenceId={inspectedEvidenceId}
              onInspectEvidence={handleInspectEvidenceFromDoc}
              reviewerMode={reviewerMode}
              provenance={provenanceData}
              provenanceLoading={provenanceLoading}
              provenanceError={provenanceError}
              reviewerFilter={reviewerFilter}
              onChangeReviewerFilter={setReviewerFilter}
              selectedClaimId={selectedClaimId}
              onSelectClaim={handleSelectClaimFromDoc}
              onRefreshProvenance={handleRefreshProvenance}
              onExitReviewerMode={handleExitReviewerMode}
              onNavigateClaim={handleNavigateClaim}
              onQuickReviewDecision={(claim, decision) =>
                void handleSaveClaimReview({ claim, decision, note: claim.review?.note ?? '' })
              }
              readingMode={readingMode}
              focusWritingMode={focusWritingMode}
              pinnedFormatBar={pinnedFormatBar}
              fontStyle={fontStyle}
              textScale={textScale}
              widthMeasure={widthMeasure}
              showOutline={showOutline}
              onToggleOutline={handleToggleOutline}
              headingsCount={headings.length}
              readMinutes={readMinutes}
              wordCount={wordCount}
              wordGoal={wordGoal}
              onChangeWordGoal={handleChangeWordGoal}
              projectWordCount={projectWordCount}
              projectWordGoal={projectWordGoal}
              onChangeProjectWordGoal={activeProject ? handleChangeProjectWordGoal : undefined}
              findReplaceBar={
                <StudioFindReplaceBar
                  open={findReplaceOpen}
                  initialShowReplace={findReplaceShowReplace}
                  draftMarkdown={draftMarkdown}
                  currentSessionId={session.id}
                  projectId={activeProject?.id ?? null}
                  projectName={activeProject?.title ?? null}
                  onChangeMarkdown={setDraftMarkdown}
                  onSelectChapterSession={onSelectSession}
                  onRefreshCurrentSession={handleRefreshCurrentSession}
                  onClose={() => setFindReplaceOpen(false)}
                />
              }
              verifiedCitations={verifiedCitations}
              verifiedPct={verifiedPct}
              visualFigureCount={visualFigureCount}
              updatedLabel={updatedLabel}
              scopedDocIds={scopedDocIds}
              pendingChatPatch={pendingChatPatch}
              onAcceptChatPatch={handleAcceptChatPatch}
              onRejectChatPatch={handleRejectChatPatch}
              onChangeMarkdown={handleChangeVisibleMarkdown}
              onSaveShortcut={handleSave}
              onRequestInsertMatrix={handleBuildMatrixMarkdownForSlash}
              onAskChatWithExcerpt={onAskChatWithExcerpt}
              onOpenLibraryPassage={onOpenLibraryPassage}
              onJumpToReferences={jumpToReferences}
              expandedRefSnippets={expandedRefSnippets}
              onToggleRefSnippet={toggleRefSnippet}
              paperViewportRef={paperViewportRef}
              editorContainerRef={editorContainerRef}
              onPaperScroll={handlePaperScroll}
            />
          ) : surfaceMode === 'matrix' ? (
            <Suspense fallback={<WorkspaceViewFallback label="Evidence Matrix" />}>
              <ExtractionMatrixPanel
                session={session}
                onInspectEvidence={handleInspectEvidenceFromDoc}
                onOpenOverview={onOpenOverview}
                onOpenLibraryPassage={onOpenLibraryPassage}
                onInsertTableIntoManuscript={handleInsertTableIntoManuscript}
                onSessionUpdated={onSessionUpdated}
              />
            </Suspense>
          ) : surfaceMode === 'review' ? (
            <Suspense fallback={<WorkspaceViewFallback label="STORM Roundtable" />}>
              <StormRoundtablePanel
                session={session}
                models={models}
                onInspectEvidence={handleInspectEvidenceFromDoc}
                onApplyManuscriptPatch={handleApplyStormPatch}
                onSessionUpdated={onSessionUpdated}
              />
            </Suspense>
          ) : (
            <StudioMarkdownSourceEditor
              draftMarkdown={draftMarkdown}
              wordCount={wordCount}
              onChangeMarkdown={setDraftMarkdown}
              onSaveShortcut={() => void handleSave()}
              textareaRef={sourceTextareaRef}
            />
          )}

          <AnimatePresence>
            {showHistoryDrawer && (
              <RevisionHistoryDrawer
                councilId={session.id}
                currentMarkdown={draftMarkdown}
                initialRevisionId={historyTargetRevisionId}
                onClose={() => {
                  setShowHistoryDrawer(false);
                  setHistoryTargetRevisionId(null);
                }}
                onRestored={(nextSession, snap) => {
                  handleRestoreSnapshot(nextSession, snap.markdown);
                  onSessionUpdated?.(nextSession);
                  showToast(`Restored "${snap.label}" (Rev ${snap.revision}).`, 3200);
                }}
              />
            )}
            {showCommentsDrawer && (
              <ReportCommentsDrawer
                councilId={session.id}
                onClose={() => setShowCommentsDrawer(false)}
                onCountsChange={(counts) => setOpenCommentsCount(counts.open)}
                onSuggestionAccepted={(nextSession, snap) => {
                  handleRestoreSnapshot(nextSession, nextSession.report.markdown);
                  onSessionUpdated?.(nextSession);
                  showToast(
                    snap
                      ? `Suggestion applied & snapshotted ("${snap.label}").`
                      : `Suggestion applied (Rev ${nextSession.report.revision}).`,
                    3200,
                  );
                }}
              />
            )}
            {activeFeatureDrawerId && (
              <StudioFeatureHost
                key={`${session.id}:${activeFeatureDrawerId}`}
                featureId={activeFeatureDrawerId}
                session={session}
                draftMarkdown={draftMarkdown}
                summaries={summaries}
                initialClaimText={activeFeatureClaimText}
                onClose={() => {
                  setActiveFeatureDrawerId(null);
                  setActiveFeatureClaimText(undefined);
                }}
                onSelectSession={onSelectSession}
                onSessionUpdated={(nextSession) => {
                  if (nextSession.id === session.id && nextSession.report?.markdown !== undefined) {
                    handleRestoreSnapshot(nextSession, nextSession.report.markdown);
                  }
                  onSessionUpdated?.(nextSession);
                }}
                onInsertMarkdown={(md) => setDraftMarkdown((prev) => `${prev}\n${md}`)}
                onOpenLibraryPassage={onOpenLibraryPassage}
                onShowToast={showToast}
                onOpenWholeThesisExport={onOpenWholeThesisExport}
              />
            )}
          </AnimatePresence>

          <StudioEvidenceDossierDrawer
            inspectedEvidence={inspectedEvidence}
            citedEvidence={citedEvidence}
            inspectedIndex={inspectedIndex}
            inspectedCitationClaims={inspectedCitationClaims}
            verdictMap={verdictMap}
            citationMap={citationMap}
            onSelectEvidence={setInspectedEvidenceId}
            onOpenLibraryPassage={onOpenLibraryPassage}
            onInspectClaimProvenance={(claim) => void handleInspectClaimFromDossier(claim)}
          />

          <ClaimProvenanceDrawer
            councilId={session.id}
            claim={selectedClaim}
            claimIndex={selectedClaimIndex}
            totalClaims={
              filteredReviewerClaims.length > 0
                ? filteredReviewerClaims.length
                : (provenanceData?.sentences.length ?? 0)
            }
            onClose={() => setSelectedClaimId(null)}
            onNavigateClaim={handleNavigateClaim}
            onInspectEvidence={handleInspectEvidenceFromDoc}
            onOpenLibraryPassage={onOpenLibraryPassage}
            onSaveReview={handleSaveClaimReview}
            onDeleteReview={handleDeleteClaimReview}
          />
        </div>
      )}

      <Suspense fallback={null}>
        {showCustomCslDrawer && (
          <CustomCslStylesDrawer
            open={showCustomCslDrawer}
            activeStyle={cslStyle}
            onSelectStyle={setCslStyle}
            onStylesChanged={() => setCslStylesVersion((v) => v + 1)}
            onClose={() => setShowCustomCslDrawer(false)}
          />
        )}
      </Suspense>
    </div>
  );
});
