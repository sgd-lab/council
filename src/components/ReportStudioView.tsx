import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import type { CslStyleId } from '../council/types';
import { buildCitationStatusMaps } from '../council/citationStatus';
import { countMarkdownWords, extractMarkdownHeadings } from '../council/protocol';
import { stripManuscriptReferences } from '../council/referenceVisibility';
import { councilClient } from '../council/client';
import { ExtractionMatrixPanel } from './ExtractionMatrixPanel';
import { RevisionHistoryDrawer } from './RevisionHistoryDrawer';
import type { ReportExcerptActionMode, ReportExcerptPayload } from './RichReportEditor';
import { StormRoundtablePanel } from './StormRoundtablePanel';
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
import { StudioToolbar } from './studio/StudioToolbar';
import { StudioBanners } from './studio/StudioBanners';
import { StudioRunningPlaceholder } from './studio/StudioRunningPlaceholder';
import { StudioOutlineSidebar } from './studio/StudioOutlineSidebar';
import { StudioDocumentHost } from './studio/StudioDocumentHost';
import { StudioMarkdownSourceEditor } from './studio/StudioMarkdownSourceEditor';
import { StudioEvidenceDossierDrawer } from './studio/StudioEvidenceDossierDrawer';

export type {
  ReportExcerptActionMode,
  ReportExcerptPayload,
  ReportSurfaceMode,
  ReportFontStyle,
  ReportTextScale,
  ReportWidthMeasure,
  RightPaneLayoutSize,
};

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
  theme,
  onChangeTheme,
  readingMode: controlledReadingMode,
  onChangeReadingMode,
  onRunCitationAudit,
  auditBusy,
  onOpenOverview,
  onOpenLibraryPassage,
  onAskChatWithExcerpt,
  pendingChatAction,
  onConsumePendingChatAction,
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
  const [showOutline, setShowOutline] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showStyleSection, setShowStyleSection] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [exportIncludeReferences, setExportIncludeReferences] = useState(false);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [cslStyle, setCslStyle] = useState<CslStyleId>('apa');
  const [nliAuditBusy, setNliAuditBusy] = useState(false);
  const [scholarlyToggleBusy, setScholarlyToggleBusy] = useState(false);
  const [epistemicToast, setEpistemicToast] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [inspectedEvidenceId, setInspectedEvidenceId] = useState<string | null>(null);
  const [expandedRefSnippets, setExpandedRefSnippets] = useState<Record<string, boolean>>({});
  const [readProgress, setReadProgress] = useState(0);
  const [activeHeadingText, setActiveHeadingText] = useState<string | null>(null);

  const editorContainerRef = useRef<HTMLDivElement>(null);
  const paperViewportRef = useRef<HTMLDivElement>(null);

  const showToast = useCallback((message: string, durationMs = 3200) => {
    setEpistemicToast(message);
    setTimeout(() => setEpistemicToast(null), durationMs);
  }, []);

  const resetSessionSelection = useCallback(() => {
    setInspectedEvidenceId(null);
  }, []);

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
      if (e.key === 'Escape') setInspectedEvidenceId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inspectedEvidenceId]);

  const headings = useMemo(() => extractMarkdownHeadings(visibleMarkdown), [visibleMarkdown]);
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
    setExportingFormat(kind);
    try {
      await ensureSavedBeforeAction();
      const baseUrl =
        kind === 'csv'
          ? councilClient.getExportUrl(session.id, 'csv')
          : councilClient.getPublicationExportUrl(session.id, kind, cslStyle);
      const supportsRefToggle =
        kind === 'docx' ||
        kind === 'typst' ||
        kind === 'tex' ||
        kind === 'md' ||
        kind === 'proof-html';
      const url = supportsRefToggle
        ? `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}includeReferences=${exportIncludeReferences ? 'true' : 'false'}`
        : baseUrl;
      triggerDownloadUrl(url, filename);
    } finally {
      setExportingFormat(null);
    }
  };

  const handleToggleScholarlyMode = async () => {
    if (scholarlyToggleBusy) return;
    setScholarlyToggleBusy(true);
    try {
      const nextValue = !Boolean(session.blockTier4Sources);
      const res = await councilClient.updateEpistemicSettings(session.id, {
        blockTier4Sources: nextValue,
      });
      onSessionUpdated?.(res.session);
      showToast(
        nextValue
          ? 'Scholarly Mode enabled: Tier-4 social/blog sources blocked from synthesis.'
          : 'Scholarly Mode disabled: all source tiers permitted.',
        3200,
      );
    } catch (err) {
      setEpistemicToast(
        err instanceof Error ? err.message : 'Unable to update Scholarly Mode setting.',
      );
    } finally {
      setScholarlyToggleBusy(false);
    }
  };

  const handleRunFullNliAudit = async () => {
    if (nliAuditBusy || auditBusy) return;
    setNliAuditBusy(true);
    try {
      await ensureSavedBeforeAction();
      const res = await councilClient.runFullNliAudit(session.id);
      onSessionUpdated?.(res.session);
      showToast(
        `Full NLI audit complete: ${res.summary.verified} verified, ${res.summary.partiallySupported} partial, ${res.summary.contradicted} conflicts, ${res.summary.unsupported} unsupported.`,
        4500,
      );
    } catch (err) {
      if (onRunCitationAudit) {
        await onRunCitationAudit();
      } else {
        setEpistemicToast(err instanceof Error ? err.message : 'Full NLI audit failed.');
      }
    } finally {
      setNliAuditBusy(false);
    }
  };

  const handleBuildMatrixMarkdownForSlash = () =>
    buildMatrixMarkdownForSlash(session, evidenceMap);

  const handleCopyMarkdown = async () => {
    try {
      const textToCopy = exportIncludeReferences
        ? draftMarkdown
        : stripManuscriptReferences(draftMarkdown);
      await navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
    }
  };

  const jumpToHeading = (headingText: string) => {
    setActiveHeadingText(headingText);
    const container = editorContainerRef.current;
    if (!container) return;
    const nodes = container.querySelectorAll('h1, h2, h3, h4, h5, h6');
    for (const node of Array.from(nodes)) {
      if (node.textContent?.trim().toLowerCase() === headingText.trim().toLowerCase()) {
        node.scrollIntoView({ behavior: 'smooth', block: 'start' });
        break;
      }
    }
  };

  const jumpToReferences = () => {
    if (!showReferences) {
      setShowReferences(true);
    }
    requestAnimationFrame(() => {
      const el = document.getElementById('report-references-dossier');
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  };

  const toggleRefSnippet = (evId: string) => {
    setExpandedRefSnippets((prev) => ({ ...prev, [evId]: !prev[evId] }));
  };

  const handleOpenCitationsDossier = () => {
    if (surfaceMode !== 'document') {
      setSurfaceMode('document');
    }
    if (citedEvidence.length > 0) {
      setInspectedEvidenceId(citedEvidence[0].id);
    } else {
      jumpToReferences();
    }
  };

  const handlePaperScroll = () => {
    const el = paperViewportRef.current;
    if (!el) return;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 16) {
      setReadProgress(0);
    } else {
      setReadProgress(Math.min(100, Math.max(0, (el.scrollTop / maxScroll) * 100)));
    }
    const container = editorContainerRef.current;
    if (!container) return;
    const viewportTop = el.getBoundingClientRect().top + 96;
    const nodes = Array.from(container.querySelectorAll('h1, h2, h3, h4, h5, h6'));
    let current: string | null = null;
    for (const node of nodes) {
      if (node.getBoundingClientRect().top <= viewportTop) {
        current = node.textContent?.trim() ?? null;
      } else {
        break;
      }
    }
    if (current) setActiveHeadingText(current);
  };

  return (
    <div className="h-full flex flex-col bg-desk min-w-0 relative">
      <StudioReadingModeBar
        visible={readingMode && surfaceMode === 'document'}
        readProgress={readProgress}
        fontStyle={fontStyle}
        onChangeFontStyle={setFontStyle}
        widthMeasure={widthMeasure}
        onChangeWidthMeasure={setWidthMeasure}
        theme={theme}
        onChangeTheme={onChangeTheme}
        onExitReadingMode={() => setReadingMode(false)}
      />

      {!readingMode && (
        <StudioToolbar
          sessionId={session.id}
          surfaceMode={surfaceMode}
          onChangeSurfaceMode={setSurfaceMode}
          readProgress={readProgress}
          isDirty={isDirty}
          autosaveStatus={autosaveStatus}
          saving={saving}
          savedToast={savedToast}
          onRevertDraft={handleRevertDraft}
          onSave={() => void handleSave()}
          showHistoryDrawer={showHistoryDrawer}
          onToggleHistoryDrawer={() => setShowHistoryDrawer((v) => !v)}
          showReferences={showReferences}
          onToggleReferences={toggleReferences}
          referencesCount={referencesCount}
          exportIncludeReferences={exportIncludeReferences}
          onToggleExportIncludeReferences={() => setExportIncludeReferences((v) => !v)}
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
          onToggleOutline={() => setShowOutline((v) => !v)}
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
        />
      )}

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
        <div className="flex-1 min-h-0 flex overflow-hidden relative">
          <StudioOutlineSidebar
            visible={showOutline && !readingMode && surfaceMode === 'document'}
            headings={headings}
            activeHeadingText={activeHeadingText}
            onJumpToHeading={jumpToHeading}
          />

          {surfaceMode === 'document' ? (
            <StudioDocumentHost
              session={session}
              cslStyle={cslStyle}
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
              onInspectEvidence={(id) => setInspectedEvidenceId(id)}
              readingMode={readingMode}
              fontStyle={fontStyle}
              textScale={textScale}
              widthMeasure={widthMeasure}
              showOutline={showOutline}
              onToggleOutline={() => setShowOutline((v) => !v)}
              headingsCount={headings.length}
              readMinutes={readMinutes}
              wordCount={wordCount}
              verifiedCitations={verifiedCitations}
              verifiedPct={verifiedPct}
              visualFigureCount={visualFigureCount}
              updatedLabel={updatedLabel}
              scopedDocIds={scopedDocIds}
              pendingChatPatch={pendingChatPatch}
              onAcceptChatPatch={handleAcceptChatPatch}
              onRejectChatPatch={() => setPendingChatPatch(null)}
              onChangeMarkdown={handleChangeVisibleMarkdown}
              onSaveShortcut={handleSave}
              onRequestInsertMatrix={handleBuildMatrixMarkdownForSlash}
              onAskChatWithExcerpt={onAskChatWithExcerpt}
              onJumpToReferences={jumpToReferences}
              expandedRefSnippets={expandedRefSnippets}
              onToggleRefSnippet={toggleRefSnippet}
              paperViewportRef={paperViewportRef}
              editorContainerRef={editorContainerRef}
              onPaperScroll={handlePaperScroll}
            />
          ) : surfaceMode === 'matrix' ? (
            <ExtractionMatrixPanel
              session={session}
              onInspectEvidence={(id) => setInspectedEvidenceId(id)}
              onOpenOverview={onOpenOverview}
              onOpenLibraryPassage={onOpenLibraryPassage}
              onInsertTableIntoManuscript={handleInsertTableIntoManuscript}
              onSessionUpdated={onSessionUpdated}
            />
          ) : surfaceMode === 'review' ? (
            <StormRoundtablePanel
              session={session}
              models={models}
              onInspectEvidence={(id) => setInspectedEvidenceId(id)}
              onApplyManuscriptPatch={handleApplyStormPatch}
              onSessionUpdated={onSessionUpdated}
            />
          ) : (
            <StudioMarkdownSourceEditor
              draftMarkdown={draftMarkdown}
              wordCount={wordCount}
              onChangeMarkdown={setDraftMarkdown}
              onSaveShortcut={() => void handleSave()}
            />
          )}

          <AnimatePresence>
            {showHistoryDrawer && (
              <RevisionHistoryDrawer
                councilId={session.id}
                currentMarkdown={draftMarkdown}
                onClose={() => setShowHistoryDrawer(false)}
                onRestored={(nextSession, snap) => {
                  handleRestoreSnapshot(nextSession, snap.markdown);
                  onSessionUpdated?.(nextSession);
                  showToast(`Restored "${snap.label}" (Rev ${snap.revision}).`, 3200);
                }}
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
          />
        </div>
      )}
    </div>
  );
});
