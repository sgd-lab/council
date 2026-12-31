/**
 * ChatRightPanel: switchable, resizable right workspace container hosting Council's
 * research surfaces with flush bg-surface geometry and wired domain callbacks:
 *  - Report Studio (`ReportStudioView`)
 *  - Evidence Matrix / PRISMA 2020 / RoB (`ExtractionMatrixPanel`)
 *  - PDF Passage Viewer (`PdfPassageViewer`)
 *  - STORM Roundtable Panel (`StormRoundtablePanel`)
 *  - Run Timeline (`RunTimelineView`)
 *  - Subagents list (`SubagentsPanel`) & SideThreadPane (`SideThreadPane`)
 */

import { lazy, memo, Suspense, useEffect, useState, type ReactNode } from 'react';
import { FileSearch } from 'lucide-react';
import type { LibraryDocument } from '../../council/client';
import type { CouncilSession, ModelCatalogEntry } from '../../council/types';
import { workspaceAreaProps } from '../../lib/workspaceFocus';
import type { RightPanelTabId } from '../../stores/uiLayoutStore';
import type { LibraryPassageFocus } from '../KnowledgeVaultView';
import { RightPanelTabs } from '../layout/RightPanelTabs';
import type { CitedPdfQuotePayload, PdfHighlight } from '../PdfPassageViewer';
import { WorkspaceViewFallback } from '../app/WorkspaceViewFallback';
import { Button } from '../ui';

const PdfPassageViewer = lazy(() =>
  import('../PdfPassageViewer').then((m) => ({ default: m.PdfPassageViewer })),
);
const StormRoundtablePanel = lazy(() =>
  import('../StormRoundtablePanel').then((m) => ({ default: m.StormRoundtablePanel })),
);
const ExtractionMatrixPanel = lazy(() =>
  import('../ExtractionMatrixPanel').then((m) => ({ default: m.ExtractionMatrixPanel })),
);
const RunTimelineView = lazy(() =>
  import('../runs/RunTimelineView').then((m) => ({ default: m.RunTimelineView })),
);

export interface ChatRightPanelProps {
  activeTab: RightPanelTabId;
  onSelectTab: (tab: RightPanelTabId) => void;
  session: CouncilSession | null;
  models: ModelCatalogEntry[];
  onSessionUpdated?: (session: CouncilSession) => void;
  onInspectEvidence?: (evidenceId: string) => void;
  onApplyManuscriptPatch?: (originalText: string, proposedText: string) => void;
  onInsertTableIntoManuscript?: (markdownTable: string) => void;
  onOpenLibraryPassage?: (focus: LibraryPassageFocus) => void;
  onOpenOverview?: () => void;
  onOpenLibrary?: () => void;
  activePdfDoc?: LibraryDocument | null;
  activePdfPage?: number;
  activePdfHighlight?: PdfHighlight | null;
  activePdfTextFallback?: string | null;
  onClosePdf?: () => void;
  onOpenPdfBesideDraft?: (doc: LibraryDocument, page?: number) => void;
  onInsertCitedQuote?: (payload: CitedPdfQuotePayload) => void;
  libraryDocuments?: ReadonlyArray<LibraryDocument>;
  onSelectPdfDoc?: (doc: LibraryDocument) => void;
  isMaximized?: boolean;
  onToggleMaximize?: () => void;
  onClosePanel?: () => void;
  sideThreadTab?: { readonly id: string; readonly title: string } | null;
  onCloseSideThreadTab?: () => void;
  hideHeader?: boolean;
  /** Primary report studio / subagents view slot rendered for `report`, `review`, `subagents`, `side-thread`. */
  children: ReactNode;
}

export const ChatRightPanel = memo(function ChatRightPanel({
  activeTab,
  onSelectTab,
  session,
  models,
  onSessionUpdated,
  onInspectEvidence,
  onApplyManuscriptPatch,
  onInsertTableIntoManuscript,
  onOpenLibraryPassage,
  onOpenOverview,
  onOpenLibrary,
  activePdfDoc = null,
  activePdfPage = 1,
  activePdfHighlight = null,
  activePdfTextFallback = null,
  onClosePdf,
  onOpenPdfBesideDraft,
  onInsertCitedQuote,
  libraryDocuments = [],
  onSelectPdfDoc,
  isMaximized = false,
  onToggleMaximize,
  onClosePanel,
  sideThreadTab = null,
  onCloseSideThreadTab,
  hideHeader = false,
  children,
}: ChatRightPanelProps) {
  const activeSlot =
    activeTab === 'pdf' || activeTab === 'storm' || activeTab === 'matrix' || activeTab === 'runs'
      ? activeTab
      : 'primary';

  const [mountedSlots, setMountedSlots] = useState<Set<string>>(() => new Set([activeSlot]));

  useEffect(() => {
    setMountedSlots((prev) => {
      if (prev.has(activeSlot)) return prev;
      const next = new Set(prev);
      next.add(activeSlot);
      return next;
    });
  }, [activeSlot]);

  useEffect(() => {
    setMountedSlots(new Set([activeSlot]));
  }, [session?.id]);

  return (
    <div
      data-slot="right-panel"
      {...workspaceAreaProps('panel', 4, 'Research studio panel')}
      className="flex-1 min-h-0 flex flex-col overflow-hidden bg-surface focus:outline-none"
    >
      {!hideHeader && activeTab !== 'report' && (
        <RightPanelTabs
          activeTab={activeTab}
          onSelectTab={onSelectTab}
          hasPdfDoc={Boolean(activePdfDoc)}
          sideThreadTab={sideThreadTab}
          onCloseSideThreadTab={onCloseSideThreadTab}
          isMaximized={isMaximized}
          onToggleMaximize={onToggleMaximize}
          onClosePanel={onClosePanel}
        />
      )}

      <div
        data-right-panel-surface-content=""
        data-active-surface={activeTab}
        className="flex-1 min-h-0 flex flex-col overflow-hidden bg-surface"
      >
        {(mountedSlots.has('pdf') || activeSlot === 'pdf') && (
          <div
            data-keepalive-slot="pdf"
            inert={activeSlot !== 'pdf' || undefined}
            className={activeSlot === 'pdf' ? 'flex-1 min-h-0 flex flex-col overflow-hidden bg-surface' : 'hidden'}
          >
            {activePdfDoc ? (
              <Suspense fallback={<WorkspaceViewFallback label="PDF Passage Viewer" />}>
                <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-surface">
                  <PdfPassageViewer
                    docId={activePdfDoc.id}
                    page={activePdfPage}
                    highlight={activePdfHighlight}
                    targetBbox={activePdfHighlight?.bbox ?? null}
                    highlightCellText={activePdfHighlight?.text ?? null}
                    textFallback={activePdfTextFallback ?? undefined}
                    title={activePdfDoc.title || activePdfDoc.filename}
                    docKind={activePdfDoc.kind}
                    filename={activePdfDoc.filename}
                    wordCount={activePdfDoc.wordCount}
                    onOpenBesideDraft={
                      onOpenPdfBesideDraft
                        ? () => onOpenPdfBesideDraft(activePdfDoc, activePdfPage)
                        : undefined
                    }
                    onInsertCitedQuote={onInsertCitedQuote}
                    onClose={onClosePdf ?? (() => onSelectTab('report'))}
                  />
                </div>
              </Suspense>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-surface">
                <div className="max-w-md w-full space-y-4">
                  <FileSearch className="size-7 text-muted-foreground mx-auto" aria-hidden="true" />
                  <div className="space-y-1.5">
                    <h3 className="font-editorial text-lg font-medium text-foreground">
                      Select a document to inspect
                    </h3>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      Choose a PDF or source from your Library to inspect bounding-box citations and margin annotations.
                    </p>
                  </div>
                  {libraryDocuments.length > 0 && onSelectPdfDoc && (
                    <div className="rounded-lg border border-border divide-y divide-border text-left overflow-hidden">
                      {libraryDocuments.slice(0, 6).map((doc) => (
                        <button
                          key={doc.id}
                          type="button"
                          onClick={() => onSelectPdfDoc(doc)}
                          className="w-full px-3 py-2 text-xs text-foreground hover:bg-recessed truncate text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                        >
                          {doc.title || doc.filename}
                        </button>
                      ))}
                    </div>
                  )}
                  {onOpenLibrary && (
                    <div className="pt-1">
                      <Button variant="outline" size="sm" onClick={onOpenLibrary}>
                        Browse Library
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {session && (mountedSlots.has('storm') || activeSlot === 'storm') && (
          <div
            data-keepalive-slot="storm"
            inert={activeSlot !== 'storm' || undefined}
            className={activeSlot === 'storm' ? 'flex-1 min-h-0 flex flex-col overflow-hidden bg-surface' : 'hidden'}
          >
            <Suspense fallback={<WorkspaceViewFallback label="STORM Roundtable" />}>
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-surface">
                <StormRoundtablePanel
                  session={session}
                  models={models}
                  onInspectEvidence={(id) => {
                    onInspectEvidence?.(id);
                  }}
                  onApplyManuscriptPatch={onApplyManuscriptPatch}
                  onSessionUpdated={onSessionUpdated}
                />
              </div>
            </Suspense>
          </div>
        )}

        {session && (mountedSlots.has('matrix') || activeSlot === 'matrix') && (
          <div
            data-keepalive-slot="matrix"
            inert={activeSlot !== 'matrix' || undefined}
            className={activeSlot === 'matrix' ? 'flex-1 min-h-0 flex flex-col overflow-hidden bg-surface' : 'hidden'}
          >
            <Suspense fallback={<WorkspaceViewFallback label="Evidence Matrix" />}>
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-surface">
                <ExtractionMatrixPanel
                  session={session}
                  onInspectEvidence={(id) => {
                    onInspectEvidence?.(id);
                  }}
                  onOpenOverview={onOpenOverview}
                  onOpenLibraryPassage={onOpenLibraryPassage}
                  onInsertTableIntoManuscript={onInsertTableIntoManuscript}
                  onSessionUpdated={onSessionUpdated}
                />
              </div>
            </Suspense>
          </div>
        )}

        {session && (mountedSlots.has('runs') || activeSlot === 'runs') && (
          <div
            data-keepalive-slot="runs"
            inert={activeSlot !== 'runs' || undefined}
            className={activeSlot === 'runs' ? 'flex-1 min-h-0 flex flex-col overflow-hidden bg-surface' : 'hidden'}
          >
            <Suspense fallback={<WorkspaceViewFallback label="Run Timeline" />}>
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-surface">
                <RunTimelineView councilId={session.id} />
              </div>
            </Suspense>
          </div>
        )}

        {(mountedSlots.has('primary') || activeSlot === 'primary') && (
          <div
            data-keepalive-slot="primary"
            inert={activeSlot !== 'primary' || undefined}
            className={activeSlot === 'primary' ? 'flex-1 min-h-0 flex flex-col overflow-hidden bg-surface' : 'hidden'}
          >
            {children}
          </div>
        )}
      </div>
    </div>
  );
});
