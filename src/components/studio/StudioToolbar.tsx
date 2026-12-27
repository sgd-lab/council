import { AnimatePresence, motion } from 'motion/react';
import {
  BookOpen,
  Check,
  Code2,
  EyeOff,
  FileText,
  History,
  RotateCcw,
  Save,
} from 'lucide-react';
import { MessageAiIcon, SealCheckIcon, SentinelEyeIcon } from '../icons';
import type { CslStyleId } from '../../council/types';
import { COUNCIL_MOTION } from '../../design/motion';
import type { CouncilTheme } from '../../design/theme';
import { ActionTooltipContent, Button, Spinner, Tooltip, TooltipProvider } from '../ui';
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
}

/**
 * Only document/markdown view toggle lives here; Matrix and Review are switched
 * exclusively via the top RightPanelTabs strip so panel switchers are never duplicated.
 */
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
}: StudioToolbarProps) {
  const showDocControls = surfaceMode === 'document';
  const showSurfaceToggle = surfaceMode === 'document' || surfaceMode === 'source';
  const drawerFeatures = useStudioFeatures('drawer');

  return (
    <TooltipProvider delay={180} closeDelay={75}>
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

      <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
        {showSurfaceToggle ? (
          <div
            role="tablist"
            aria-label="Manuscript view mode"
            className="inline-flex items-center p-0.5 rounded-lg bg-recessed border border-border shrink-0"
          >
            {SURFACE_TABS.map(({ id, label, icon: Icon }) => {
              const active = surfaceMode === id;
              const tabDesc =
                id === 'document'
                  ? 'Formatted report editor'
                  : 'Raw Markdown source editor';
              return (
                <Tooltip
                  key={id}
                  side="bottom"
                  content={<ActionTooltipContent title={label} description={tabDesc} />}
                >
                  <button
                    role="tab"
                    aria-selected={active}
                    type="button"
                    aria-label={label}
                    data-testid={`report-surface-${id}`}
                    onClick={() => onChangeSurfaceMode(id)}
                    className={`relative inline-flex items-center gap-1.5 h-6 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
                      active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="report-mode-pill"
                        transition={COUNCIL_MOTION.springSnappy}
                        className="absolute inset-0 bg-surface-raised border border-border-strong rounded-md shadow-xs"
                        aria-hidden="true"
                      />
                    )}
                    <Icon className="size-3.5 relative z-10" aria-hidden="true" />
                    <span
                      className={`relative z-10 hidden ${isDirty ? '@[1060px]:inline' : '@[960px]:inline'}`}
                    >
                      {label}
                    </span>
                  </button>
                </Tooltip>
              );
            })}
          </div>
        ) : (
          <div className="min-w-0 text-xs font-medium text-muted-foreground truncate">
            {surfaceMode === 'matrix' ? 'Evidence Matrix' : 'Peer Review'}
          </div>
        )}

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

      <div className="flex items-center gap-0.5 shrink-0">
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
                      <span>Saving draft…</span>
                    </>
                  ) : autosaveStatus === 'restored' ? (
                    <>
                      <Check className="size-3 text-accent" aria-hidden="true" />
                      <span>Draft restored</span>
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
          <span className="inline-flex items-center gap-1 text-xs font-medium text-signal-done px-1.5 whitespace-nowrap">
            <Check className="size-3.5" aria-hidden="true" />
            Saved
          </span>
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
                  variant={reviewerMode ? 'default' : 'outline'}
                  size="xs"
                  onClick={onToggleReviewerMode}
                  aria-pressed={reviewerMode}
                  aria-label={reviewerMode ? 'Exit Reviewer Mode' : 'Open Reviewer Mode'}
                  data-testid="studio-toggle-reviewer-btn"
                  className="gap-1 whitespace-nowrap"
                >
                  <SealCheckIcon className="size-3.5" aria-hidden="true" />
                  <span className="hidden @[780px]:inline">Reviewer</span>
                  {disagreementCount > 0 && (
                    <span
                      className={`font-mono text-3xs tabular-nums px-1 rounded ${
                        reviewerMode
                          ? 'bg-primary-foreground/20 text-primary-foreground'
                          : 'bg-error-tint text-signal-error'
                      }`}
                    >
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
                variant={showReferences ? 'outline' : 'secondary'}
                size="xs"
                onClick={onToggleReferences}
                aria-pressed={!showReferences}
                aria-label={
                  showReferences
                    ? `Hide sources (${referencesCount})`
                    : `Show sources (${referencesCount})`
                }
                data-testid="studio-toggle-references-btn"
                className="gap-1 whitespace-nowrap shrink-0"
              >
                {showReferences ? (
                  <EyeOff className="size-3.5" aria-hidden="true" />
                ) : (
                  <SentinelEyeIcon className="size-3.5" aria-hidden="true" />
                )}
                <span className="hidden @[840px]:inline">
                  {showReferences ? 'Hide sources' : 'Show sources'}
                </span>
                <span className="hidden @[920px]:inline font-mono text-3xs tabular-nums">
                  ({referencesCount})
                </span>
                <span className="@[840px]:hidden font-mono text-3xs tabular-nums">{referencesCount}</span>
              </Button>
            </Tooltip>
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
                variant="outline"
                size="xs"
                onClick={onEnterReadingMode}
                aria-label="Enter distraction-free full-screen reading mode"
                data-testid="studio-reading-mode-toggle"
                className="gap-1 whitespace-nowrap shrink-0"
              >
                <BookOpen className="size-3.5" aria-hidden="true" />
                <span className="hidden @[840px]:inline @[960px]:hidden">Read</span>
                <span className="hidden @[960px]:inline">Reading mode</span>
              </Button>
            </Tooltip>
            {onToggleCommentsDrawer && (
              <Tooltip
                side="bottom"
                content={
                  <ActionTooltipContent
                    title="Comments"
                    description="View review notes and suggested edits"
                  />
                }
              >
                <Button
                  variant={showCommentsDrawer ? 'secondary' : 'outline'}
                  size="xs"
                  onClick={onToggleCommentsDrawer}
                  aria-pressed={showCommentsDrawer}
                  aria-label="Review comments and suggestions"
                  data-testid="report-comments-btn"
                  className="gap-1 whitespace-nowrap shrink-0"
                >
                  <MessageAiIcon className="size-3.5" aria-hidden="true" />
                  <span className="hidden 2xl:inline">Comments</span>
                  {openCommentsCount > 0 && (
                    <span className="font-mono text-3xs tabular-nums px-1 rounded bg-warn-tint text-signal-warn">
                      {openCommentsCount}
                    </span>
                  )}
                </Button>
              </Tooltip>
            )}
            <Tooltip
              side="bottom"
              content={
                <ActionTooltipContent
                  title="Version History"
                  description="Browse saved snapshots and diffs"
                />
              }
            >
              <Button
                variant={showHistoryDrawer ? 'secondary' : 'ghost'}
                size="icon-xs"
                onClick={onToggleHistoryDrawer}
                aria-pressed={showHistoryDrawer}
                aria-label="Version history"
                data-testid="report-history-btn"
                className="shrink-0"
              >
                <History className="size-3.5" aria-hidden="true" />
              </Button>
            </Tooltip>
            {onToggleFeatureDrawer &&
              drawerFeatures
                .filter((feat) => feat.id !== 'project-chapters')
                .map((feat) => {
                  const Icon = feat.icon;
                  const active = activeFeatureDrawerId === feat.id;
                  return (
                    <Tooltip
                      key={feat.id}
                      side="bottom"
                      content={
                        <ActionTooltipContent
                          title={feat.label}
                          description={feat.description}
                          shortcut={feat.shortcut}
                        />
                      }
                    >
                      <Button
                        variant={active ? 'secondary' : 'ghost'}
                        size="icon-xs"
                        onClick={() => onToggleFeatureDrawer(feat.id)}
                        aria-pressed={active}
                        aria-label={feat.label}
                        data-testid={`studio-feature-btn-${feat.id}`}
                        className="shrink-0"
                      >
                        <Icon className="size-3.5" aria-hidden="true" />
                      </Button>
                    </Tooltip>
                  );
                })}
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
    </TooltipProvider>
  );
}
