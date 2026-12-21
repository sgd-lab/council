import { lazy, Suspense, useEffect, useState } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUpRight, PanelLeftOpen } from 'lucide-react';
import type {
  CouncilUsage,
  LibraryCollection,
  LibraryDocument,
} from '../../council/client';
import type { ChatManuscriptActionPayload } from '../../council/manuscriptPatch';
import type { ChatRoutingMode, SendChatPromptOptions } from '../chat/types';
import type {
  BoardMessage,
  ChatMessage,
  CouncilMember,
  CouncilSession,
  CouncilSummary,
  LlmProviderStatus,
  ModelCatalogEntry,
  ProviderKeySummary,
  ProviderRoutingMode,
  ResearchMode,
  SessionUsageSummary,
  ThinkingLevelOption,
} from '../../council/types';
import type { CompactionResultResponse, StreamHealthInfo } from '../../council/longChatTypes';
import { COUNCIL_MOTION } from '../../design/motion';
import type { CouncilTheme } from '../../design/theme';
import type { CouncilTraceSubView } from '../CouncilTraceView';
import type { LibraryPassageFocus } from '../KnowledgeVaultView';
import type {
  ReportSurfaceMode,
  RightPaneLayoutSize,
} from '../ReportStudioView';
import type { StudioPanelMode } from '../WorkspaceTabBar';
import { WorkspaceViewFallback } from './WorkspaceViewFallback';

const loadChatPane = () =>
  import('../ChatPane').then((m) => ({ default: m.ChatPane }));
const loadReportStudioView = () =>
  import('../ReportStudioView').then((m) => ({ default: m.ReportStudioView }));
const loadCouncilTraceView = () =>
  import('../CouncilTraceView').then((m) => ({ default: m.CouncilTraceView }));

const ChatPane = lazy(loadChatPane);
const ReportStudioView = lazy(loadReportStudioView);
const CouncilTraceView = lazy(loadCouncilTraceView);

export interface SessionSplitWorkspaceProps {
  splitContainerRef: RefObject<HTMLDivElement | null>;
  isDraggingSplit: boolean;
  setIsDraggingSplit: Dispatch<SetStateAction<boolean>>;
  effectiveFullWidth: boolean;
  studioOpen: boolean;
  chatWidthPct: number;
  setChatWidthPct: Dispatch<SetStateAction<number>>;
  mobileFocus: 'chat' | 'workspace';
  layoutSize: RightPaneLayoutSize;
  onChangeLayoutSize: (size: RightPaneLayoutSize) => void;
  readingMode: boolean;
  setReadingMode: Dispatch<SetStateAction<boolean>>;
  loadError: string | null;
  isDraftNewChat: boolean;
  session: CouncilSession | null;
  onSessionUpdated: (session: CouncilSession) => void;
  streamHealth?: StreamHealthInfo;
  onResyncStream?: () => void;
  onPrependOlderMessages?: (councilId: string, older: ChatMessage[]) => void;
  onPrependOlderBoard?: (councilId: string, older: BoardMessage[]) => void;
  onResumeRun?: (runId: string) => Promise<void>;
  onCompactNow?: (opts?: { targetRatio?: number }) => Promise<CompactionResultResponse | undefined>;
  summaries: CouncilSummary[];
  visibleChatModels: ModelCatalogEntry[];
  models: ModelCatalogEntry[];
  llmProviders: LlmProviderStatus[];
  apiKeys: ProviderKeySummary[];
  selectedModel: string;
  selectedThinking: ThinkingLevelOption;
  selectedProvider: ProviderRoutingMode;
  selectedResearchMode: ResearchMode;
  selectedChatMode: ChatRoutingMode;
  chatSubmitting: boolean;
  onChangeModel: (model: string) => void;
  onChangeThinking: (level: ThinkingLevelOption) => void;
  onChangeProvider: (provider: ProviderRoutingMode) => void;
  onChangeResearchMode: (mode: ResearchMode) => void;
  onChangeChatMode: (mode: ChatRoutingMode) => void;
  onSelectSession: (id: string) => void;
  onRenameSession: (id: string, title: string) => Promise<void>;
  onDeleteSession: (id: string) => Promise<void>;
  onStartNewChat: () => void;
  onSendChatPrompt: (prompt: string, opts?: SendChatPromptOptions) => Promise<void>;
  onStopRun: () => Promise<void>;
  onEditMessage: (messageId: string, prompt: string, opts?: SendChatPromptOptions) => Promise<void>;
  onRetryMessage: (messageId: string, opts?: SendChatPromptOptions) => Promise<void>;
  onOpenReport: () => void;
  onOpenTraceOverview: () => void;
  onOpenSubAgentChat: (agentName?: string) => void;
  onOpenTraceBoard: () => void;
  onOpenProvidersSettings: () => void;
  libraryDocCount: number;
  vaultUploading: boolean;
  onUploadVaultFiles: (files: File[]) => Promise<void>;
  onOpenLibraryTab: () => void;
  scopedDocIds: string[];
  onScopedDocIdsChange: Dispatch<SetStateAction<string[]>>;
  libraryDocuments: LibraryDocument[];
  libraryCollections: LibraryCollection[];
  onOpenDocumentTab: (doc: LibraryDocument) => void;
  onQuickImportIdentifier: (identifier: string) => Promise<void>;
  onOpenImportModal: () => void;
  onRunCitationAudit: () => Promise<void>;
  onOpenShortcuts: () => void;
  chatPaneSkills: Array<{
    id: string;
    slashCommand: string;
    label: string;
    description: string;
    promptTemplate: string;
    badge?: string;
  }>;
  quotedExcerpt: { id: string; text: string; sectionHeading?: string } | null;
  onClearQuotedExcerpt: () => void;
  onInsertIntoManuscript: (payload: ChatManuscriptActionPayload) => void;
  onProposeManuscriptPatch: (payload: ChatManuscriptActionPayload) => void;
  studioPanelMode: StudioPanelMode;
  setStudioPanelMode: Dispatch<SetStateAction<StudioPanelMode>>;
  reportSurfaceMode: ReportSurfaceMode;
  setReportSurfaceMode: Dispatch<SetStateAction<ReportSurfaceMode>>;
  traceSubView: CouncilTraceSubView;
  setTraceSubView: Dispatch<SetStateAction<CouncilTraceSubView>>;
  selectedChannel: string;
  setSelectedChannel: Dispatch<SetStateAction<string>>;
  highlightedSeq: number | null;
  activeSubAgentMember: CouncilMember | null;
  liveUsage: CouncilUsage | SessionUsageSummary | null;
  onSetBudget: (budgetUsd: number | null) => Promise<void>;
  onJumpToSeq: (seq: number) => void;
  onOpenPieceByName: (name: string) => void;
  onRelayFeedback: (feedback: string, isDefault: boolean) => Promise<void>;
  onPostMessage: (text: string, channel: string) => Promise<void>;
  onCreateChannel: (channel: string, topic: string) => Promise<void>;
  onSendDirectSubAgentMessage: (agentName: string, text: string) => Promise<void>;
  onOpenSpawnModal: () => void;
  onRunMonitorTick: () => Promise<void>;
  onRunTurn: (name: string) => Promise<void>;
  onSwitchModel: (name: string, model: string) => Promise<void>;
  onWakeAllPieces: () => Promise<void>;
  onAllocateModels: () => Promise<void>;
  monitorBusy: boolean;
  auditBusy: boolean;
  wakeAllBusy: boolean;
  allocateBusy: boolean;
  onSaveReport: (markdown: string, title?: string) => Promise<void>;
  theme: CouncilTheme;
  setTheme: Dispatch<SetStateAction<CouncilTheme>>;
  onOpenLibraryPassage: (focus: LibraryPassageFocus) => void;
  onAskChatWithExcerpt: (payload: {
    text: string;
    sectionHeading?: string;
    mode: 'ask' | 'explain' | 'verify' | 'simplify' | 'challenge';
  }) => void;
  pendingManuscriptAction: ChatManuscriptActionPayload | null;
  onConsumePendingChatAction: () => void;
}

export function SessionSplitWorkspace({
  splitContainerRef,
  isDraggingSplit,
  setIsDraggingSplit,
  effectiveFullWidth,
  studioOpen,
  chatWidthPct,
  setChatWidthPct,
  mobileFocus,
  layoutSize,
  onChangeLayoutSize,
  readingMode,
  setReadingMode,
  loadError,
  isDraftNewChat,
  session,
  onSessionUpdated,
  streamHealth,
  onResyncStream,
  onPrependOlderMessages,
  onPrependOlderBoard,
  onResumeRun,
  onCompactNow,
  summaries,
  visibleChatModels,
  models,
  llmProviders,
  apiKeys,
  selectedModel,
  selectedThinking,
  selectedProvider,
  selectedResearchMode,
  selectedChatMode,
  chatSubmitting,
  onChangeModel,
  onChangeThinking,
  onChangeProvider,
  onChangeResearchMode,
  onChangeChatMode,
  onSelectSession,
  onRenameSession,
  onDeleteSession,
  onStartNewChat,
  onSendChatPrompt,
  onStopRun,
  onEditMessage,
  onRetryMessage,
  onOpenReport,
  onOpenTraceOverview,
  onOpenSubAgentChat,
  onOpenTraceBoard,
  onOpenProvidersSettings,
  libraryDocCount,
  vaultUploading,
  onUploadVaultFiles,
  onOpenLibraryTab,
  scopedDocIds,
  onScopedDocIdsChange,
  libraryDocuments,
  libraryCollections,
  onOpenDocumentTab,
  onQuickImportIdentifier,
  onOpenImportModal,
  onRunCitationAudit,
  onOpenShortcuts,
  chatPaneSkills,
  quotedExcerpt,
  onClearQuotedExcerpt,
  onInsertIntoManuscript,
  onProposeManuscriptPatch,
  studioPanelMode,
  setStudioPanelMode,
  reportSurfaceMode,
  setReportSurfaceMode,
  traceSubView,
  setTraceSubView,
  selectedChannel,
  setSelectedChannel,
  highlightedSeq,
  activeSubAgentMember,
  liveUsage,
  onSetBudget,
  onJumpToSeq,
  onOpenPieceByName,
  onRelayFeedback,
  onPostMessage,
  onCreateChannel,
  onSendDirectSubAgentMessage,
  onOpenSpawnModal,
  onRunMonitorTick,
  onRunTurn,
  onSwitchModel,
  onWakeAllPieces,
  onAllocateModels,
  monitorBusy,
  auditBusy,
  wakeAllBusy,
  allocateBusy,
  onSaveReport,
  theme,
  setTheme,
  onOpenLibraryPassage,
  onAskChatWithExcerpt,
  pendingManuscriptAction,
  onConsumePendingChatAction,
}: SessionSplitWorkspaceProps) {
  useEffect(() => {
    const prefetch = () => {
      void loadChatPane();
      void loadReportStudioView();
      void loadCouncilTraceView();
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
      const id = w.requestIdleCallback(prefetch, { timeout: 1500 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(prefetch, 800);
    return () => window.clearTimeout(timer);
  }, []);

  const [openExportMenuSignal, setOpenExportMenuSignal] = useState(0);

  return (
    <div
      ref={splitContainerRef}
      data-testid="session-split-container"
      className={`flex-1 min-h-0 flex relative overflow-hidden ${
        isDraggingSplit ? 'select-none cursor-col-resize' : ''
      }`}
    >
      {!effectiveFullWidth && (
        <div
          style={
            studioOpen ? { ['--chat-w' as string]: `${chatWidthPct}%` } : undefined
          }
          className={`print:hidden h-full min-w-0 shrink-0 ${
            studioOpen
              ? `w-full lg:w-[var(--chat-w)] ${
                  mobileFocus === 'chat' ? 'flex' : 'hidden lg:flex'
                }`
              : 'flex-1 flex'
          }`}
          data-testid="left-chat-pane"
        >
          <div className="w-full h-full min-w-0">
            <Suspense fallback={<WorkspaceViewFallback label="Research Chat" />}>
              <ChatPane
              session={session}
              isDraftNewChat={isDraftNewChat}
              summaries={summaries}
              models={visibleChatModels}
              totalModelCount={models.length}
              selectedModel={selectedModel}
              selectedThinking={selectedThinking}
              selectedProvider={selectedProvider}
              researchMode={selectedResearchMode}
              chatMode={selectedChatMode}
              submitting={chatSubmitting}
              onChangeModel={onChangeModel}
              onChangeThinking={onChangeThinking}
              onChangeProvider={onChangeProvider}
              onChangeResearchMode={onChangeResearchMode}
              onChangeChatMode={onChangeChatMode}
              onSelectSession={onSelectSession}
              onRenameSession={onRenameSession}
              onDeleteSession={onDeleteSession}
              onStartNewChat={onStartNewChat}
              onSendPrompt={onSendChatPrompt}
              onStopRun={onStopRun}
              onEditMessage={onEditMessage}
              onRetryMessage={onRetryMessage}
              onOpenReport={onOpenReport}
              onOpenOverview={onOpenTraceOverview}
              onOpenSubAgentChat={onOpenSubAgentChat}
              onOpenBoard={onOpenTraceBoard}
              onOpenModelSettings={onOpenProvidersSettings}
              vaultDocumentCount={libraryDocCount}
              vaultUploading={vaultUploading}
              onUploadVaultFiles={onUploadVaultFiles}
              onOpenVault={onOpenLibraryTab}
              scopedDocIds={scopedDocIds}
              onScopedDocIdsChange={onScopedDocIdsChange}
              onClearScopedDocs={() => onScopedDocIdsChange([])}
              documents={libraryDocuments}
              collections={libraryCollections}
              onOpenDocument={onOpenDocumentTab}
              onQuickImportIdentifier={onQuickImportIdentifier}
              hideSessionDrawer
              onOpenImportModal={onOpenImportModal}
              onRunCitationAudit={onRunCitationAudit}
              onExportReport={() => {
                onOpenReport();
                setOpenExportMenuSignal((n) => n + 1);
              }}
              onDeleteCurrentSession={
                session ? () => onDeleteSession(session.id) : undefined
              }
              onOpenShortcuts={onOpenShortcuts}
              researchSkills={chatPaneSkills}
              quotedExcerpt={quotedExcerpt}
              onClearQuotedExcerpt={onClearQuotedExcerpt}
              onInsertIntoManuscript={session ? onInsertIntoManuscript : undefined}
              onProposeManuscriptPatch={session ? onProposeManuscriptPatch : undefined}
              streamHealth={streamHealth}
              onResyncStream={onResyncStream}
              onPrependOlderMessages={onPrependOlderMessages}
              onResumeRun={onResumeRun}
              onCompactNow={onCompactNow}
              onJumpToSeq={onJumpToSeq}
            />
            </Suspense>
          </div>
        </div>
      )}

      {studioOpen && !effectiveFullWidth && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize chat and studio panels"
          aria-valuenow={Math.round(chatWidthPct)}
          aria-valuemin={26}
          aria-valuemax={62}
          tabIndex={0}
          onPointerDown={(e) => {
            e.preventDefault();
            setIsDraggingSplit(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') setChatWidthPct((w) => Math.max(26, w - 3));
            if (e.key === 'ArrowRight') setChatWidthPct((w) => Math.min(62, w + 3));
          }}
          className="print:hidden hidden lg:flex w-[5px] -mx-[2px] z-20 shrink-0 cursor-col-resize items-center justify-center group focus:outline-none"
        >
          <span className="w-[1px] h-full bg-hairline group-hover:w-[2px] group-hover:bg-accent/70 group-focus:w-[2px] group-focus:bg-accent transition-all" />
        </div>
      )}

      {studioOpen && (
        <main
          className={`flex-1 min-w-0 h-full flex flex-col bg-desk relative print:block ${
            mobileFocus === 'workspace' ? 'flex' : 'hidden lg:flex'
          }`}
          data-testid="right-workspace-pane"
        >
          {layoutSize === 'full' && !readingMode && (
            <div className="print:hidden hidden lg:flex items-center justify-between px-5 py-1.5 border-b border-hairline bg-paper">
              <button
                type="button"
                onClick={() => onChangeLayoutSize('split')}
                className="inline-flex items-center gap-1.5 text-[12px] font-medium text-ink hover:text-accent transition-colors"
              >
                <PanelLeftOpen className="w-3.5 h-3.5" aria-hidden="true" />
                Show Chat Panel
              </button>
              <span className="text-[11.5px] text-ink-muted">Full-width studio mode</span>
            </div>
          )}

          {loadError ? (
            <div className="flex-1 flex items-center justify-center px-6">
              <div className="paper-sheet rounded-2xl max-w-md w-full p-8 text-center space-y-2">
                <h1 className="font-editorial text-[20px] font-medium text-ink">
                  Workspace Unavailable
                </h1>
                <p className="text-[13.5px] text-signal-error">{loadError}</p>
              </div>
            </div>
          ) : isDraftNewChat ? (
            <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
              <motion.div
                {...COUNCIL_MOTION.viewTransition}
                className="paper-sheet rounded-2xl max-w-lg w-full px-10 py-12 space-y-4"
              >
                <div className="text-[11px] font-mono uppercase tracking-[0.07em] text-ink-muted">
                  Direct Publication Editor · Grounded Source Dossiers
                </div>
                <h2 className="font-editorial text-[26px] font-medium tracking-[-0.02em] text-ink leading-tight">
                  Your report will open here
                </h2>
                <p className="text-[13.5px] text-ink-secondary leading-[1.7]">
                  Send a research brief on the left, or open the Global Library to import PDFs, DOIs, BibTeX, or Zotero collections.
                </p>
                <div className="pt-3 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={onOpenLibraryTab}
                    className="btn-subtle inline-flex items-center gap-2 px-4 py-2 text-[12.5px] font-medium rounded-xl"
                  >
                    Open Global Library ({libraryDocCount})
                  </button>
                  {summaries.length > 0 && (
                    <button
                      type="button"
                      onClick={() => onSelectSession(summaries[0].id)}
                      className="btn-subtle inline-flex items-center gap-2 px-4 py-2 text-[12.5px] font-medium rounded-xl"
                    >
                      <span>
                        Latest: {summaries[0].title.slice(0, 32)}
                        {summaries[0].title.length > 32 ? '…' : ''}
                      </span>
                      <ArrowUpRight className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </motion.div>
            </div>
          ) : !session ? (
            <div className="max-w-3xl mx-auto w-full px-8 py-12">
              <div className="paper-sheet rounded-2xl p-10 space-y-5">
                <div className="h-4 w-36 bg-recessed rounded" />
                <div className="h-9 w-4/5 bg-recessed rounded" />
                <div className="space-y-2.5 pt-4">
                  <div className="h-3.5 w-full bg-desk rounded" />
                  <div className="h-3.5 w-11/12 bg-desk rounded" />
                  <div className="h-3.5 w-4/5 bg-desk rounded" />
                </div>
              </div>
            </div>
          ) : (
            <AnimatePresence mode="wait">
              <motion.div
                key={studioPanelMode}
                initial={COUNCIL_MOTION.viewTransition.initial}
                animate={COUNCIL_MOTION.viewTransition.animate}
                exit={COUNCIL_MOTION.viewTransition.exit}
                transition={COUNCIL_MOTION.viewTransition.transition}
                className="flex-1 min-h-0 flex flex-col overflow-hidden"
              >
                {studioPanelMode === 'trace' ? (
                  <Suspense fallback={<WorkspaceViewFallback label="Council Trace" />}>
                    <CouncilTraceView
                      session={session}
                      summaries={summaries}
                      models={models}
                      llmProviders={llmProviders}
                      apiKeys={apiKeys}
                      vaultDocumentCount={libraryDocCount}
                      subView={traceSubView}
                      onChangeSubView={setTraceSubView}
                      selectedChannel={selectedChannel}
                      highlightedSeq={highlightedSeq}
                      activeSubAgentMember={activeSubAgentMember}
                      usage={liveUsage}
                      onSetBudget={onSetBudget}
                      onSelectSession={onSelectSession}
                      onSelectChannel={setSelectedChannel}
                      onJumpToSeq={onJumpToSeq}
                      onOpenPieceByName={onOpenPieceByName}
                      onOpenSubAgentChat={onOpenSubAgentChat}
                      onOpenSettings={onOpenProvidersSettings}
                      onOpenReport={onOpenReport}
                      onRelayFeedback={onRelayFeedback}
                      onPostMessage={onPostMessage}
                      onCreateChannel={onCreateChannel}
                      onSendDirectSubAgentMessage={onSendDirectSubAgentMessage}
                      onOpenSpawnModal={onOpenSpawnModal}
                      onRunMonitorTick={onRunMonitorTick}
                      onRunPieceTurn={onRunTurn}
                      onSwitchPieceModel={onSwitchModel}
                      onWakeAllPieces={onWakeAllPieces}
                      onRunCitationAudit={onRunCitationAudit}
                      onAllocateModels={onAllocateModels}
                      monitorBusy={monitorBusy}
                      auditBusy={auditBusy}
                      wakeAllBusy={wakeAllBusy}
                      allocateBusy={allocateBusy}
                      onPrependOlderBoard={onPrependOlderBoard}
                    />
                  </Suspense>
                ) : (
                  <Suspense fallback={<WorkspaceViewFallback label="Publication Studio" />}>
                    <ReportStudioView
                      session={session}
                      models={models}
                      scopedDocIds={scopedDocIds}
                      layoutSize={layoutSize}
                      onChangeLayoutSize={onChangeLayoutSize}
                      onSaveReport={onSaveReport}
                      onSessionUpdated={onSessionUpdated}
                      openExportMenuSignal={openExportMenuSignal}
                      surfaceMode={
                        studioPanelMode === 'matrix'
                          ? 'matrix'
                          : studioPanelMode === 'review'
                            ? 'review'
                            : reportSurfaceMode
                      }
                      onChangeSurfaceMode={(nextMode) => {
                        setReportSurfaceMode(nextMode);
                        if (nextMode === 'matrix') setStudioPanelMode('matrix');
                        else if (nextMode === 'review') setStudioPanelMode('review');
                        else setStudioPanelMode('document');
                      }}
                      theme={theme}
                      onChangeTheme={setTheme}
                      readingMode={readingMode}
                      onChangeReadingMode={setReadingMode}
                      onRunCitationAudit={onRunCitationAudit}
                      auditBusy={auditBusy}
                      onOpenOverview={onOpenTraceOverview}
                      onOpenProtocol={() => {
                        setStudioPanelMode('trace');
                        setTraceSubView('protocol');
                      }}
                      onOpenLibraryPassage={onOpenLibraryPassage}
                      onAskChatWithExcerpt={onAskChatWithExcerpt}
                      pendingChatAction={pendingManuscriptAction}
                      onConsumePendingChatAction={onConsumePendingChatAction}
                    />
                  </Suspense>
                )}
              </motion.div>
            </AnimatePresence>
          )}
        </main>
      )}
    </div>
  );
}
