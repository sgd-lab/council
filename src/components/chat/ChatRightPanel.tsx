/**
 * ChatRightPanel: switchable, resizable right workspace container hosting Council's
 * preserved research panels untouched in behavior:
 *  - Report Studio (`ReportStudioView`)
 *  - Evidence Matrix / PRISMA 2020 / RoB (`ExtractionMatrixPanel`)
 *  - PDF Passage Viewer (`PdfPassageViewer`)
 *  - STORM Roundtable Panel (`StormRoundtablePanel`)
 *  - Subagents list (`SubagentsPanel`) & SideThreadPane (`SideThreadPane`)
 */

import { lazy, memo, Suspense, type ReactNode } from 'react';
import { FileSearch } from 'lucide-react';
import type { LibraryDocument } from '../../council/client';
import type { CouncilSession, ModelCatalogEntry } from '../../council/types';
import { workspaceAreaProps } from '../../lib/workspaceFocus';
import type { RightPanelTabId } from '../../stores/uiLayoutStore';
import { RightPanelTabs } from '../layout/RightPanelTabs';
import type { PdfHighlight } from '../PdfPassageViewer';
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

export interface ChatRightPanelProps {
  activeTab: RightPanelTabId;
  onSelectTab: (tab: RightPanelTabId) => void;
  session: CouncilSession | null;
  models: ModelCatalogEntry[];
  onSessionUpdated?: (session: CouncilSession) => void;
  onInspectEvidence?: (evidenceId: string) => void;
  onOpenOverview?: () => void;
  onOpenLibrary?: () => void;
  activePdfDoc?: LibraryDocument | null;
  activePdfPage?: number;
  activePdfHighlight?: PdfHighlight | null;
  activePdfTextFallback?: string | null;
  onClosePdf?: () => void;
  libraryDocuments?: ReadonlyArray<LibraryDocument>;
  onSelectPdfDoc?: (doc: LibraryDocument) => void;
  isMaximized?: boolean;
  onToggleMaximize?: () => void;
  onClosePanel?: () => void;
  sideThreadTab?: { readonly id: string; readonly title: string } | null;
  onCloseSideThreadTab?: () => void;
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
  onOpenOverview,
  onOpenLibrary,
  activePdfDoc = null,
  activePdfPage = 1,
  activePdfHighlight = null,
  activePdfTextFallback = null,
  onClosePdf,
  libraryDocuments = [],
  onSelectPdfDoc,
  isMaximized = false,
  onToggleMaximize,
  onClosePanel,
  sideThreadTab = null,
  onCloseSideThreadTab,
  children,
}: ChatRightPanelProps) {
  const effectivePdfDoc = activePdfDoc ?? libraryDocuments[0] ?? null;

  return (
    <div
      data-slot="right-panel"
      {...workspaceAreaProps('panel', 4, 'Research studio panel')}
      className="flex-1 min-h-0 flex flex-col overflow-hidden bg-desk focus:outline-none"
    >
      <RightPanelTabs
        activeTab={activeTab}
        onSelectTab={onSelectTab}
        hasPdfDoc={Boolean(effectivePdfDoc)}
        sideThreadTab={sideThreadTab}
        onCloseSideThreadTab={onCloseSideThreadTab}
        isMaximized={isMaximized}
        onToggleMaximize={onToggleMaximize}
        onClosePanel={onClosePanel}
      />

      <div
        data-right-panel-surface-content=""
        data-active-surface={activeTab}
        className="flex-1 min-h-0 flex flex-col overflow-hidden"
      >
        {activeTab === 'pdf' ? (
          effectivePdfDoc ? (
            <Suspense fallback={<WorkspaceViewFallback label="PDF Passage Viewer" />}>
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-paper">
                <PdfPassageViewer
                  docId={effectivePdfDoc.id}
                  page={activePdfPage}
                  highlight={activePdfHighlight}
                  textFallback={activePdfTextFallback ?? undefined}
                  title={effectivePdfDoc.title || effectivePdfDoc.filename}
                  docKind={effectivePdfDoc.kind}
                  filename={effectivePdfDoc.filename}
                  wordCount={effectivePdfDoc.wordCount}
                  onClose={onClosePdf ?? (() => onSelectTab('report'))}
                />
              </div>
            </Suspense>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
              <div className="paper-sheet rounded-2xl max-w-md w-full px-8 py-10 space-y-3">
                <FileSearch className="size-8 text-accent mx-auto" aria-hidden="true" />
                <h3 className="font-editorial text-[18px] font-medium text-ink">
                  PDF Passage Viewer
                </h3>
                <p className="text-[13px] text-ink-muted leading-relaxed">
                  Import a PDF or select a document from your Library to inspect bounding-box citations and annotations here.
                </p>
                {onOpenLibrary && (
                  <Button variant="outline" size="sm" onClick={onOpenLibrary}>
                    Browse Library
                  </Button>
                )}
                {libraryDocuments.length > 0 && onSelectPdfDoc && (
                  <div className="pt-2 space-y-1 text-left">
                    {libraryDocuments.slice(0, 4).map((doc) => (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => onSelectPdfDoc(doc)}
                        className="w-full px-2.5 py-1.5 rounded-lg text-[12px] text-ink-secondary hover:bg-desk hover:text-ink truncate text-left"
                      >
                        {doc.title || doc.filename}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )
        ) : activeTab === 'storm' && session ? (
          <Suspense fallback={<WorkspaceViewFallback label="STORM Roundtable" />}>
            <div className="flex-1 min-h-0 overflow-y-auto bg-paper p-5">
              <StormRoundtablePanel
                session={session}
                models={models}
                onInspectEvidence={(id) => {
                  onInspectEvidence?.(id);
                }}
                onSessionUpdated={onSessionUpdated}
              />
            </div>
          </Suspense>
        ) : activeTab === 'matrix' && session ? (
          <Suspense fallback={<WorkspaceViewFallback label="Evidence Matrix" />}>
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-paper">
              <ExtractionMatrixPanel
                session={session}
                onInspectEvidence={(id) => {
                  onInspectEvidence?.(id);
                }}
                onOpenOverview={onOpenOverview}
                onSessionUpdated={onSessionUpdated}
              />
            </div>
          </Suspense>
        ) : (
          children
        )}
      </div>
    </div>
  );
});
