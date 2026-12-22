import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUpRight, PanelLeftOpen } from 'lucide-react';
import {
  councilClient,
  type CouncilUsage,
  type LibraryCollection,
  type LibraryDocument,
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
import type { LibraryPassageFocus } from '../KnowledgeVaultView';
import type {
  ReportSurfaceMode,
  RightPaneLayoutSize,
} from '../ReportStudioView';
import type { StudioPanelMode } from '../WorkspaceTabBar';
import { ChatRightPanel } from '../chat/ChatRightPanel';
import { SubagentsPanel } from '../chat/SubagentsPanel';
import {
  buildUnifiedSubagentEntries,
  type SubagentEntry,
} from '../chat/SubagentsPanel.logic';
import { SideThreadPane } from '../chat/SideThreadPane';
import { useOrchestrationStreamStore } from '../../stores/orchestrationStreamStore';
import { useResearchPanelsStore } from '../../stores/researchPanelsStore';
import { useUiLayoutStore } from '../../stores/uiLayoutStore';
import { WorkspaceViewFallback } from './WorkspaceViewFallback';

const loadChatPane = () =>
  import('../ChatPane').then((m) => ({ default: m.ChatPane }));
const loadReportStudioView = () =>
  import('../ReportStudioView').then((m) => ({ default: m.ReportStudioView }));

const ChatPane = lazy(loadChatPane);
const ReportStudioView = lazy(loadReportStudioView);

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
  onOpenSubagents: () => void;
  onOpenSubAgentChat: (agentName?: string) => void;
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
  liveUsage: CouncilUsage | SessionUsageSummary | null;
  onSetBudget: (budgetUsd: number | null) => Promise<void>;
  onJumpToSeq: (seq: number) => void;
  onSendDirectSubAgentMessage: (agentName: string, text: string) => Promise<void>;
  onKillPiece?: (name: string) => Promise<void>;
  auditBusy: boolean;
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
  onResumeRun,
  onCompactNow,
  summaries,
  visibleChatModels,
  models,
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
  onOpenSubagents,
  onOpenSubAgentChat,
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
  onJumpToSeq,
  onSendDirectSubAgentMessage,
  onKillPiece,
  auditBusy,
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
  const rightPanelTab = useUiLayoutStore((s) => s.rightPanelTab);
  const setRightPanelTab = useUiLayoutStore((s) => s.setRightPanelTab);
  const setStudioOpen = useUiLayoutStore((s) => s.setStudioOpen);
  const openSideThreadId = useUiLayoutStore((s) => s.openSideThreadId);
  const openSideThreadTitle = useUiLayoutStore((s) => s.openSideThreadTitle);
  const openSideThreadTabs = useUiLayoutStore((s) => s.openSideThreadTabs);
  const mainViewSubagentId = useUiLayoutStore((s) => s.mainViewSubagentId);
  const openSubagentInSidePane = useUiLayoutStore((s) => s.openSubagentInSidePane);
  const closeSideThread = useUiLayoutStore((s) => s.closeSideThread);
  const openSubagentInMainView = useUiLayoutStore((s) => s.openSubagentInMainView);
  const closeMainViewSubagent = useUiLayoutStore((s) => s.closeMainViewSubagent);
  const workGroupFilterMode = useUiLayoutStore((s) => s.workGroupFilterMode);
  const setWorkGroupFilterMode = useUiLayoutStore((s) => s.setWorkGroupFilterMode);

  const activePdfDoc = useResearchPanelsStore((s) => s.activePdfDoc);
  const activePdfPage = useResearchPanelsStore((s) => s.activePdfPage);
  const activePdfHighlight = useResearchPanelsStore((s) => s.activePdfHighlight);
  const activePdfTextFallback = useResearchPanelsStore((s) => s.activePdfTextFallback);
  const openPdfInRightPanel = useResearchPanelsStore((s) => s.openPdfInRightPanel);
  const clearActivePdf = useResearchPanelsStore((s) => s.clearActivePdf);

  const wsThreadsById = useOrchestrationStreamStore((s) => s.threadsById);
  const wsSubagentsByThread = useOrchestrationStreamStore((s) => s.subagentsByThread);
  const wsSubagentSummariesByRoot = useOrchestrationStreamStore((s) => s.subagentSummariesByRoot);
  const wsPendingRequestsByThread = useOrchestrationStreamStore((s) => s.pendingRequestsByThread);
  const wsStreamsByThread = useOrchestrationStreamStore((s) => s.streamsByThread);
  const subscribeWsThread = useOrchestrationStreamStore((s) => s.subscribeThread);
  const stopWsSubagent = useOrchestrationStreamStore((s) => s.stopSubagent);
  const stopWsWave = useOrchestrationStreamStore((s) => s.stopWave);
  const steerWsThread = useOrchestrationStreamStore((s) => s.steerThread);
  const respondWsRequest = useOrchestrationStreamStore((s) => s.respondToRequest);
  const wsStatus = useOrchestrationStreamStore((s) => s.status);

  const rootThreadId = session ? `root:${session.id}` : null;

  const subagentEntries = useMemo<SubagentEntry[]>(() => {
    if (!session || isDraftNewChat) return [];
    const subagents = rootThreadId
      ? (wsSubagentsByThread[rootThreadId] ?? wsSubagentsByThread[session.id] ?? [])
      : [];
    const summariesForRoot = rootThreadId ? (wsSubagentSummariesByRoot[rootThreadId] ?? []) : [];
    const pendingRequests = rootThreadId
      ? (wsPendingRequestsByThread[rootThreadId] ?? wsPendingRequestsByThread[session.id] ?? [])
      : [];
    return buildUnifiedSubagentEntries({
      session,
      threadsById: wsThreadsById,
      subagents,
      subagentSummaries: summariesForRoot,
      pendingRequests,
      rootThreadId,
    });
  }, [
    session,
    isDraftNewChat,
    rootThreadId,
    wsThreadsById,
    wsSubagentsByThread,
    wsSubagentSummariesByRoot,
    wsPendingRequestsByThread,
  ]);

  const entryById = useMemo(() => {
    const map = new Map<string, SubagentEntry>();
    for (const e of subagentEntries) {
      map.set(e.id, e);
      if (e.agentName) map.set(e.agentName, e);
    }
    return map;
  }, [subagentEntries]);

  const memberByName = useMemo(() => {
    const map = new Map<string, CouncilMember>();
    for (const m of session?.members ?? []) map.set(m.name, m);
    return map;
  }, [session?.members]);

  const sideEntry = openSideThreadId ? (entryById.get(openSideThreadId) ?? null) : null;
  const mainEntry = mainViewSubagentId ? (entryById.get(mainViewSubagentId) ?? null) : null;

  // Subscribe to the open child thread stream so live deltas & work logs arrive immediately.
  const activeChildThreadId =
    (mainEntry && !mainEntry.threadId.startsWith('member:') ? mainEntry.threadId : null) ??
    (sideEntry && !sideEntry.threadId.startsWith('member:') ? sideEntry.threadId : null);

  useEffect(() => {
    if (activeChildThreadId) {
      void subscribeWsThread(activeChildThreadId).catch(() => {});
    }
  }, [activeChildThreadId, subscribeWsThread]);

  const handleStopSubagent = useCallback(
    async (entry: SubagentEntry) => {
      if (!entry.threadId.startsWith('member:')) {
        if (wsStatus === 'connected') {
          await stopWsSubagent(entry.threadId, 'Stopped by user');
        } else {
          await councilClient.stopSubagentThread(entry.threadId, { reason: 'Stopped by user' });
        }
        return;
      }
      if (entry.agentName && onKillPiece) {
        await onKillPiece(entry.agentName);
      }
    },
    [wsStatus, stopWsSubagent, onKillPiece],
  );

  const handleStopWave = useCallback(
    async (wavePhase?: string) => {
      if (!rootThreadId) return;
      if (wsStatus === 'connected') {
        await stopWsWave(rootThreadId, wavePhase, 'Stopped by user');
      } else {
        await councilClient.stopWave(rootThreadId, { wavePhase, reason: 'Stopped by user' });
      }
    },
    [rootThreadId, wsStatus, stopWsWave],
  );

  const handleRespondToRequest = useCallback(
    async (
      threadId: string,
      requestId: string,
      decision: 'approved' | 'rejected' | 'answered',
      response?: string,
    ) => {
      if (wsStatus === 'connected') {
        await respondWsRequest({ threadId, requestId, decision, response, answeredBy: 'user' });
      } else {
        await councilClient.respondToRuntimeRequest(threadId, requestId, {
          decision,
          response,
          answeredBy: 'user',
        });
      }
    },
    [wsStatus, respondWsRequest],
  );

  const handleSendSubagentMessage = useCallback(
    async (entry: SubagentEntry, text: string, modelOverride?: string) => {
      if (!entry.threadId.startsWith('member:')) {
        const provider =
          (entry.provider as
            | 'gemini'
            | 'openai'
            | 'anthropic'
            | 'openrouter'
            | 'ollama'
            | 'lmstudio'
            | 'custom'
            | undefined) ?? 'gemini';
        const modelSelection = modelOverride
          ? {
              instanceId: `byok:${provider}`,
              provider,
              model: modelOverride,
            }
          : undefined;
        if (wsStatus === 'connected') {
          await steerWsThread({ threadId: entry.threadId, text, modelSelection });
        } else {
          await councilClient.steerThread(entry.threadId, { text, modelSelection });
        }
        return;
      }
      if (entry.agentName) {
        await onSendDirectSubAgentMessage(entry.agentName, text);
      }
    },
    [wsStatus, steerWsThread, onSendDirectSubAgentMessage],
  );

  const handleRetrySubagent = useCallback(
    async (entry: SubagentEntry, modelOverride?: string) => {
      if (!entry.threadId.startsWith('member:')) {
        const provider =
          (entry.provider as
            | 'gemini'
            | 'openai'
            | 'anthropic'
            | 'openrouter'
            | 'ollama'
            | 'lmstudio'
            | 'custom'
            | undefined) ?? 'gemini';
        const modelSelection = modelOverride
          ? {
              instanceId: `byok:${provider}`,
              provider,
              model: modelOverride,
            }
          : undefined;
        await councilClient.retrySubagentThread(entry.threadId, { modelSelection });
        return;
      }
      const retryPrompt =
        'Re-run your delegated investigation carefully, fix any prior errors, and provide verified evidence with citations.';
      await handleSendSubagentMessage(entry, retryPrompt, modelOverride);
    },
    [handleSendSubagentMessage],
  );

  const handleOpenResourceFromWork = useCallback(
    (workItem: { resourceDocId?: string; resourcePage?: number; snippet?: string; title: string; resourcePath?: string }) => {
      const docId = workItem.resourceDocId;
      if (!docId) return;
      const doc = libraryDocuments.find((d) => d.id === docId);
      if (doc) {
        openPdfInRightPanel({
          doc,
          page: workItem.resourcePage ?? 1,
          highlight: workItem.snippet
            ? { page: workItem.resourcePage ?? 1, text: workItem.snippet }
            : null,
        });
        closeMainViewSubagent();
        setRightPanelTab('pdf');
        return;
      }
      onOpenLibraryPassage({
        docId,
        page: workItem.resourcePage ?? 1,
        text: workItem.snippet || workItem.title,
        title: workItem.resourcePath || workItem.title,
      });
    },
    [libraryDocuments, openPdfInRightPanel, closeMainViewSubagent, setRightPanelTab, onOpenLibraryPassage],
  );

  const handleOpenInSidePane = useCallback(
    (entry: SubagentEntry) => {
      openSubagentInSidePane(entry.id, entry.title);
    },
    [openSubagentInSidePane],
  );

  const handleOpenInMainView = useCallback(
    (entry: SubagentEntry) => {
      openSubagentInMainView(entry.id);
    },
    [openSubagentInMainView],
  );

  const handleJumpSubagentFromChat = useCallback(
    (subagentId: string) => {
      const target = entryById.get(subagentId);
      openSubagentInSidePane(target?.id ?? subagentId, target?.title ?? subagentId);
    },
    [entryById, openSubagentInSidePane],
  );

  // Full-width Main View takeover when a user Cmd/Ctrl-clicks, middle-clicks, or clicks `↗`
  if (mainEntry && session && !isDraftNewChat) {
    const projection = wsStreamsByThread[mainEntry.threadId]?.projection ?? null;
    const legacyMember = mainEntry.agentName ? (memberByName.get(mainEntry.agentName) ?? null) : null;
    const mainPending = [
      ...(wsPendingRequestsByThread[mainEntry.threadId] ?? []),
      ...(rootThreadId ? (wsPendingRequestsByThread[rootThreadId] ?? []) : []),
    ];
    return (
      <div
        ref={splitContainerRef}
        data-testid="main-view-subagent-shell"
        className="flex-1 min-h-0 flex flex-col bg-paper overflow-hidden"
      >
        <SideThreadPane
          entry={mainEntry}
          openTabs={openSideThreadTabs}
          onSelectTab={(id) => openSubagentInMainView(id)}
          onCloseTab={(id) => {
            closeSideThread(id);
            if (id === mainEntry.id) closeMainViewSubagent();
          }}
          projection={projection}
          pendingRequests={mainPending}
          member={legacyMember}
          session={session}
          models={models}
          documents={libraryDocuments}
          collections={libraryCollections}
          inMainView
          workGroupFilterMode={workGroupFilterMode}
          onChangeWorkGroupFilterMode={setWorkGroupFilterMode}
          onBackToSubagents={() => {
            closeMainViewSubagent();
            setRightPanelTab('subagents');
          }}
          onOpenParent={() => closeMainViewSubagent()}
          onClose={() => closeMainViewSubagent()}
          onStopSubagent={handleStopSubagent}
          onRetrySubagent={handleRetrySubagent}
          onSendMessage={handleSendSubagentMessage}
          onRespondToRequest={handleRespondToRequest}
          onOpenResource={handleOpenResourceFromWork}
          onInsertIntoManuscript={onInsertIntoManuscript}
          onProposeManuscriptPatch={onProposeManuscriptPatch}
          onOpenReport={() => {
            closeMainViewSubagent();
            onOpenReport();
          }}
          onOpenBoard={onOpenSubagents}
        />
      </div>
    );
  }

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
              ? `w-full lg:w-[clamp(310px,var(--chat-w),58%)] ${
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
                onOpenOverview={onOpenSubagents}
                onOpenSubAgentChat={onOpenSubAgentChat}
                onOpenSubAgentInSidePane={handleJumpSubagentFromChat}
                onRespondToChildApproval={handleRespondToRequest}
                onOpenBoard={onOpenSubagents}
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
            <ChatRightPanel
              activeTab={rightPanelTab}
              onSelectTab={(tab) => {
                setRightPanelTab(tab);
                if (tab === 'matrix') {
                  setStudioPanelMode('matrix');
                  setReportSurfaceMode('matrix');
                } else if (tab === 'storm') {
                  setStudioPanelMode('document');
                } else if (tab === 'review') {
                  setStudioPanelMode('review');
                  setReportSurfaceMode('review');
                } else if (tab === 'subagents' || tab === 'side-thread') {
                  setStudioPanelMode('subagents');
                } else if (tab === 'report') {
                  setStudioPanelMode('document');
                  setReportSurfaceMode('document');
                }
              }}
              session={session}
              models={models}
              onSessionUpdated={onSessionUpdated}
              onInspectEvidence={(evidenceId) => {
                const ev = session.evidence.find((e) => e.id === evidenceId);
                if (ev) {
                  setRightPanelTab('report');
                  setStudioPanelMode('document');
                  setReportSurfaceMode('document');
                  onOpenLibraryPassage({
                    docId: ev.vaultDocId || ev.id,
                    page: ev.vaultPageNumber ?? 1,
                    text: ev.rawSnippet || ev.fullTextExcerpt || ev.title,
                    title: ev.title,
                  });
                }
              }}
              onOpenOverview={onOpenSubagents}
              onOpenLibrary={onOpenLibraryTab}
              activePdfDoc={activePdfDoc}
              activePdfPage={activePdfPage}
              activePdfHighlight={activePdfHighlight}
              activePdfTextFallback={activePdfTextFallback}
              onClosePdf={() => {
                clearActivePdf();
                setRightPanelTab('report');
              }}
              libraryDocuments={libraryDocuments}
              onSelectPdfDoc={(doc) => {
                openPdfInRightPanel({ doc, page: 1 });
                setRightPanelTab('pdf');
              }}
              sideThreadTab={
                openSideThreadId
                  ? {
                      id: openSideThreadId,
                      title: sideEntry?.title || openSideThreadTitle || 'Subagent',
                    }
                  : null
              }
              onCloseSideThreadTab={closeSideThread}
              isMaximized={layoutSize === 'full'}
              onToggleMaximize={() =>
                onChangeLayoutSize(layoutSize === 'full' ? 'split' : 'full')
              }
              onClosePanel={() => setStudioOpen(false)}
            >
              <AnimatePresence mode="wait">
                <motion.div
                  key={rightPanelTab === 'side-thread' ? `side-${openSideThreadId}` : studioPanelMode}
                  initial={COUNCIL_MOTION.viewTransition.initial}
                  animate={COUNCIL_MOTION.viewTransition.animate}
                  exit={COUNCIL_MOTION.viewTransition.exit}
                  transition={COUNCIL_MOTION.viewTransition.transition}
                  className="flex-1 min-h-0 flex flex-col overflow-hidden"
                >
                  {rightPanelTab === 'side-thread' && sideEntry ? (
                    <SideThreadPane
                      entry={sideEntry}
                      openTabs={openSideThreadTabs}
                      onSelectTab={(id) => {
                        const target = entryById.get(id);
                        openSubagentInSidePane(id, target?.title ?? id);
                      }}
                      onCloseTab={(id) => closeSideThread(id)}
                      projection={wsStreamsByThread[sideEntry.threadId]?.projection ?? null}
                      pendingRequests={[
                        ...(wsPendingRequestsByThread[sideEntry.threadId] ?? []),
                        ...(rootThreadId ? (wsPendingRequestsByThread[rootThreadId] ?? []) : []),
                      ]}
                      member={sideEntry.agentName ? (memberByName.get(sideEntry.agentName) ?? null) : null}
                      session={session}
                      models={models}
                      documents={libraryDocuments}
                      collections={libraryCollections}
                      workGroupFilterMode={workGroupFilterMode}
                      onChangeWorkGroupFilterMode={setWorkGroupFilterMode}
                      onBackToSubagents={() => setRightPanelTab('subagents')}
                      onOpenParent={() => setRightPanelTab('report')}
                      onOpenInMainView={() => handleOpenInMainView(sideEntry)}
                      onClose={() => closeSideThread(sideEntry.id)}
                      onStopSubagent={handleStopSubagent}
                      onRetrySubagent={handleRetrySubagent}
                      onSendMessage={handleSendSubagentMessage}
                      onRespondToRequest={handleRespondToRequest}
                      onOpenResource={handleOpenResourceFromWork}
                      onInsertIntoManuscript={onInsertIntoManuscript}
                      onProposeManuscriptPatch={onProposeManuscriptPatch}
                      onOpenReport={onOpenReport}
                      onOpenBoard={onOpenSubagents}
                    />
                  ) : studioPanelMode === 'subagents' ? (
                    <SubagentsPanel
                      entries={subagentEntries}
                      selectedSubagentId={openSideThreadId}
                      onOpenInSidePane={handleOpenInSidePane}
                      onOpenInMainView={handleOpenInMainView}
                      onStopSubagent={handleStopSubagent}
                      onStopWave={handleStopWave}
                    />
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
                          if (nextMode === 'matrix') {
                            setStudioPanelMode('matrix');
                          } else if (nextMode === 'review') {
                            setStudioPanelMode('review');
                          } else {
                            setStudioPanelMode('document');
                          }
                          setReportSurfaceMode(nextMode);
                        }}
                        theme={theme}
                        onChangeTheme={setTheme}
                        readingMode={readingMode}
                        onChangeReadingMode={setReadingMode}
                        onRunCitationAudit={onRunCitationAudit}
                        auditBusy={auditBusy}
                        onOpenOverview={onOpenSubagents}
                        onOpenProtocol={onOpenSubagents}
                        onOpenLibraryPassage={onOpenLibraryPassage}
                        onAskChatWithExcerpt={onAskChatWithExcerpt}
                        pendingChatAction={pendingManuscriptAction}
                        onConsumePendingChatAction={onConsumePendingChatAction}
                      />
                    </Suspense>
                  )}
                </motion.div>
              </AnimatePresence>
            </ChatRightPanel>
          )}
        </main>
      )}
    </div>
  );
}
