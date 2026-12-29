import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  BookOpen,
  Check,
  ChevronDown,
  Code2,
  Columns2,
  EyeOff,
  FileText,
  History,
  Maximize2,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  Upload,
  X,
} from 'lucide-react';
import { MessageAiIcon, SealCheckIcon, SentinelEyeIcon } from '../icons';
import type { LibraryDocument } from '../../council/client';
import type { CslStyleId } from '../../council/types';
import { COUNCIL_MOTION } from '../../design/motion';
import type { CouncilTheme } from '../../design/theme';
import {
  ActionTooltipContent,
  Button,
  Kbd,
  HoverMenu,
  HoverMenuGroupProvider,
  SegmentedControl,
  Spinner,
  Tooltip,
  TooltipProvider,
} from '../ui';
import { StudioExportMenu } from './StudioExportMenu';
import { StudioMoreMenu } from './StudioMoreMenu';
import { ProjectChapterSwitcher } from './ProjectChapterSwitcher';
import { useStudioFeatures } from './featurePanelRegistry';
import type {
  AutosaveStatus,
  ExportFormatKind,
  ReportFontStyle,
  ReportSurfaceMode,
  ReportTextScale,
  ReportWidthMeasure,
  RightPaneLayoutSize,
} from './studioTypes';

interface StudioToolbarProps {
  sessionId: string;
  surfaceMode: ReportSurfaceMode;
  onChangeSurfaceMode: (mode: ReportSurfaceMode) => void;
  readProgress: number;
  isDirty: boolean;
  autosaveStatus: AutosaveStatus;
  saving: boolean;
  savedToast: boolean;
  onRevertDraft: () => void;
  onSave: () => void;
  showHistoryDrawer: boolean;
  onToggleHistoryDrawer: () => void;
  showCommentsDrawer?: boolean;
  onToggleCommentsDrawer?: () => void;
  openCommentsCount?: number;
  showReferences: boolean;
  onToggleReferences: () => void;
  referencesCount: number;
  reviewerMode?: boolean;
  onToggleReviewerMode?: () => void;
  disagreementCount?: number;
  exportIncludeReferences: boolean;
  onToggleExportIncludeReferences: () => void;
  exportIncludeComments?: boolean;
  onToggleExportIncludeComments?: () => void;
  showExportMenu: boolean;
  onToggleExportMenu: () => void;
  onCloseExportMenu: () => void;
  copied: boolean;
  onCopyMarkdown: () => void;
  cslStyle: CslStyleId;
  onChangeCslStyle: (style: CslStyleId) => void;
  exportingFormat: string | null;
  onExportFormat: (kind: ExportFormatKind, filename: string) => void;
  onPrintPdf?: () => void;
  onPrintWithProvenance?: () => void;
  onOpenProtocol?: () => void;
  showMoreMenu: boolean;
  onToggleMoreMenu: () => void;
  onCloseMoreMenu: () => void;
  evidenceCount: number;
  citedEvidenceCount: number;
  headingsCount: number;
  blockTier4Sources: boolean;
  nliAuditBusy: boolean;
  auditBusy?: boolean;
  scholarlyToggleBusy: boolean;
  onRunFullNliAudit: () => void;
  onToggleScholarlyMode: () => void;
  showOutline: boolean;
  onToggleOutline: () => void;
  onEnterReadingMode: () => void;
  onOpenCitationsDossier: () => void;
  showStyleSection: boolean;
  onToggleStyleSection: () => void;
  theme?: CouncilTheme;
  onChangeTheme?: (theme: CouncilTheme) => void;
  fontStyle: ReportFontStyle;
  onChangeFontStyle: (style: ReportFontStyle) => void;
  textScale: ReportTextScale;
  onChangeTextScale: (scale: ReportTextScale) => void;
  widthMeasure: ReportWidthMeasure;
  onChangeWidthMeasure: (width: ReportWidthMeasure) => void;
  layoutSize: RightPaneLayoutSize;
  onChangeLayoutSize: (size: RightPaneLayoutSize) => void;
  sessionTitle?: string;
  onSelectSession?: (councilId: string) => void;
  activeFeatureDrawerId?: string | null;
  onToggleFeatureDrawer?: (featureId: string) => void;
  onOpenImportManuscript?: () => void;
  onOpenWholeThesisExport?: () => void;
  onOpenCustomCslStyles?: () => void;
  cslStylesVersion?: number;
  findReplaceOpen?: boolean;
  onToggleFindReplace?: () => void;
  focusWritingMode?: boolean;
  onEnterFocusMode?: () => void;
  libraryDocuments?: ReadonlyArray<LibraryDocument>;
  besideDraftOpen?: boolean;
  onOpenPdfBesideDraft?: (doc: LibraryDocument, page?: number) => void;
  onClosePdfBesideDraft?: () => void;
  readTimeLabel?: string;
  isScrolling?: boolean;
  onCreateMilestoneSnapshot?: () => void;
}

const SURFACE_TABS = [
  { id: 'document', label: 'Document', icon: FileText },
  { id: 'source', label: 'Markdown', icon: Code2 },
] as const;

export function StudioToolbar({
  sessionId,
  surfaceMode,
  onChangeSurfaceMode,
  readProgress,
  isDirty,
  autosaveStatus,
  saving,
  savedToast,
  onRevertDraft,
  onSave,
  showHistoryDrawer,
  onToggleHistoryDrawer,
  showCommentsDrawer = false,
  onToggleCommentsDrawer,
  openCommentsCount = 0,
  showReferences,
  onToggleReferences,
  referencesCount,
  reviewerMode = false,
  onToggleReviewerMode,
  disagreementCount = 0,
  exportIncludeReferences,
  onToggleExportIncludeReferences,
  exportIncludeComments = false,
  onToggleExportIncludeComments,
  showExportMenu,
  onToggleExportMenu,
  onCloseExportMenu,
  copied,
  onCopyMarkdown,
  cslStyle,
  onChangeCslStyle,
  exportingFormat,
  onExportFormat,
  onPrintPdf,
  onPrintWithProvenance,
  onOpenProtocol,
  showMoreMenu,
  onToggleMoreMenu,
  onCloseMoreMenu,
  evidenceCount,
  citedEvidenceCount,
  headingsCount,
  blockTier4Sources,
  nliAuditBusy,
  auditBusy,
  scholarlyToggleBusy,
  onRunFullNliAudit,
  onToggleScholarlyMode,
  showOutline,
  onToggleOutline,
  onEnterReadingMode,
  onOpenCitationsDossier,
  showStyleSection,
  onToggleStyleSection,
  theme,
  onChangeTheme,
  fontStyle,
  onChangeFontStyle,
  textScale,
  onChangeTextScale,
  widthMeasure,
  onChangeWidthMeasure,
  sessionTitle,
  onSelectSession,
  activeFeatureDrawerId = null,
  onToggleFeatureDrawer,
  onOpenImportManuscript,
  onOpenWholeThesisExport,
  onOpenCustomCslStyles,
  cslStylesVersion = 0,
  findReplaceOpen = false,
  onToggleFindReplace,
  focusWritingMode = false,
  onEnterFocusMode,
  libraryDocuments = [],
  besideDraftOpen = false,
  onOpenPdfBesideDraft,
  onClosePdfBesideDraft,
  readTimeLabel,
  isScrolling = false,
  onCreateMilestoneSnapshot,
}: StudioToolbarProps) {
  const [savedMuted, setSavedMuted] = useState(false);
  useEffect(() => {
    if (savedToast && !isDirty) {
      setSavedMuted(false);
      const t = window.setTimeout(() => setSavedMuted(true), 2000);
      return () => window.clearTimeout(t);
    }
    setSavedMuted(false);
  }, [savedToast, isDirty]);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [pdfPickerOpen, setPdfPickerOpen] = useState(false);
  const showDocControls = surfaceMode === 'document';
  const showSurfaceToggle = surfaceMode === 'document' || surfaceMode === 'source';
  const drawerFeatures = useStudioFeatures('drawer').filter((f) => f.id !== 'project-chapters');

  const activeFeature = activeFeatureDrawerId
    ? drawerFeatures.find((f) => f.id === activeFeatureDrawerId) ?? null
    : null;

  const activeToolLabel = activeFeature
    ? activeFeature.label
    : showHistoryDrawer
      ? 'History'
      : showCommentsDrawer
        ? 'Comments'
        : null;

  const handleCloseActiveTool = () => {
    if (activeFeature && onToggleFeatureDrawer) {
      onToggleFeatureDrawer(activeFeature.id);
    } else if (showHistoryDrawer) {
      onToggleHistoryDrawer();
    } else if (showCommentsDrawer && onToggleCommentsDrawer) {
      onToggleCommentsDrawer();
    }
  };

  return (
    <TooltipProvider delay={320} closeDelay={80}>
      <HoverMenuGroupProvider>
      <div
        data-testid="report-studio-toolbar"
        className="@container print-hide h-10 shrink-0 border-b border-border px-2.5 flex items-center justify-between gap-2 bg-surface relative z-40"
      >
        {showDocControls && readProgress > 0.5 && (
          <div
            aria-hidden="true"
            data-testid="report-reading-progress"
            className="pointer-events-none absolute left-0 right-0 bottom-0 h-[2px] bg-transparent overflow-hidden"
          >
            <div
              className="h-full bg-accent transition-[width] duration-75"
              style={{ width: `${readProgress}%` }}
            />
          </div>
        )}
        {showDocControls && readTimeLabel && (
          <div
            data-testid="report-read-time-pill"
            className={`pointer-events-none absolute left-1/2 -translate-x-1/2 -bottom-6 z-30 rounded-full border border-hairline bg-paper/95 backdrop-blur-xs px-2.5 py-0.5 text-[10.5px] font-mono tabular-nums text-ink-muted shadow-xs transition-opacity duration-200 ${
              isScrolling ? 'opacity-100' : 'opacity-0'
            }`}
          >
            {readTimeLabel}
          </div>
        )}

        {/* Left cluster: Compact icon-only Document/Markdown toggle (never clipped) + Chapters */}
        <div className="flex items-center gap-1.5 min-w-0 shrink-0 @[680px]:shrink">
          {showSurfaceToggle ? (
            <SegmentedControl<'document' | 'source'>
              value={surfaceMode === 'source' ? 'source' : 'document'}
              onChange={(next) => onChangeSurfaceMode(next)}
              ariaLabel="Manuscript view mode"
              layoutId="report-mode-pill"
              size="xs"
              iconOnly
              className="shrink-0"
              options={SURFACE_TABS.map(({ id, label, icon: Icon }) => ({
                value: id,
                label,
                ariaLabel: id === 'document' ? 'Document view' : 'Markdown source view',
                tooltip: (
                  <ActionTooltipContent
                    title={label}
                    description={
                      id === 'document'
                        ? 'Formatted manuscript editor'
                        : 'Raw Markdown source editor'
                    }
                  />
                ),
                testId: `report-surface-${id}`,
                icon: <Icon className="size-3.5" aria-hidden="true" />,
              }))}
            />
          ) : (
            <div className="min-w-0 text-xs font-medium text-muted-foreground truncate">
              {surfaceMode === 'matrix' ? 'Evidence Matrix' : 'Peer Review'}
            </div>
          )}

          <div className="hidden @[680px]:flex items-center min-w-0 overflow-hidden">
            <ProjectChapterSwitcher
              variant="toolbar"
              activeSessionId={sessionId}
              activeSessionTitle={sessionTitle}
              onSelectSession={onSelectSession}
              onOpenChaptersDrawer={
                onToggleFeatureDrawer ? () => onToggleFeatureDrawer('project-chapters') : undefined
              }
            />
          </div>
        </div>

        {/* Right cluster: Dirty state, primary toggles, unified Tools menu, Export, More */}
        <div className="flex items-center gap-0.5 @[640px]:gap-1 shrink-0">
          <AnimatePresence>
            {isDirty && (
              <motion.div
                initial={{ opacity: 0, x: 6 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 6 }}
                transition={COUNCIL_MOTION.springSnappy}
                className="flex items-center gap-1 mr-0.5"
              >
                {autosaveStatus !== 'idle' && (
                  <span
                    data-testid="manuscript-autosave-status"
                    className="hidden @[860px]:inline-flex items-center gap-1 text-2xs font-mono text-muted-foreground px-1.5 whitespace-nowrap"
                  >
                    {autosaveStatus === 'saving' ? (
                      <>
                        <Spinner size="xs" className="text-accent" />
                        <span>Saving…</span>
                      </>
                    ) : autosaveStatus === 'restored' ? (
                      <>
                        <Check className="size-3 text-accent" aria-hidden="true" />
                        <span>Restored</span>
                      </>
                    ) : (
                      <>
                        <Check className="size-3 text-signal-done" aria-hidden="true" />
                        <span>Draft saved</span>
                      </>
                    )}
                  </span>
                )}
                <Tooltip
                  side="bottom"
                  content={
                    <ActionTooltipContent
                      title="Revert Draft"
                      description="Discard unsaved local edits"
                    />
                  }
                >
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={onRevertDraft}
                    aria-label="Revert unsaved edits"
                  >
                    <RotateCcw className="size-3.5" aria-hidden="true" />
                  </Button>
                </Tooltip>
                <Button
                  variant="default"
                  size="xs"
                  onClick={onSave}
                  disabled={saving}
                  className="gap-1.5 whitespace-nowrap"
                >
                  <Save className="size-3.5" aria-hidden="true" />
                  <span>{saving ? 'Saving…' : 'Save'}</span>
                </Button>
              </motion.div>
            )}
          </AnimatePresence>

          {savedToast && !isDirty && (
            <button
              type="button"
              data-testid="studio-saved-snapshot-btn"
              onClick={() => (onCreateMilestoneSnapshot ? onCreateMilestoneSnapshot() : onSave())}
              title="Click to create a labeled milestone snapshot in Version History"
              className={`inline-flex items-center gap-1 text-xs font-medium px-1.5 py-0.5 rounded-md whitespace-nowrap transition-opacity duration-300 hover:opacity-100 hover:bg-recessed ${
                savedMuted ? 'text-ink-muted opacity-55' : 'text-signal-done opacity-100'
              }`}
            >
              <Check className="size-3.5" aria-hidden="true" />
              Saved
            </button>
          )}

          {showDocControls && (
            <>
              {onToggleReviewerMode && (
                <Tooltip
                  side="bottom"
                  content={
                    <ActionTooltipContent
                      title="Reviewer Mode"
                      description="Inspect sentence trust badges and claim support"
                    />
                  }
                >
                  <Button
                    variant={reviewerMode ? 'secondary' : 'ghost'}
                    size="xs"
                    onClick={onToggleReviewerMode}
                    aria-pressed={reviewerMode}
                    aria-label={reviewerMode ? 'Exit Reviewer Mode' : 'Open Reviewer Mode'}
                    data-testid="studio-toggle-reviewer-btn"
                    className={`gap-1.5 whitespace-nowrap ${
                      reviewerMode ? 'text-accent' : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <SealCheckIcon className="size-3.5" aria-hidden="true" />
                    <span className="hidden @[820px]:inline">Reviewer</span>
                    {disagreementCount > 0 && (
                      <span className="font-mono text-3xs tabular-nums px-1 rounded bg-error-tint text-signal-error">
                        {disagreementCount}
                      </span>
                    )}
                  </Button>
                </Tooltip>
              )}

              <Tooltip
                side="bottom"
                content={
                  <ActionTooltipContent
                    title={showReferences ? 'Hide Sources' : 'Show Sources'}
                    description="Toggle inline citations and source list"
                  />
                }
              >
                <Button
                  variant={!showReferences ? 'secondary' : 'ghost'}
                  size="xs"
                  onClick={onToggleReferences}
                  aria-pressed={!showReferences}
                  aria-label={
                    showReferences
                      ? `Hide sources (${referencesCount})`
                      : `Show sources (${referencesCount})`
                  }
                  data-testid="studio-toggle-references-btn"
                  className="gap-1.5 whitespace-nowrap shrink-0 text-muted-foreground hover:text-foreground"
                >
                  {showReferences ? (
                    <SentinelEyeIcon className="size-3.5" aria-hidden="true" />
                  ) : (
                    <EyeOff className="size-3.5" aria-hidden="true" />
                  )}
                  <span className="hidden @[720px]:inline">Sources</span>
                  <span className="font-mono text-[10.5px] tabular-nums opacity-75">
                    {referencesCount}
                  </span>
                </Button>
              </Tooltip>

              {onOpenPdfBesideDraft && (
                <HoverMenu
                  menuId="studio-read-pdf"
                  open={pdfPickerOpen}
                  onOpenChange={setPdfPickerOpen}
                  side="bottom"
                  align="end"
                  sideOffset={6}
                  collisionPadding={8}
                  ariaLabel="Open a Library paper beside draft"
                  popupClassName="w-[300px] max-w-[92vw] p-0 overflow-hidden border border-border-strong bg-surface shadow-xl"
                  trigger={
                    <Button
                      variant={besideDraftOpen ? 'secondary' : 'ghost'}
                      size="xs"
                      aria-pressed={besideDraftOpen}
                      aria-label="Open a Library paper beside draft"
                      data-testid="studio-read-pdf-btn"
                      className={`gap-1.5 whitespace-nowrap shrink-0 ${
                        besideDraftOpen
                          ? 'text-accent'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      <Columns2 className="size-3.5" aria-hidden="true" />
                      <span className="hidden @[780px]:inline">Read PDF</span>
                    </Button>
                  }
                >
                  <div data-testid="studio-read-pdf-popover">
                    <div className="px-3 py-2 border-b border-border bg-desk/50 flex items-center justify-between gap-2">
                      <span className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
                        Open Beside Draft
                      </span>
                      {besideDraftOpen && onClosePdfBesideDraft && (
                        <button
                          type="button"
                          onClick={() => {
                            onClosePdfBesideDraft();
                            setPdfPickerOpen(false);
                          }}
                          className="text-[11px] text-accent hover:underline"
                        >
                          Close split
                        </button>
                      )}
                    </div>
                    <div className="max-h-[300px] overflow-y-auto p-1.5 space-y-0.5">
                      {libraryDocuments.length === 0 ? (
                        <div className="px-2.5 py-4 text-center text-xs text-muted-foreground">
                          No papers in your Library yet. Import a PDF or DOI from Library first.
                        </div>
                      ) : (
                        libraryDocuments.slice(0, 30).map((doc) => (
                          <button
                            key={doc.id}
                            type="button"
                            data-testid={`studio-read-pdf-option-${doc.id}`}
                            onClick={() => {
                              onOpenPdfBesideDraft(doc, 1);
                              setPdfPickerOpen(false);
                            }}
                            className="w-full px-2.5 py-1.5 rounded-lg text-left hover:bg-recessed transition-colors flex items-center justify-between gap-2"
                          >
                            <span className="text-xs text-foreground truncate">
                              {doc.title || doc.filename}
                            </span>
                            {doc.year && (
                              <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground shrink-0">
                                {doc.year}
                              </span>
                            )}
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                </HoverMenu>
              )}

              {onToggleFindReplace && (
                <Tooltip
                  side="bottom"
                  content={
                    <ActionTooltipContent
                      title="Find & Replace"
                      description="Search and replace in this chapter or across all chapters"
                      shortcut="⌘F"
                    />
                  }
                >
                  <Button
                    variant={findReplaceOpen ? 'secondary' : 'ghost'}
                    size="xs"
                    onClick={onToggleFindReplace}
                    aria-pressed={findReplaceOpen}
                    aria-label="Find and replace"
                    data-testid="studio-find-replace-btn"
                    className={`hidden @[470px]:inline-flex gap-1 whitespace-nowrap shrink-0 ${
                      findReplaceOpen ? 'text-accent' : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Search className="size-3.5" aria-hidden="true" />
                    <span className="hidden @[960px]:inline">Find</span>
                  </Button>
                </Tooltip>
              )}

              {onEnterFocusMode && (
                <Tooltip
                  side="bottom"
                  content={
                    <ActionTooltipContent
                      title="Focus Writing Mode"
                      description="Distraction-free full-screen editable manuscript canvas"
                      shortcut="⌘⇧F"
                    />
                  }
                >
                  <Button
                    variant={focusWritingMode ? 'secondary' : 'ghost'}
                    size="xs"
                    onClick={onEnterFocusMode}
                    aria-pressed={focusWritingMode}
                    aria-label="Enter distraction-free Focus Writing Mode"
                    data-testid="studio-focus-mode-btn"
                    className={`hidden @[540px]:inline-flex gap-1 whitespace-nowrap shrink-0 ${
                      focusWritingMode ? 'text-accent' : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Maximize2 className="size-3.5" aria-hidden="true" />
                    <span className="hidden @[900px]:inline">Focus</span>
                  </Button>
                </Tooltip>
              )}

              <Tooltip
                side="bottom"
                content={
                  <ActionTooltipContent
                    title="Reading Mode"
                    description="Full-screen distraction-free reading view"
                    shortcut="Alt+R"
                  />
                }
              >
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={onEnterReadingMode}
                  aria-label="Enter distraction-free full-screen reading mode"
                  data-testid="studio-reading-mode-toggle"
                  className="hidden @[500px]:inline-flex gap-1.5 whitespace-nowrap shrink-0 text-muted-foreground hover:text-foreground"
                >
                  <BookOpen className="size-3.5" aria-hidden="true" />
                  <span className="hidden @[840px]:inline">Read</span>
                </Button>
              </Tooltip>

              <div className="hidden @[470px]:block h-4 w-px bg-border mx-0.5 shrink-0" aria-hidden="true" />

              {/* Active tool chip (shown when a drawer is open so user can see/close it immediately) */}
              {activeToolLabel && (
                <button
                  type="button"
                  onClick={handleCloseActiveTool}
                  title={`Close ${activeToolLabel}`}
                  className="inline-flex items-center gap-1 h-6 px-2 rounded-md bg-accent-tint/70 text-accent text-[11px] font-medium hover:bg-accent-tint transition-colors whitespace-nowrap shrink-0"
                >
                  <span className="max-w-[110px] truncate">{activeToolLabel}</span>
                  <X className="size-3 shrink-0" aria-hidden="true" />
                </button>
              )}

              {/* Unified Research & Audit Tools HoverMenu (auto drop-down/drop-up + safe triangle) */}
              <HoverMenu
                menuId="studio-tools"
                open={toolsOpen}
                onOpenChange={setToolsOpen}
                side="bottom"
                align="end"
                sideOffset={6}
                collisionPadding={8}
                ariaLabel="Research and audit tools"
                popupClassName="w-[310px] max-w-[92vw] p-0 overflow-hidden border border-border-strong bg-surface shadow-xl"
                trigger={
                  <Button
                    variant={toolsOpen || activeToolLabel ? 'secondary' : 'ghost'}
                    size="xs"
                    data-testid="studio-tools-menu-btn"
                    aria-label="Research and audit tools"
                    className="gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                    <span className="hidden @[600px]:inline">Tools</span>
                    {openCommentsCount > 0 && !activeToolLabel && (
                      <span className="font-mono text-[10px] tabular-nums px-1 rounded bg-warn-tint text-signal-warn">
                        {openCommentsCount}
                      </span>
                    )}
                    <ChevronDown
                      className={`size-3 text-muted-foreground transition-transform duration-150 ${
                        toolsOpen ? 'rotate-180' : ''
                      }`}
                      aria-hidden="true"
                    />
                  </Button>
                }
              >
                <div data-testid="studio-tools-popover">
                  <div className="px-3 py-2 border-b border-border bg-desk/40 flex items-center justify-between">
                    <span className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
                      Studio Tools
                    </span>
                    <span className="text-[10.5px] font-mono tabular-nums text-muted-foreground">
                      {drawerFeatures.length + (onToggleCommentsDrawer ? 2 : 1)} tools
                    </span>
                  </div>

                  <div className="max-h-[380px] overflow-y-auto p-1.5 space-y-0.5">
                    {/* Manuscript Review & History */}
                    <div className="px-2 pt-1 pb-0.5 text-[10px] font-mono uppercase tracking-[0.06em] text-muted-foreground/80">
                      Manuscript
                    </div>

                    {onToggleCommentsDrawer && (
                      <button
                        type="button"
                        onClick={() => {
                          onToggleCommentsDrawer();
                          setToolsOpen(false);
                        }}
                        aria-pressed={showCommentsDrawer}
                        data-testid="report-comments-btn"
                        className={`w-full px-2 py-1.5 rounded-lg flex items-start gap-2.5 text-left transition-colors ${
                          showCommentsDrawer
                            ? 'bg-accent-tint/60 text-foreground'
                            : 'hover:bg-recessed text-ink-secondary hover:text-foreground'
                        }`}
                      >
                        <MessageAiIcon className="size-3.5 mt-0.5 shrink-0 text-accent" aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] font-medium text-foreground">Comments</span>
                            {openCommentsCount > 0 && (
                              <span className="font-mono text-[10px] tabular-nums px-1.5 rounded bg-warn-tint text-signal-warn">
                                {openCommentsCount}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-muted-foreground leading-snug">
                            Review notes and suggested edits
                          </div>
                        </div>
                      </button>
                    )}

                    {onOpenImportManuscript && (
                      <button
                        type="button"
                        onClick={() => {
                          onOpenImportManuscript();
                          setToolsOpen(false);
                        }}
                        data-testid="studio-tools-import-manuscript-btn"
                        className="w-full px-2 py-1.5 rounded-lg flex items-start gap-2.5 text-left transition-colors hover:bg-recessed text-ink-secondary hover:text-foreground"
                      >
                        <Upload className="size-3.5 mt-0.5 shrink-0 text-accent" aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                          <div className="text-[12px] font-medium text-foreground">
                            Import Manuscript
                          </div>
                          <div className="text-[11px] text-muted-foreground leading-snug">
                            Open .docx, .md, or .tex into Draft Studio
                          </div>
                        </div>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        onToggleHistoryDrawer();
                        setToolsOpen(false);
                      }}
                      aria-pressed={showHistoryDrawer}
                      data-testid="report-history-btn"
                      className={`w-full px-2 py-1.5 rounded-lg flex items-start gap-2.5 text-left transition-colors ${
                        showHistoryDrawer
                          ? 'bg-accent-tint/60 text-foreground'
                          : 'hover:bg-recessed text-ink-secondary hover:text-foreground'
                      }`}
                    >
                      <History className="size-3.5 mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12px] font-medium text-foreground">Version History</span>
                          {showHistoryDrawer && <Check className="size-3.5 text-accent shrink-0" />}
                        </div>
                        <div className="text-[11px] text-muted-foreground leading-snug">
                          Browse saved snapshots and diffs
                        </div>
                      </div>
                    </button>

                    {/* Verification, Audit & Forensics Drawers */}
                    {onToggleFeatureDrawer && drawerFeatures.length > 0 && (
                      <>
                        <div className="px-2 pt-2 pb-0.5 text-[10px] font-mono uppercase tracking-[0.06em] text-muted-foreground/80 border-t border-border/60 mt-1">
                          Audit &amp; Analysis
                        </div>
                        {drawerFeatures.map((feat) => {
                          const Icon = feat.icon;
                          const active = activeFeatureDrawerId === feat.id;
                          return (
                            <button
                              key={feat.id}
                              type="button"
                              onClick={() => {
                                onToggleFeatureDrawer(feat.id);
                                setToolsOpen(false);
                              }}
                              aria-pressed={active}
                              data-testid={`studio-feature-btn-${feat.id}`}
                              className={`w-full px-2 py-1.5 rounded-lg flex items-start gap-2.5 text-left transition-colors ${
                                active
                                  ? 'bg-accent-tint/60 text-foreground'
                                  : 'hover:bg-recessed text-ink-secondary hover:text-foreground'
                              }`}
                            >
                              <Icon
                                className={`size-3.5 mt-0.5 shrink-0 ${
                                  active ? 'text-accent' : 'text-muted-foreground'
                                }`}
                                aria-hidden="true"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-[12px] font-medium text-foreground truncate">
                                    {feat.label}
                                  </span>
                                  <span className="inline-flex items-center gap-1 shrink-0">
                                    {feat.shortcut && (
                                      <Kbd className="text-[9.5px]">{feat.shortcut}</Kbd>
                                    )}
                                    {active && <Check className="size-3.5 text-accent" />}
                                  </span>
                                </div>
                                <div className="text-[11px] text-muted-foreground leading-snug">
                                  {feat.description}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </>
                    )}
                  </div>
                </div>
              </HoverMenu>

              <div className="h-4 w-px bg-border mx-0.5 shrink-0" aria-hidden="true" />
            </>
          )}

          <StudioExportMenu
            sessionId={sessionId}
            open={showExportMenu}
            onToggle={onToggleExportMenu}
            onClose={onCloseExportMenu}
            isDirty={isDirty}
            copied={copied}
            onCopyMarkdown={onCopyMarkdown}
            cslStyle={cslStyle}
            onChangeCslStyle={onChangeCslStyle}
            includeReferences={exportIncludeReferences}
            onToggleIncludeReferences={onToggleExportIncludeReferences}
            referencesCount={referencesCount}
            includeCommentsInShare={exportIncludeComments}
            onToggleIncludeCommentsInShare={onToggleExportIncludeComments}
            openCommentsCount={openCommentsCount}
            exportingFormat={exportingFormat}
            onExportFormat={onExportFormat}
            onPrintPdf={onPrintPdf}
            onPrintWithProvenance={onPrintWithProvenance}
            onOpenProtocol={onOpenProtocol}
            onOpenWholeThesisExport={onOpenWholeThesisExport}
            onOpenCustomCslStyles={onOpenCustomCslStyles}
            cslStylesVersion={cslStylesVersion}
          />

          <StudioMoreMenu
            open={showMoreMenu}
            onToggle={onToggleMoreMenu}
            onClose={onCloseMoreMenu}
            surfaceMode={surfaceMode}
            evidenceCount={evidenceCount}
            citedEvidenceCount={citedEvidenceCount}
            headingsCount={headingsCount}
            blockTier4Sources={blockTier4Sources}
            nliAuditBusy={nliAuditBusy}
            auditBusy={auditBusy}
            scholarlyToggleBusy={scholarlyToggleBusy}
            onRunFullNliAudit={onRunFullNliAudit}
            onToggleScholarlyMode={onToggleScholarlyMode}
            showOutline={showOutline}
            onToggleOutline={onToggleOutline}
            onEnterReadingMode={onEnterReadingMode}
            onEnterFocusMode={onEnterFocusMode}
            onToggleFindReplace={onToggleFindReplace}
            onOpenCitationsDossier={onOpenCitationsDossier}
            showStyleSection={showStyleSection}
            onToggleStyleSection={onToggleStyleSection}
            theme={theme}
            onChangeTheme={onChangeTheme}
            fontStyle={fontStyle}
            onChangeFontStyle={onChangeFontStyle}
            textScale={textScale}
            onChangeTextScale={onChangeTextScale}
            widthMeasure={widthMeasure}
            onChangeWidthMeasure={onChangeWidthMeasure}
          />
        </div>
      </div>
      </HoverMenuGroupProvider>
    </TooltipProvider>
  );
}
