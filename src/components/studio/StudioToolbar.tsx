import { AnimatePresence, motion } from 'motion/react';
import {
  Check,
  Code2,
  Eye,
  EyeOff,
  FileText,
  History,
  Loader2,
  Maximize2,
  MessageSquare,
  Minimize2,
  RotateCcw,
  Save,
  Scale,
  ShieldCheck,
  Table2,
} from 'lucide-react';
import type { CslStyleId } from '../../council/types';
import { COUNCIL_MOTION } from '../../design/motion';
import type { CouncilTheme } from '../../design/theme';
import { StudioExportMenu } from './StudioExportMenu';
import { StudioMoreMenu } from './StudioMoreMenu';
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
}

const SURFACE_TABS = [
  { id: 'document', label: 'Document', icon: FileText },
  { id: 'matrix', label: 'Matrix', icon: Table2 },
  { id: 'review', label: 'Review', icon: Scale },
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
  layoutSize,
  onChangeLayoutSize,
}: StudioToolbarProps) {
  return (
    <div
      data-testid="report-studio-toolbar"
      className="print-hide min-h-11 shrink-0 border-b border-hairline px-2.5 sm:px-3.5 py-1.5 sm:py-0 flex items-center justify-between gap-2 bg-paper relative z-30 overflow-x-auto no-scrollbar"
    >
      {surfaceMode === 'document' && readProgress > 0.5 && (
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

      <div
        role="tablist"
        aria-label="Report studio surface"
        className="inline-flex items-center p-0.5 rounded-lg bg-desk border border-hairline shrink-0"
      >
        {SURFACE_TABS.map(({ id, label, icon: Icon }) => {
          const active = surfaceMode === id;
          return (
            <button
              key={id}
              role="tab"
              aria-selected={active}
              type="button"
              data-testid={`report-surface-${id}`}
              onClick={() => onChangeSurfaceMode(id)}
              className={`relative inline-flex items-center gap-1.5 px-2.5 py-1 text-[11.5px] font-medium rounded-[6px] transition-colors whitespace-nowrap shrink-0 ${
                active ? 'text-ink' : 'text-ink-muted hover:text-ink'
              }`}
            >
              {active && (
                <motion.span
                  layoutId="report-mode-pill"
                  transition={COUNCIL_MOTION.springSnappy}
                  className="absolute inset-0 bg-elevated border border-hairline-strong rounded-[6px] shadow-xs"
                  aria-hidden="true"
                />
              )}
              <Icon className="w-3.5 h-3.5 relative z-10" aria-hidden="true" />
              <span className="relative z-10 hidden sm:inline">{label}</span>
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-1 shrink-0">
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
                  className="hidden sm:inline-flex items-center gap-1 text-[11px] font-mono text-ink-muted px-1.5 whitespace-nowrap"
                >
                  {autosaveStatus === 'saving' ? (
                    <>
                      <Loader2 className="w-3 h-3 animate-spin text-accent" aria-hidden="true" />
                      <span>Saving draft…</span>
                    </>
                  ) : autosaveStatus === 'restored' ? (
                    <>
                      <Check className="w-3 h-3 text-accent" aria-hidden="true" />
                      <span>Draft restored</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-3 h-3 text-signal-done" aria-hidden="true" />
                      <span>Draft saved</span>
                    </>
                  )}
                </span>
              )}
              <button
                type="button"
                onClick={onRevertDraft}
                title="Revert unsaved edits"
                aria-label="Revert unsaved edits"
                className="p-1.5 text-ink-muted hover:text-ink rounded-lg hover:bg-recessed transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <motion.button
                type="button"
                whileTap={COUNCIL_MOTION.tactileTap}
                onClick={onSave}
                disabled={saving}
                className="btn-ink inline-flex items-center gap-1.5 px-2.5 py-1 text-[11.5px] font-medium rounded-lg disabled:opacity-50 whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{saving ? 'Saving…' : 'Save'}</span>
              </motion.button>
            </motion.div>
          )}
        </AnimatePresence>

        {savedToast && !isDirty && (
          <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-signal-done px-1.5 whitespace-nowrap">
            <Check className="w-3.5 h-3.5" aria-hidden="true" />
            Saved
          </span>
        )}

        {surfaceMode === 'document' && (
          <>
            {onToggleReviewerMode && (
              <button
                type="button"
                onClick={onToggleReviewerMode}
                aria-pressed={reviewerMode}
                aria-label={reviewerMode ? 'Exit Reviewer Mode' : 'Open Reviewer Mode'}
                data-testid="studio-toggle-reviewer-btn"
                title="Toggle inline sentence-level trust indicators & claim review"
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  reviewerMode
                    ? 'bg-accent text-paper border-accent'
                    : 'bg-desk text-ink-secondary border-hairline hover:text-ink hover:bg-recessed'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden md:inline">Reviewer</span>
                {disagreementCount > 0 && (
                  <span
                    className={`font-mono text-[10px] tabular-nums px-1 rounded ${
                      reviewerMode
                        ? 'bg-paper/20 text-paper'
                        : 'bg-error-tint text-signal-error'
                    }`}
                  >
                    {disagreementCount}
                  </span>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={onToggleReferences}
              aria-pressed={!showReferences}
              aria-label={showReferences ? `Hide references (${referencesCount})` : `Show references (${referencesCount})`}
              data-testid="studio-toggle-references-btn"
              title={showReferences ? 'Hide references while reading' : 'Show references'}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                showReferences
                  ? 'bg-desk text-ink-secondary border-hairline hover:text-ink hover:bg-recessed'
                  : 'bg-ink text-paper border-ink'
              }`}
            >
              {showReferences ? (
                <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Eye className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span className="hidden md:inline">
                {showReferences ? `Hide Refs (${referencesCount})` : `Show Refs (${referencesCount})`}
              </span>
              <span className="md:hidden font-mono text-[10px] tabular-nums">{referencesCount}</span>
            </button>
            {onToggleCommentsDrawer && (
              <button
                type="button"
                onClick={onToggleCommentsDrawer}
                aria-pressed={showCommentsDrawer}
                aria-label="Review comments and suggestions"
                data-testid="report-comments-btn"
                title="Open review comments & suggestions"
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  showCommentsDrawer
                    ? 'bg-ink text-paper border-ink'
                    : 'bg-desk text-ink-secondary border-hairline hover:text-ink hover:bg-recessed'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Comments</span>
                {openCommentsCount > 0 && (
                  <span
                    className={`font-mono text-[10px] tabular-nums px-1 rounded ${
                      showCommentsDrawer
                        ? 'bg-paper/20 text-paper'
                        : 'bg-warn-tint text-signal-warn'
                    }`}
                  >
                    {openCommentsCount}
                  </span>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={onToggleHistoryDrawer}
              aria-pressed={showHistoryDrawer}
              aria-label="Version history"
              data-testid="report-history-btn"
              title="Version history, snapshots & diffs"
              className={`p-1.5 rounded-lg transition-colors ${
                showHistoryDrawer
                  ? 'bg-ink text-paper'
                  : 'text-ink-secondary hover:text-ink hover:bg-recessed'
              }`}
            >
              <History className="w-4 h-4" aria-hidden="true" />
            </button>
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

        <button
          type="button"
          onClick={() => onChangeLayoutSize(layoutSize === 'full' ? 'split' : 'full')}
          aria-label={layoutSize === 'full' ? 'Restore split view' : 'Expand report full width'}
          title={layoutSize === 'full' ? 'Restore split view' : 'Expand report full width'}
          className="hidden lg:inline-flex p-1.5 text-ink-secondary hover:text-ink hover:bg-recessed rounded-lg transition-colors"
        >
          {layoutSize === 'full' ? (
            <Minimize2 className="w-4 h-4" />
          ) : (
            <Maximize2 className="w-4 h-4" />
          )}
        </button>
      </div>
    </div>
  );
}
