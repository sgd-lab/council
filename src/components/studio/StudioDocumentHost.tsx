import { memo, useMemo, type ReactNode, type RefObject } from 'react';
import { AnimatePresence } from 'motion/react';
import { ListTree } from 'lucide-react';
import type {
  CitationCheck,
  CitationVerdict,
  CouncilSession,
  CslStyleId,
  EvidenceRecord,
  ReportProvenanceResponse,
  SentenceProvenanceRecord,
} from '../../council/types';
import {
  buildLiveCitationIndex,
  toLiveCitationDisplayMap,
} from '../../council/liveCitationMap';
import { LiveCitationContext } from '../CitationBadge';
import { InlineDiffBanner, type InlineDiffProposal } from '../InlineDiffBanner';
import type { LibraryPassageFocus } from '../KnowledgeVaultView';
import { RichReportEditor, type ReportExcerptPayload } from '../RichReportEditor';
import { ReviewerModeSurface, type ReviewerFilterKind } from './ReviewerModeSurface';
import { StarterTemplateStrip } from './StarterTemplateStrip';
import { StudioReferencesDossier } from './StudioReferencesDossier';
import { WordGoalMeter } from './WordGoalMeter';
import {
  isEmptyDraftDocument,
  type DocumentStarterTemplate,
} from '../../council/documentTemplates';
import type { LibraryDocument } from '../../council/client';
import {
  getWidthMeasureClass,
  type PendingChatPatch,
  type ReportFontStyle,
  type ReportTextScale,
  type ReportWidthMeasure,
} from './studioTypes';

interface StudioDocumentHostProps {
  session: CouncilSession;
  cslStyle: CslStyleId;
  cslStylesVersion?: number;
  onChangeCslStyle?: (style: CslStyleId) => void;
  onOpenCustomCslStyles?: () => void;
  libraryDocuments?: LibraryDocument[];
  onLinkLibraryDoc?: (docId: string) => Promise<EvidenceRecord | null>;
  onApplyStarterTemplate?: (template: DocumentStarterTemplate) => void;
  onOpenImportManuscript?: () => void;
  draftMarkdown: string;
  visibleMarkdown: string;
  showReferences: boolean;
  onToggleReferences: () => void;
  referencesCount: number;
  exportIncludeReferences: boolean;
  syncedRevision: number;
  evidence: EvidenceRecord[];
  citedEvidence: EvidenceRecord[];
  verdictMap: Map<string, CitationVerdict>;
  citationMap: Map<string, CitationCheck>;
  inspectedEvidenceId: string | null;
  onInspectEvidence: (id: string) => void;
  onOpenLibraryPassage?: (focus: LibraryPassageFocus) => void;
  readingMode: boolean;
  focusWritingMode?: boolean;
  fontStyle: ReportFontStyle;
  textScale: ReportTextScale;
  widthMeasure: ReportWidthMeasure;
  showOutline: boolean;
  onToggleOutline: () => void;
  headingsCount: number;
  readMinutes: number;
  wordCount: number;
  wordGoal?: number;
  onChangeWordGoal?: (targetWords: number) => Promise<void> | void;
  projectWordCount?: number | null;
  projectWordGoal?: number | null;
  onChangeProjectWordGoal?: (targetWords: number) => Promise<void> | void;
  findReplaceBar?: ReactNode;
  verifiedCitations: number;
  verifiedPct: number | null;
  visualFigureCount: number;
  updatedLabel: string | null;
  scopedDocIds?: string[];
  pendingChatPatch: PendingChatPatch | null;
  onAcceptChatPatch: (proposal: InlineDiffProposal) => void;
  onRejectChatPatch: () => void;
  onChangeMarkdown: (markdown: string) => void;
  onSaveShortcut: () => Promise<void>;
  onRequestInsertMatrix: () => string | null;
  onAskChatWithExcerpt?: (payload: ReportExcerptPayload) => void;
  onJumpToReferences: () => void;
  expandedRefSnippets: Record<string, boolean>;
  onToggleRefSnippet: (evId: string) => void;
  paperViewportRef: RefObject<HTMLDivElement | null>;
  editorContainerRef: RefObject<HTMLDivElement | null>;
  onPaperScroll: () => void;
  reviewerMode?: boolean;
  provenance?: ReportProvenanceResponse | null;
  provenanceLoading?: boolean;
  provenanceError?: string | null;
  reviewerFilter?: ReviewerFilterKind;
  onChangeReviewerFilter?: (next: ReviewerFilterKind) => void;
  selectedClaimId?: string | null;
  onSelectClaim?: (claim: SentenceProvenanceRecord) => void;
  onRefreshProvenance?: () => void;
  onExitReviewerMode?: () => void;
  onNavigateClaim?: (direction: 'prev' | 'next') => void;
  onQuickReviewDecision?: (
    claim: SentenceProvenanceRecord,
    decision: 'approved' | 'needs_revision' | 'rejected',
  ) => void | Promise<void>;
}

export const StudioDocumentHost = memo(function StudioDocumentHost({
  session,
  cslStyle,
  cslStylesVersion = 0,
  onChangeCslStyle,
  onOpenCustomCslStyles,
  libraryDocuments,
  onLinkLibraryDoc,
  onApplyStarterTemplate,
  onOpenImportManuscript,
  draftMarkdown,
  visibleMarkdown,
  showReferences,
  onToggleReferences,
  referencesCount,
  exportIncludeReferences,
  syncedRevision,
  evidence,
  citedEvidence,
  verdictMap,
  citationMap,
  inspectedEvidenceId,
  onInspectEvidence,
  onOpenLibraryPassage,
  readingMode,
  focusWritingMode = false,
  fontStyle,
  textScale,
  widthMeasure,
  showOutline,
  onToggleOutline,
  headingsCount,
  readMinutes,
  wordCount,
  wordGoal = 0,
  onChangeWordGoal,
  projectWordCount = null,
  projectWordGoal = null,
  onChangeProjectWordGoal,
  findReplaceBar,
  verifiedCitations,
  verifiedPct,
  visualFigureCount,
  updatedLabel,
  scopedDocIds,
  pendingChatPatch,
  onAcceptChatPatch,
  onRejectChatPatch,
  onChangeMarkdown,
  onSaveShortcut,
  onRequestInsertMatrix,
  onAskChatWithExcerpt,
  onJumpToReferences,
  expandedRefSnippets,
  onToggleRefSnippet,
  paperViewportRef,
  editorContainerRef,
  onPaperScroll,
  reviewerMode = false,
  provenance = null,
  provenanceLoading = false,
  provenanceError = null,
  reviewerFilter = 'all',
  onChangeReviewerFilter,
  selectedClaimId = null,
  onSelectClaim,
  onRefreshProvenance,
  onExitReviewerMode,
  onNavigateClaim,
  onQuickReviewDecision,
}: StudioDocumentHostProps) {
  const measureClass = getWidthMeasureClass(widthMeasure);
  const liveCitationIndex = useMemo(
    () => buildLiveCitationIndex(draftMarkdown, evidence, cslStyle),
    [draftMarkdown, evidence, cslStyle, cslStylesVersion],
  );
  const liveCitationDisplayMap = useMemo(
    () => toLiveCitationDisplayMap(liveCitationIndex),
    [liveCitationIndex],
  );

  return (
    <div
      ref={paperViewportRef}
      onScroll={onPaperScroll}
      data-csl-style={cslStyle}
      data-focus-writing={focusWritingMode ? 'true' : 'false'}
      className={`paper-scroll-viewport studio-article-host flex-1 min-w-0 h-full overflow-y-auto bg-surface ${
        readingMode || focusWritingMode ? 'pt-14 sm:pt-16 pb-20' : 'py-6 sm:py-8'
      }`}
    >
      {findReplaceBar}
      <article
        className={`mx-auto w-full px-5 sm:px-8 lg:px-12 transition-[max-width] duration-200 ${measureClass}`}
      >
        {!focusWritingMode && (
        <header
          data-testid="publication-masthead"
          className="pb-4 mb-6 border-b border-border space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-mono text-2xs uppercase tracking-[0.08em] text-muted-foreground">
              <span className="text-accent font-semibold">
                {session.researchMode === 'fast' ? 'Fast Research Brief' : 'Research Monograph'}
              </span>
              <span className="print-hide" aria-hidden="true">·</span>
              <span className="print-hide">{session.id}</span>
            </div>
            <div className="flex items-center gap-2">
              {headingsCount > 0 && !readingMode && (
                <button
                  type="button"
                  onClick={onToggleOutline}
                  aria-pressed={showOutline}
                  className={`print-hide inline-flex items-center gap-1.5 h-6 px-2 rounded-md font-mono text-2xs border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
                    showOutline
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-surface text-muted-foreground border-border hover:border-border-strong hover:text-foreground'
                  }`}
                >
                  <ListTree className="size-3" aria-hidden="true" />
                  <span>{showOutline ? 'Hide Outline' : 'Outline'}</span>
                </button>
              )}
              <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                Rev {session.report.revision || 1}
                {session.report.editedByUser ? ' · Edited' : ''}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground font-mono tabular-nums">
            <span>{readMinutes} min read</span>
            <span aria-hidden="true">·</span>
            {onChangeWordGoal ? (
              <>
                <span className="print-hide inline-flex items-center">
                  <WordGoalMeter
                    wordCount={wordCount}
                    targetWords={wordGoal}
                    onChangeTargetWords={onChangeWordGoal}
                    projectWordCount={projectWordCount}
                    projectTargetWords={projectWordGoal}
                    onChangeProjectTargetWords={onChangeProjectWordGoal}
                  />
                </span>
                <span className="hidden print:inline">{wordCount.toLocaleString()} words</span>
              </>
            ) : (
              <span>{wordCount.toLocaleString()} words</span>
            )}
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={onJumpToReferences}
              className="text-muted-foreground hover:text-accent underline-offset-2 hover:underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent rounded-sm"
            >
              {evidence.length} grounded source{evidence.length === 1 ? '' : 's'}
            </button>
            {verifiedPct !== null && (
              <>
                <span aria-hidden="true">·</span>
                <span
                  className={`font-medium ${
                    verifiedCitations === session.citations.length && verifiedCitations > 0
                      ? 'text-signal-done'
                      : verifiedCitations > 0
                        ? 'text-signal-warn'
                        : 'text-muted-foreground'
                  }`}
                >
                  {verifiedPct}% citations verified ({verifiedCitations}/{session.citations.length})
                </span>
              </>
            )}
            {visualFigureCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  {visualFigureCount} figure{visualFigureCount === 1 ? '' : 's'}
                </span>
              </>
            )}
            {updatedLabel && (
              <>
                <span aria-hidden="true">·</span>
                <span>Updated {updatedLabel}</span>
              </>
            )}
          </div>
        </header>
        )}

        <AnimatePresence>
          {pendingChatPatch && (
            <InlineDiffBanner
              proposal={pendingChatPatch}
              acceptLabel="Apply Patch"
              className="mb-6"
              onInspectEvidence={onInspectEvidence}
              onAccept={onAcceptChatPatch}
              onReject={onRejectChatPatch}
            />
          )}
        </AnimatePresence>

        <AnimatePresence>
          {!readingMode && !reviewerMode && onApplyStarterTemplate && isEmptyDraftDocument(draftMarkdown) && (
            <StarterTemplateStrip
              onSelectTemplate={onApplyStarterTemplate}
              onOpenImportManuscript={onOpenImportManuscript}
            />
          )}
        </AnimatePresence>

        {reviewerMode && onChangeReviewerFilter && onSelectClaim && onRefreshProvenance && onExitReviewerMode && onNavigateClaim ? (
          <ReviewerModeSurface
            provenance={provenance}
            loading={provenanceLoading}
            error={provenanceError}
            filter={reviewerFilter}
            onChangeFilter={onChangeReviewerFilter}
            selectedClaimId={selectedClaimId}
            onSelectClaim={onSelectClaim}
            onRefresh={onRefreshProvenance}
            onExitReviewerMode={onExitReviewerMode}
            onNavigateClaim={onNavigateClaim}
            onQuickReviewDecision={onQuickReviewDecision}
          />
        ) : (
          <LiveCitationContext.Provider value={liveCitationDisplayMap}>
            <RichReportEditor
              sessionId={session.id}
              revision={syncedRevision}
              markdown={visibleMarkdown}
              evidence={evidence}
              cslStyle={cslStyle}
              libraryDocuments={libraryDocuments}
              onLinkLibraryDoc={onLinkLibraryDoc}
              verdictMap={verdictMap}
              citationMap={citationMap}
              activeEvidenceId={inspectedEvidenceId}
              fontStyle={fontStyle}
              textScale={textScale}
              hideToolbar={readingMode || focusWritingMode}
              hideInlineCitations={!showReferences}
              scopedDocIds={scopedDocIds}
              onChangeMarkdown={onChangeMarkdown}
              onInspectEvidence={onInspectEvidence}
              onOpenLibraryPassage={onOpenLibraryPassage}
              onSaveShortcut={onSaveShortcut}
              onRequestInsertMatrix={onRequestInsertMatrix}
              onAskChatWithExcerpt={onAskChatWithExcerpt}
              editorContainerRef={editorContainerRef}
            />
          </LiveCitationContext.Provider>
        )}

        <StudioReferencesDossier
          citedEvidence={citedEvidence}
          allEvidence={evidence}
          draftMarkdown={draftMarkdown}
          cslStyle={cslStyle}
          cslStylesVersion={cslStylesVersion}
          onChangeCslStyle={onChangeCslStyle}
          onOpenCustomCslStyles={onOpenCustomCslStyles}
          onInsertBibliographyIntoDraft={onChangeMarkdown}
          totalCitations={session.citations.length}
          verifiedCitations={verifiedCitations}
          inspectedEvidenceId={inspectedEvidenceId}
          verdictMap={verdictMap}
          expandedRefSnippets={expandedRefSnippets}
          onToggleRefSnippet={onToggleRefSnippet}
          onInspectEvidence={onInspectEvidence}
          showReferences={showReferences}
          onToggleReferences={onToggleReferences}
          referencesCount={referencesCount}
          hideOnPrint={!exportIncludeReferences}
        />
      </article>
    </div>
  );
});
