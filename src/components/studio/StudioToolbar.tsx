import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  BookOpen,
  Check,
  ChevronDown,
  Code2,
  Columns2,
  EyeOff,
  FileSearch,
  FileText,
  History,
  ListTree,
  Loader2,
  Maximize2,
  Minimize2,
  RotateCcw,
  Save,
  Scale,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Table2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import {
  BooksMethodIcon,
  MessageAiIcon,
  SealCheckIcon,
  SentinelEyeIcon,
  TopologyStarIcon,
} from '../icons';
import type { LibraryDocument } from '../../council/client';
import type { CslStyleId } from '../../council/types';
import type { RightPanelTabId } from '../../stores/uiLayoutStore';
import { COUNCIL_MOTION } from '../../design/motion';
import type { CouncilTheme } from '../../design/theme';
import { cn } from '../../lib/utils';
import {
  ActionTooltipContent,
  Button,
  Kbd,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SegmentedControl,
  Spinner,
  Tooltip,
  TooltipProvider,
} from '../ui';
import { StudioExportMenu } from './StudioExportMenu';
import { StudioMoreMenu } from './StudioMoreMenu';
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
  activeRightPanelTab?: RightPanelTabId;
  onSelectRightPanelTab?: (tab: RightPanelTabId) => void;
  hasPdfDoc?: boolean;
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
  pinnedFormatBar?: boolean;
  onTogglePinnedFormatBar?: () => void;
  libraryDocuments?: ReadonlyArray<LibraryDocument>;
  besideDraftOpen?: boolean;
  onOpenPdfBesideDraft?: (doc: LibraryDocument, page?: number) => void;
  onClosePdfBesideDraft?: () => void;
}

const SURFACE_TABS = [
  { id: 'document', label: 'Document', icon: FileText },
  { id: 'source', label: 'Markdown', icon: Code2 },
] as const;

const CORE_STUDIO_TABS = [
  { id: 'report', label: 'Report', shortcut: '1', icon: FileText },
  { id: 'matrix', label: 'Matrix', shortcut: '2', icon: Table2 },
  { id: 'pdf', label: 'PDF', shortcut: '3', icon: FileSearch },
] as const;

export function StudioToolbar({
  sessionId,
  surfaceMode,
  onChangeSurfaceMode,
  activeRightPanelTab = 'report',
  onSelectRightPanelTab,
  hasPdfDoc = false,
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
  theme,
  onChangeTheme,
  fontStyle,
  onChangeFontStyle,
  textScale,
  onChangeTextScale,
  widthMeasure,
  onChangeWidthMeasure,
  layoutSize,
  onChangeLayoutSize,
  activeFeatureDrawerId = null,
  onToggleFeatureDrawer,
  onOpenImportManuscript,
  onOpenWholeThesisExport,
  onOpenCustomCslStyles,
  cslStylesVersion = 0,
  onToggleFindReplace,
  onEnterFocusMode,
  pinnedFormatBar = false,
  onTogglePinnedFormatBar,
  libraryDocuments = [],
  besideDraftOpen = false,
  onOpenPdfBesideDraft,
  onClosePdfBesideDraft,
}: StudioToolbarProps) {
  const [toolsOpen, setToolsOpen] = useState(false);
  const [pdfPickerOpen, setPdfPickerOpen] = useState(false);
  const showDocControls = surfaceMode === 'document';
  const showSurfaceToggle = surfaceMode === 'document' || surfaceMode === 'source';
  const drawerFeatures = useStudioFeatures('drawer');
  const busyAudit = Boolean(nliAuditBusy || auditBusy);

  const verifyDrawerIds = new Set([
    'draft-audit',
    'quote-guard',
    'statistical-forensics',
    'disagreements',
    'term-drift',
  ]);
  const verifyDrawers = drawerFeatures.filter((f) => verifyDrawerIds.has(f.id));
  const workflowDrawers = drawerFeatures.filter((f) => !verifyDrawerIds.has(f.id));

  const activeFeature = activeFeatureDrawerId
    ? drawerFeatures.find((f) => f.id === activeFeatureDrawerId) ?? null
    : null;

  const activeToolLabel = activeFeature
    ? activeFeature.label
    : reviewerMode
      ? 'Reviewer'
      : showHistoryDrawer
        ? 'History'
        : showCommentsDrawer
          ? 'Comments'
          : null;

  const handleCloseActiveTool = () => {
    if (activeFeature && onToggleFeatureDrawer) {
      onToggleFeatureDrawer(activeFeature.id);
    } else if (reviewerMode && onToggleReviewerMode) {
      onToggleReviewerMode();
    } else if (showHistoryDrawer) {
      onToggleHistoryDrawer();
    } else if (showCommentsDrawer && onToggleCommentsDrawer) {
      onToggleCommentsDrawer();
    }
  };

  return (
    <TooltipProvider delay={180} closeDelay={75}>
      <div
        data-testid="report-studio-toolbar"
        className="@container print-hide h-[42px] shrink-0 border-b border-border px-2.5 flex items-center justify-between gap-2 bg-surface relative z-40"
      >
        {showDocControls && readProgress > 0.5 && (
          <div
            aria-hidden="true"
            data-testid="report-reading-progress"
            className="pointer-events-none absolute left-0 right-0 bottom-0 h-[1.5px] bg-transparent overflow-hidden"
          >
            <div
              className="h-full bg-accent transition-[width] duration-75"
              style={{ width: `${readProgress}%` }}
            />
          </div>
        )}

        {/* Left cluster: Core 3 Studio tabs (Report · Matrix · PDF) + compact Doc/Markdown & Outline toggles */}
        <div className="flex items-center gap-1.5 min-w-0 h-full shrink-0">
          {onSelectRightPanelTab && (
            <>
              <div
                role="tablist"
                aria-label="Research studio views"
                className="flex items-center gap-0.5 h-full shrink-0"
              >
                {CORE_STUDIO_TABS.map((tab) => {
                  const Icon = tab.icon;
                  const active = activeRightPanelTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => onSelectRightPanelTab(tab.id)}
                      title={`${tab.label} (Ctrl+${tab.shortcut})`}
                      data-testid={`right-panel-tab-${tab.id}`}
                      className={cn(
                        'relative h-full px-2 inline-flex items-center gap-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
                        active
                          ? 'text-foreground'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                      <span className="hidden @[440px]:inline">{tab.label}</span>
                      {tab.id === 'pdf' && hasPdfDoc && !active && (
                        <span className="font-mono text-[10px] text-accent">·</span>
                      )}
                      {active && (
                        <span
                          aria-hidden="true"
                          className="absolute inset-x-1.5 bottom-0 h-[1.5px] rounded-full bg-foreground"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="h-4 w-px bg-border mx-0.5 shrink-0" aria-hidden="true" />
            </>
          )}

          {showSurfaceToggle && (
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
          )}

          {showDocControls && headingsCount > 0 && (
            <Tooltip
              side="bottom"
              content={
                <ActionTooltipContent
                  title={showOutline ? 'Hide Outline' : 'Show Outline'}
                  description="Toggle manuscript section outline"
                />
              }
            >
              <Button
                variant={showOutline ? 'secondary' : 'ghost'}
                size="icon-xs"
                onClick={onToggleOutline}
                aria-pressed={showOutline}
                aria-label={showOutline ? 'Hide document outline' : 'Show document outline'}
                data-testid="studio-outline-toggle-btn"
                className={cn(
                  'shrink-0',
                  showOutline ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <ListTree className="size-3.5" aria-hidden="true" />
              </Button>
            </Tooltip>
          )}
        </div>

        {/* Right cluster: Dirty Save/Revert, Active Mode Exit, Sources, Read PDF, unified Tools ▾, Aa, Export */}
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
                    className="hidden @[880px]:inline-flex items-center gap-1 text-2xs font-mono text-muted-foreground px-1 whitespace-nowrap"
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
                        <span>Saved</span>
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
                  className="gap-1 whitespace-nowrap"
                >
                  <Save className="size-3.5" aria-hidden="true" />
                  <span>{saving ? 'Saving…' : 'Save'}</span>
                </Button>
              </motion.div>
            )}
          </AnimatePresence>

          {savedToast && !isDirty && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-signal-done px-1.5 whitespace-nowrap">
              <Check className="size-3.5" aria-hidden="true" />
              Saved
            </span>
          )}

          {showDocControls && (
            <>
              {/* Active mode / drawer exit chip (appears only when Reviewer or a tool drawer is open) */}
              {activeToolLabel && (
                <button
                  type="button"
                  onClick={handleCloseActiveTool}
                  title={`Close ${activeToolLabel}`}
                  data-testid="studio-active-tool-chip"
                  className="inline-flex items-center gap-1 h-6 px-2 rounded-md bg-accent-tint/70 text-accent text-[11px] font-medium hover:bg-accent-tint transition-colors whitespace-nowrap shrink-0"
                >
                  <span className="max-w-[96px] truncate">{activeToolLabel}</span>
                  <X className="size-3 shrink-0" aria-hidden="true" />
                </button>
              )}

              {(referencesCount > 0 || !showReferences) && (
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
                    className="gap-1 whitespace-nowrap shrink-0 text-muted-foreground hover:text-foreground"
                  >
                    {showReferences ? (
                      <SentinelEyeIcon className="size-3.5" aria-hidden="true" />
                    ) : (
                      <EyeOff className="size-3.5" aria-hidden="true" />
                    )}
                    <span className="hidden @[740px]:inline">Sources</span>
                    <span className="font-mono text-[10.5px] tabular-nums opacity-75">
                      {referencesCount}
                    </span>
                  </Button>
                </Tooltip>
              )}

              {onOpenPdfBesideDraft && (
                <Popover open={pdfPickerOpen} onOpenChange={setPdfPickerOpen}>
                  <PopoverTrigger
                    render={
                      <Button
                        variant={besideDraftOpen ? 'secondary' : 'ghost'}
                        size="xs"
                        aria-pressed={besideDraftOpen}
                        aria-label="Open a Library paper beside draft"
                        data-testid="studio-read-pdf-btn"
                        className={cn(
                          'gap-1 whitespace-nowrap shrink-0',
                          besideDraftOpen
                            ? 'text-accent'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      />
                    }
                  >
                    <Columns2 className="size-3.5" aria-hidden="true" />
                    <span className="hidden @[800px]:inline">Read PDF</span>
                  </PopoverTrigger>
                  <PopoverPopup
                    side="bottom"
                    align="end"
                    sideOffset={6}
                    data-testid="studio-read-pdf-popover"
                    className="w-[300px] max-w-[92vw] p-0 overflow-hidden border border-border-strong bg-surface shadow-xl"
                  >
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
                  </PopoverPopup>
                </Popover>
              )}

              {/* Unified Tools Popover: Verify & Audit · Manuscript & Workflow · View & Reading */}
              <Popover open={toolsOpen} onOpenChange={setToolsOpen}>
                <PopoverTrigger
                  render={
                    <Button
                      variant={toolsOpen || activeToolLabel ? 'secondary' : 'ghost'}
                      size="xs"
                      data-testid="studio-tools-menu-btn"
                      aria-label="Research, verification, and view tools"
                      className="gap-1 whitespace-nowrap shrink-0 relative"
                    />
                  }
                >
                  <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                  <span className="hidden @[560px]:inline">Tools</span>
                  {openCommentsCount > 0 && !activeToolLabel && (
                    <span className="font-mono text-[10px] tabular-nums text-signal-warn">
                      {openCommentsCount}
                    </span>
                  )}
                  <ChevronDown
                    className={`size-3 text-muted-foreground transition-transform duration-150 ${
                      toolsOpen ? 'rotate-180' : ''
                    }`}
                    aria-hidden="true"
                  />
                </PopoverTrigger>

                <PopoverPopup
                  side="bottom"
                  align="end"
                  sideOffset={6}
                  data-testid="studio-tools-popover"
                  className="w-[324px] max-w-[92vw] p-0 overflow-hidden border border-border-strong bg-surface shadow-xl"
                >
                  <div className="max-h-[74vh] overflow-y-auto p-1.5 space-y-1">
                    {/* Group 1: Verify & Audit */}
                    <div className="px-2 pt-1 pb-0.5 text-[10px] font-mono uppercase tracking-[0.06em] text-muted-foreground/80">
                      Verify &amp; Audit
                    </div>

                    {onSelectRightPanelTab && (
                      <button
                        type="button"
                        data-testid="tools-open-adversarial-review"
                        onClick={() => {
                          onSelectRightPanelTab('storm');
                          setToolsOpen(false);
                        }}
                        className="w-full px-2 py-1.5 rounded-lg flex items-start gap-2.5 text-left transition-colors hover:bg-recessed text-ink-secondary hover:text-foreground"
                      >
                        <Users className="size-3.5 mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                          <div className="text-[12px] font-medium text-foreground">Adversarial Review</div>
                          <div className="text-[11px] text-muted-foreground leading-snug">
                            Multi-perspective interrogation and blind-spot discovery
                          </div>
                        </div>
                      </button>
                    )}

                    {onToggleReviewerMode && (
                      <button
                        type="button"
                        onClick={() => {
                          onToggleReviewerMode();
                          setToolsOpen(false);
                        }}
                        aria-pressed={reviewerMode}
                        data-testid="studio-toggle-reviewer-btn"
                        className={cn(
                          'w-full px-2 py-1.5 rounded-lg flex items-start gap-2.5 text-left transition-colors',
                          reviewerMode
                            ? 'bg-accent-tint/60 text-foreground'
                            : 'hover:bg-recessed text-ink-secondary hover:text-foreground',
                        )}
                      >
                        <Scale className="size-3.5 mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] font-medium text-foreground">Claim Provenance</span>
                            <span className="inline-flex items-center gap-1.5">
                              {disagreementCount > 0 && (
                                <span className="font-mono text-[10px] tabular-nums text-signal-error">
                                  {disagreementCount} flagged
                                </span>
                              )}
                              {reviewerMode && <Check className="size-3.5 text-accent" />}
                            </span>
                          </div>
                          <div className="text-[11px] text-muted-foreground leading-snug">
                            Inspect sentence trust scores and inline citation grounding
                          </div>
                        </div>
                      </button>
                    )}

                    {evidenceCount > 0 && (
                      <button
                        type="button"
                        disabled={busyAudit}
                        data-testid="run-full-nli-audit-btn"
                        onClick={() => {
                          setToolsOpen(false);
                          onRunFullNliAudit();
                        }}
                        className="w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors hover:bg-recessed text-ink-secondary hover:text-foreground disabled:opacity-50"
                      >
                        <span className="inline-flex items-center gap-2.5 min-w-0">
                          {busyAudit ? (
                            <Loader2 className="size-3.5 shrink-0 council-spinner-step text-signal-done" aria-hidden="true" />
                          ) : (
                            <SealCheckIcon className="size-3.5 shrink-0 text-signal-done" aria-hidden="true" />
                          )}
                          <span className="text-[12px] font-medium text-foreground truncate">
                            {busyAudit ? 'Running NLI Audit…' : 'Run Full NLI Audit'}
                          </span>
                        </span>
                        <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground shrink-0">
                          {evidenceCount} src
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={blockTier4Sources}
                      disabled={scholarlyToggleBusy}
                      data-testid="scholarly-mode-toggle"
                      onClick={onToggleScholarlyMode}
                      className="w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors hover:bg-recessed text-ink-secondary hover:text-foreground disabled:opacity-50"
                    >
                      <span className="inline-flex items-center gap-2.5 min-w-0">
                        <ShieldAlert
                          className={cn(
                            'size-3.5 shrink-0',
                            blockTier4Sources ? 'text-signal-done' : 'text-muted-foreground',
                          )}
                          aria-hidden="true"
                        />
                        <span className="text-[12px] font-medium text-foreground truncate">
                          Scholarly Tier-4 Lock
                        </span>
                      </span>
                      <span
                        className={cn(
                          'font-mono text-[10px] px-1.5 py-0.5 rounded border',
                          blockTier4Sources
                            ? 'bg-done-tint text-signal-done border-done-border'
                            : 'bg-desk text-muted-foreground border-hairline',
                        )}
                      >
                        {blockTier4Sources ? 'ON' : 'OFF'}
                      </span>
                    </button>

                    {onToggleFeatureDrawer &&
                      verifyDrawers.map((feat) => {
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
                            className={cn(
                              'w-full px-2 py-1.5 rounded-lg flex items-start gap-2.5 text-left transition-colors',
                              active
                                ? 'bg-accent-tint/60 text-foreground'
                                : 'hover:bg-recessed text-ink-secondary hover:text-foreground',
                            )}
                          >
                            <Icon
                              className={cn(
                                'size-3.5 mt-0.5 shrink-0',
                                active ? 'text-accent' : 'text-muted-foreground',
                              )}
                              aria-hidden="true"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[12px] font-medium text-foreground truncate">
                                  {feat.label}
                                </span>
                                <span className="inline-flex items-center gap-1 shrink-0">
                                  {feat.shortcut && <Kbd className="text-[9.5px]">{feat.shortcut}</Kbd>}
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

                    {/* Group 2: Manuscript & Workflow */}
                    <div className="px-2 pt-2 pb-0.5 text-[10px] font-mono uppercase tracking-[0.06em] text-muted-foreground/80 border-t border-border/60 mt-1">
                      Manuscript &amp; Workflow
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
                        className={cn(
                          'w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors',
                          showCommentsDrawer
                            ? 'bg-accent-tint/60 text-foreground'
                            : 'hover:bg-recessed text-ink-secondary hover:text-foreground',
                        )}
                      >
                        <span className="inline-flex items-center gap-2.5 min-w-0">
                          <MessageAiIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span className="text-[12px] font-medium text-foreground">Comments &amp; Suggestions</span>
                        </span>
                        {openCommentsCount > 0 && (
                          <span className="font-mono text-[10px] tabular-nums text-signal-warn">
                            {openCommentsCount}
                          </span>
                        )}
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
                      className={cn(
                        'w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors',
                        showHistoryDrawer
                          ? 'bg-accent-tint/60 text-foreground'
                          : 'hover:bg-recessed text-ink-secondary hover:text-foreground',
                      )}
                    >
                      <span className="inline-flex items-center gap-2.5 min-w-0">
                        <History className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="text-[12px] font-medium text-foreground">Version History</span>
                      </span>
                      {showHistoryDrawer && <Check className="size-3.5 text-accent shrink-0" />}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setToolsOpen(false);
                        onOpenCitationsDossier();
                      }}
                      className="w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors hover:bg-recessed text-ink-secondary hover:text-foreground"
                    >
                      <span className="inline-flex items-center gap-2.5 min-w-0">
                        <BooksMethodIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="text-[12px] font-medium text-foreground">Citations Dossier</span>
                      </span>
                      <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
                        {citedEvidenceCount}
                      </span>
                    </button>

                    {onSelectRightPanelTab && (
                      <button
                        type="button"
                        data-testid="tools-open-research-agents"
                        onClick={() => {
                          onSelectRightPanelTab('subagents');
                          setToolsOpen(false);
                        }}
                        className="w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors hover:bg-recessed text-ink-secondary hover:text-foreground"
                      >
                        <span className="inline-flex items-center gap-2.5 min-w-0">
                          <TopologyStarIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span className="text-[12px] font-medium text-foreground">Research Agents</span>
                        </span>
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
                        className="w-full px-2 py-1.5 rounded-lg flex items-center gap-2.5 text-left transition-colors hover:bg-recessed text-ink-secondary hover:text-foreground"
                      >
                        <Upload className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="text-[12px] font-medium text-foreground">Import Manuscript</span>
                      </button>
                    )}

                    {onToggleFeatureDrawer &&
                      workflowDrawers.map((feat) => {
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
                            className={cn(
                              'w-full px-2 py-1.5 rounded-lg flex items-start gap-2.5 text-left transition-colors',
                              active
                                ? 'bg-accent-tint/60 text-foreground'
                                : 'hover:bg-recessed text-ink-secondary hover:text-foreground',
                            )}
                          >
                            <Icon
                              className={cn(
                                'size-3.5 mt-0.5 shrink-0',
                                active ? 'text-accent' : 'text-muted-foreground',
                              )}
                              aria-hidden="true"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[12px] font-medium text-foreground truncate">
                                  {feat.label}
                                </span>
                                <span className="inline-flex items-center gap-1 shrink-0">
                                  {feat.shortcut && <Kbd className="text-[9.5px]">{feat.shortcut}</Kbd>}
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

                    {/* Group 3: View & Reading */}
                    <div className="px-2 pt-2 pb-0.5 text-[10px] font-mono uppercase tracking-[0.06em] text-muted-foreground/80 border-t border-border/60 mt-1">
                      View &amp; Reading
                    </div>

                    {onToggleFindReplace && (
                      <button
                        type="button"
                        data-testid="studio-find-replace-btn"
                        onClick={() => {
                          setToolsOpen(false);
                          onToggleFindReplace();
                        }}
                        className="w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors hover:bg-recessed text-ink-secondary hover:text-foreground"
                      >
                        <span className="inline-flex items-center gap-2.5 min-w-0">
                          <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span className="text-[12px] font-medium text-foreground">Find &amp; Replace</span>
                        </span>
                        <Kbd className="text-[9.5px]">⌘F</Kbd>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setToolsOpen(false);
                        onChangeLayoutSize(layoutSize === 'full' ? 'split' : 'full');
                      }}
                      data-testid="studio-toggle-fullwidth-btn"
                      className="w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors hover:bg-recessed text-ink-secondary hover:text-foreground"
                    >
                      <span className="inline-flex items-center gap-2.5 min-w-0">
                        {layoutSize === 'full' ? (
                          <Minimize2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                        ) : (
                          <Maximize2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                        )}
                        <span className="text-[12px] font-medium text-foreground">
                          {layoutSize === 'full' ? 'Restore Split View' : 'Expand Studio Full-Width'}
                        </span>
                      </span>
                    </button>

                    {onEnterFocusMode && (
                      <button
                        type="button"
                        data-testid="studio-focus-mode-btn"
                        onClick={() => {
                          setToolsOpen(false);
                          onEnterFocusMode();
                        }}
                        className="w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors hover:bg-recessed text-ink-secondary hover:text-foreground"
                      >
                        <span className="inline-flex items-center gap-2.5 min-w-0">
                          <Maximize2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span className="text-[12px] font-medium text-foreground">Focus Writing Mode</span>
                        </span>
                        <Kbd className="text-[9.5px]">⌘⇧F</Kbd>
                      </button>
                    )}

                    <button
                      type="button"
                      data-testid="enter-reading-mode-btn"
                      onClick={() => {
                        setToolsOpen(false);
                        onEnterReadingMode();
                      }}
                      className="w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors hover:bg-recessed text-ink-secondary hover:text-foreground"
                    >
                      <span className="inline-flex items-center gap-2.5 min-w-0">
                        <BookOpen className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="text-[12px] font-medium text-foreground">Reading Mode</span>
                      </span>
                      <Kbd className="text-[9.5px]">Alt+R</Kbd>
                    </button>
                  </div>
                </PopoverPopup>
              </Popover>
            </>
          )}

          <StudioMoreMenu
            open={showMoreMenu}
            onToggle={onToggleMoreMenu}
            onClose={onCloseMoreMenu}
            theme={theme}
            onChangeTheme={onChangeTheme}
            fontStyle={fontStyle}
            onChangeFontStyle={onChangeFontStyle}
            textScale={textScale}
            onChangeTextScale={onChangeTextScale}
            widthMeasure={widthMeasure}
            onChangeWidthMeasure={onChangeWidthMeasure}
            pinnedFormatBar={pinnedFormatBar}
            onTogglePinnedFormatBar={onTogglePinnedFormatBar}
          />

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
        </div>
      </div>
    </TooltipProvider>
  );
}
