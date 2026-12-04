import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowUpRight, MessageSquare, PanelLeftOpen, X } from 'lucide-react';
import type {
  CouncilMember,
  CouncilSession,
  CouncilSummary,
  MemberRole,
  ModelCatalogEntry,
  ModelCatalogMeta,
  ProviderRoutingMode,
  ProviderRoutingPolicy,
  ResearchMode,
  ResearchProviderStatus,
  ThinkingLevelOption,
} from './council/types';
import { councilClient } from './council/client';
import type { VaultWorkspaceState } from './council/ragCore';
import { normalizeThinkingLevel } from './council/protocol';
import { CouncilLogo } from './components/CouncilLogo';
import { ChatPane } from './components/ChatPane';
import { ReportStudioView, type RightPaneLayoutSize } from './components/ReportStudioView';
import { KnowledgeVaultView } from './components/KnowledgeVaultView';
import { OverviewView } from './components/OverviewView';
import { BoardView } from './components/BoardView';
import { ProvidersView } from './components/ProvidersView';
import { PieceInspectorDrawer } from './components/PieceInspectorDrawer';
import { SpawnPieceModal } from './components/Modals';

type RightTab = 'report' | 'vault' | 'overview' | 'board' | 'sources';

const RIGHT_TABS: Array<{ id: RightTab; label: string }> = [
  { id: 'report', label: 'Report' },
  { id: 'vault', label: 'Vault' },
  { id: 'overview', label: 'Overview' },
  { id: 'board', label: 'Board' },
  { id: 'sources', label: 'Sources' },
];

export default function App() {
  const [rightTab, setRightTab] = useState<RightTab>('report');
  const [mobileFocus, setMobileFocus] = useState<'chat' | 'workspace'>('chat');

  const [summaries, setSummaries] = useState<CouncilSummary[]>([]);
  const [activeId, setActiveId] = useState<string>('ai-grid-2026');
  const [isDraftNewChat, setIsDraftNewChat] = useState(false);
  const [session, setSession] = useState<CouncilSession | null>(null);

  const [providers, setProviders] = useState<ResearchProviderStatus[]>([]);
  const [models, setModels] = useState<ModelCatalogEntry[]>([]);
  const [catalogMeta, setCatalogMeta] = useState<ModelCatalogMeta | null>(null);
  const [catalogRefreshing, setCatalogRefreshing] = useState(false);

  const [selectedModel, setSelectedModel] = useState<string>('gemini-4-hydrogen');
  const [selectedThinking, setSelectedThinking] = useState<ThinkingLevelOption>('HIGH');
  const [selectedProvider, setSelectedProvider] = useState<ProviderRoutingMode>('auto');
  const [selectedResearchMode, setSelectedResearchMode] = useState<ResearchMode>('deep');
  const [chatSubmitting, setChatSubmitting] = useState(false);

  // Resizable split pane state (left chat percentage on desktop)
  const [chatWidthPct, setChatWidthPct] = useState<number>(36);
  const [layoutSize, setLayoutSize] = useState<RightPaneLayoutSize>('split');
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const splitContainerRef = useRef<HTMLDivElement>(null);

  // Council detail state
  const [selectedChannel, setSelectedChannel] = useState<string>('*');
  const [highlightedSeq, setHighlightedSeq] = useState<number | null>(null);
  const [inspectedPieceName, setInspectedPieceName] = useState<string | null>(null);
  const [showSpawnModal, setShowSpawnModal] = useState(false);
  const [monitorBusy, setMonitorBusy] = useState(false);
  const [auditBusy, setAuditBusy] = useState(false);
  const [wakeAllBusy, setWakeAllBusy] = useState(false);
  const [vaultState, setVaultState] = useState<VaultWorkspaceState | null>(null);
  const [vaultUploading, setVaultUploading] = useState(false);
  const [bannerNotice, setBannerNotice] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const rightScrollRef = useRef<HTMLDivElement>(null);

  const refreshSummaries = useCallback(async () => {
    const res = await councilClient.listCouncils();
    setSummaries(res.councils);
    return res.councils;
  }, []);

  const refreshCatalog = useCallback(async (force = false) => {
    setCatalogRefreshing(true);
    try {
      const providersRes = await councilClient.getProviders(force);
      setProviders(providersRes.providers);
      setModels(providersRes.models);
      setCatalogMeta(providersRes.catalogMeta);
    } finally {
      setCatalogRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [councilsRes, providersRes] = await Promise.all([
          councilClient.listCouncils(),
          councilClient.getProviders(false),
        ]);
        if (cancelled) return;
        setSummaries(councilsRes.councils);
        setProviders(providersRes.providers);
        setModels(providersRes.models);
        setCatalogMeta(providersRes.catalogMeta);

        if (councilsRes.councils.length > 0) {
          const preferred =
            councilsRes.councils.find((c) => c.id === 'ai-grid-2026')?.id ??
            councilsRes.councils[0].id;
          setActiveId(preferred);
        } else {
          setIsDraftNewChat(true);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to connect to /council server.');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;

    councilClient
      .getCouncil(activeId)
      .then((data) => {
        if (!cancelled) {
          setSession(data);
          setSelectedModel(data.defaultModel || 'gemini-4-hydrogen');
          setSelectedThinking(
            normalizeThinkingLevel(data.defaultModel || 'gemini-4-hydrogen', data.defaultThinkingLevel),
          );
          setSelectedProvider(data.providerPolicy?.mode ?? 'auto');
          if (data.researchMode) {
            setSelectedResearchMode(data.researchMode);
          }
          setLoadError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Unable to load workspace.');
        }
      });

    councilClient
      .getVault(activeId)
      .then((vault) => {
        if (!cancelled) setVaultState(vault);
      })
      .catch(() => {
        if (!cancelled) setVaultState(null);
      });

    const unsubscribe = councilClient.subscribeStream(activeId, (updated) => {
      if (!cancelled) {
        setSession(updated);
        // Sync updated AI-generated session titles and metadata live into the session switcher
        setSummaries((prev) =>
          prev.map((item) =>
            item.id === updated.id
              ? {
                  ...item,
                  title: updated.title,
                  status: updated.status,
                  orchestrationStage: updated.orchestrationStage,
                  updatedAt: updated.updatedAt,
                  memberCount: updated.members.filter((m) => m.state !== 'killed').length,
                  boardSeq: updated.boardSeq,
                  wordCount: updated.report.wordCount,
                }
              : item,
          ),
        );
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [activeId]);

  useEffect(() => {
    if (rightScrollRef.current && rightTab !== 'board') {
      rightScrollRef.current.scrollTop = 0;
    }
  }, [rightTab]);

  useEffect(() => {
    if (!isDraggingSplit) return;
    const handlePointerMove = (e: PointerEvent) => {
      const container = splitContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rawPct = ((e.clientX - rect.left) / rect.width) * 100;
      const clamped = Math.min(60, Math.max(25, rawPct));
      setChatWidthPct(clamped);
      setLayoutSize(clamped <= 31 ? 'wide' : 'split');
    };
    const handlePointerUp = () => {
      setIsDraggingSplit(false);
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, [isDraggingSplit]);

  const handleLayoutSizeChange = (size: RightPaneLayoutSize) => {
    setLayoutSize(size);
    if (size === 'split') setChatWidthPct(36);
    else if (size === 'wide') setChatWidthPct(28);
  };

  const handleModelChange = (model: string) => {
    const nextThinking = normalizeThinkingLevel(model, selectedThinking);
    setSelectedModel(model);
    setSelectedThinking(nextThinking);
    if (!isDraftNewChat && session) {
      councilClient
        .updateModelSettings(session.id, { model, thinkingLevel: nextThinking })
        .catch(() => {});
    }
  };

  const handleThinkingChange = (level: ThinkingLevelOption) => {
    const nextThinking = normalizeThinkingLevel(selectedModel, level);
    setSelectedThinking(nextThinking);
    if (!isDraftNewChat && session) {
      councilClient
        .updateModelSettings(session.id, { model: selectedModel, thinkingLevel: nextThinking })
        .catch(() => {});
    }
  };

  const handleProviderChange = (provider: ProviderRoutingMode) => {
    setSelectedProvider(provider);
    if (!isDraftNewChat && session) {
      councilClient
        .updateProviderPolicy(session.id, { ...session.providerPolicy, mode: provider })
        .catch(() => {});
    }
  };

  const handleStartNewChat = () => {
    setIsDraftNewChat(true);
    setRightTab('report');
    setLayoutSize('split');
    setChatWidthPct(40);
    setMobileFocus('chat');
  };

  const handleSelectSession = (id: string) => {
    setIsDraftNewChat(false);
    setActiveId(id);
    setHighlightedSeq(null);
    setRightTab('report');
  };

  const handleSendChatPrompt = async (prompt: string) => {
    setChatSubmitting(true);
    try {
      if (isDraftNewChat || !session) {
        const created = await councilClient.startChatResearch({
          prompt,
          model: selectedModel,
          thinkingLevel: selectedThinking,
          providerMode: selectedProvider,
          researchMode: selectedResearchMode,
        });
        setIsDraftNewChat(false);
        setActiveId(created.id);
        setSession(created);
        setRightTab('report');
        await refreshSummaries();
      } else {
        const updated = await councilClient.continueChat(session.id, {
          prompt,
          model: selectedModel,
          thinkingLevel: selectedThinking,
          providerMode: selectedProvider,
          researchMode: selectedResearchMode,
        });
        setSession(updated);
        setRightTab('report');
        await refreshSummaries();
      }
    } finally {
      setChatSubmitting(false);
    }
  };

  const handleStopRun = async () => {
    if (!session) return;
    const updated = await councilClient.stopChatResearch(session.id);
    setSession(updated);
    await refreshSummaries();
  };

  const handleEditMessage = async (messageId: string, prompt: string) => {
    if (!session) return;
    const updated = await councilClient.editChatMessage(session.id, messageId, {
      prompt,
      model: selectedModel,
      thinkingLevel: selectedThinking,
      providerMode: selectedProvider,
      researchMode: selectedResearchMode,
    });
    setSession(updated);
    setRightTab('report');
    await refreshSummaries();
  };

  const handleRetryMessage = async (messageId: string) => {
    if (!session) return;
    const updated = await councilClient.retryChatMessage(session.id, messageId, {
      model: selectedModel,
      thinkingLevel: selectedThinking,
      providerMode: selectedProvider,
      researchMode: selectedResearchMode,
    });
    setSession(updated);
    setRightTab('report');
    await refreshSummaries();
  };

  const handleUpdateVisibleModels = async (visibleModelIds: string[]) => {
    const res = await councilClient.updateVisibleModels(visibleModelIds);
    setModels(res.models);
    setCatalogMeta(res.catalogMeta);
    const nextVisible = res.models.filter((m) => m.visibleInChat);
    if (nextVisible.length > 0 && !nextVisible.some((m) => m.id === selectedModel)) {
      const fallbackModel = nextVisible[0].id;
      const nextThinking = normalizeThinkingLevel(fallbackModel, selectedThinking);
      setSelectedModel(fallbackModel);
      setSelectedThinking(nextThinking);
      if (!isDraftNewChat && session) {
        councilClient
          .updateModelSettings(session.id, { model: fallbackModel, thinkingLevel: nextThinking })
          .catch(() => {});
      }
    }
  };

  const handleSaveReport = async (markdown: string, title?: string) => {
    if (!session) return;
    const res = await councilClient.saveReport(session.id, { markdown, title });
    setSession((prev) =>
      prev ? { ...prev, title: res.title, report: res.report } : prev,
    );
    await refreshSummaries();
  };

  const handleJumpToSeq = (seq: number) => {
    setSelectedChannel('*');
    setHighlightedSeq(seq);
    setRightTab('board');
    setMobileFocus('workspace');
  };

  const handleOpenPieceByName = (name: string) => {
    setInspectedPieceName(name);
  };

  const handleSpawnPiece = async (payload: {
    name: string;
    role: MemberRole;
    brief: string;
    channels: string[];
    ownedSections?: string[];
    fork?: string;
    n?: number;
  }) => {
    if (!session) return;
    await councilClient.spawnPiece(session.id, payload);
    const fresh = await councilClient.getCouncil(session.id);
    setSession(fresh);
    setBannerNotice(`Spawned piece "${payload.name}" on #${payload.channels[0] ?? 'main'}.`);
  };

  const handlePostMessage = async (text: string, channel: string) => {
    if (!session) return;
    await councilClient.postMessage(session.id, { text, channel });
    const fresh = await councilClient.getCouncil(session.id);
    setSession(fresh);
    await refreshSummaries();
  };

  const handleCreateChannel = async (channel: string, topic: string) => {
    if (!session) return;
    await councilClient.manageChannel(session.id, { op: 'create', channel, topic });
    const fresh = await councilClient.getCouncil(session.id);
    setSession(fresh);
  };

  const handleRelayFeedback = async (feedback: string, isDefault: boolean) => {
    if (!session) return;
    await councilClient.relayFeedback(session.id, { feedback, isDefault });
    const fresh = await councilClient.getCouncil(session.id);
    setSession(fresh);
  };

  const handleRunMonitorTick = async () => {
    if (!session) return;
    setMonitorBusy(true);
    try {
      const res = await councilClient.runMonitorTick(session.id);
      const fresh = await councilClient.getCouncil(session.id);
      setSession(fresh);
      setBannerNotice(`Monitor tick: ${res.decision.reason}`);
    } finally {
      setMonitorBusy(false);
    }
  };

  const handleUpdateProviderPolicy = async (policy: ProviderRoutingPolicy) => {
    if (!session) return;
    await councilClient.updateProviderPolicy(session.id, policy);
    const fresh = await councilClient.getCouncil(session.id);
    setSession(fresh);
    setSelectedProvider(fresh.providerPolicy.mode);
  };

  const handleSwitchModel = async (name: string, model: string) => {
    if (!session) return;
    await councilClient.switchPieceModel(session.id, name, model);
    const fresh = await councilClient.getCouncil(session.id);
    setSession(fresh);
  };

  const handleRunTurn = async (name: string) => {
    if (!session) return;
    await councilClient.runPieceTurn(session.id, name);
    setBannerNotice(`Woke ${name} for a live turn.`);
  };

  const handleKillPiece = async (name: string) => {
    if (!session) return;
    await councilClient.killPiece(session.id, name);
    const fresh = await councilClient.getCouncil(session.id);
    setSession(fresh);
    setBannerNotice(`Retired ${name} permanently.`);
  };

  const handleWakeAllPieces = async () => {
    if (!session) return;
    setWakeAllBusy(true);
    try {
      const res = await councilClient.wakeAllPieces(session.id);
      setSession(res.session);
      setBannerNotice(
        res.woken.length > 0
          ? `Woke ${res.woken.length} specialist piece${res.woken.length === 1 ? '' : 's'} in parallel (${res.woken.join(', ')}).`
          : 'All eligible pieces are already active.',
      );
    } catch (err) {
      setBannerNotice(err instanceof Error ? err.message : 'Unable to wake council pieces.');
    } finally {
      setWakeAllBusy(false);
    }
  };

  const [allocateBusy, setAllocateBusy] = useState(false);

  const handleAllocateModels = async () => {
    if (!session) return;
    setAllocateBusy(true);
    try {
      const res = await councilClient.allocateSubAgentModels(session.id, selectedModel);
      setSession(res.session);
      setBannerNotice(res.plan.summary);
    } catch (err) {
      setBannerNotice(
        err instanceof Error ? err.message : 'Unable to allocate sub-agent models.',
      );
    } finally {
      setAllocateBusy(false);
    }
  };

  const handleRunCitationAudit = async () => {
    if (!session) return;
    setAuditBusy(true);
    try {
      const res = await councilClient.runCitationAuditPass(session.id);
      setSession(res.session);
      setBannerNotice(
        `Citation audit complete: ${res.verifiedCount}/${res.checkedCount} verified${res.flaggedCount > 0 ? `, ${res.flaggedCount} flagged for review` : ''}.`,
      );
    } catch (err) {
      setBannerNotice(err instanceof Error ? err.message : 'Citation audit failed.');
    } finally {
      setAuditBusy(false);
    }
  };

  const handleChatVaultUpload = async (files: File[]) => {
    if (!session || files.length === 0) return;
    setVaultUploading(true);
    try {
      const res = await councilClient.uploadVaultFiles(session.id, files);
      setVaultState(res.vault);
      setRightTab('vault');
      setMobileFocus('workspace');
      if (res.documents.length > 0) {
        setBannerNotice(
          `OCR & RAG indexed ${res.documents.length} file${res.documents.length === 1 ? '' : 's'} into Knowledge Vault (${res.vault.totalChunks} total chunks).`,
        );
      }
      if (res.errors.length > 0) {
        setBannerNotice(res.errors.map((e) => `${e.filename}: ${e.error}`).join(' · '));
      }
    } finally {
      setVaultUploading(false);
    }
  };

  const inspectedMember: CouncilMember | null =
    session && inspectedPieceName
      ? session.members.find((m) => m.name === inspectedPieceName) ?? null
      : null;

  const visibleChatModels = useMemo(() => {
    const flagged = models.filter((m) => m.visibleInChat);
    const list = flagged.length > 0 ? flagged.slice(0, 6) : models.slice(0, 6);
    if (
      selectedModel &&
      list.length > 0 &&
      !list.some((m) => m.id === selectedModel)
    ) {
      const activeEntry = models.find((m) => m.id === selectedModel);
      if (activeEntry) {
        return [activeEntry, ...list.slice(0, 5)];
      }
    }
    return list;
  }, [models, selectedModel]);

  return (
    <div className="min-h-screen h-screen flex flex-col bg-[#F5F6F8] text-[#111317] overflow-hidden">
      {/* Strict 3-Zone Editorial Top Bar */}
      <header className="h-14 shrink-0 border-b border-[#E4E7EC] bg-white px-4 sm:px-6 flex items-center justify-between gap-8">
        {/* Zone 1: Single-line Bespoke Architectural Brand Lockup */}
        <a
          href="#report"
          onClick={(e) => {
            e.preventDefault();
            setRightTab('report');
          }}
          className="inline-flex items-center whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#111317]/30 rounded-md"
        >
          <CouncilLogo />
        </a>

        {/* Zone 2: 4 Clean Single-Line Nav Tabs with Spring Underline */}
        <nav aria-label="Right workspace views" className="hidden md:flex items-center gap-7 h-full">
          {RIGHT_TABS.map((tab) => {
            const active = rightTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  if (isDraftNewChat && tab.id !== 'report' && summaries.length > 0) {
                    setIsDraftNewChat(false);
                    if (!session) {
                      handleSelectSession(summaries[0].id);
                    }
                  }
                  setRightTab(tab.id);
                  setMobileFocus('workspace');
                }}
                className={`relative h-full inline-flex items-center gap-1.5 text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active ? 'text-[#111317]' : 'text-[#6C7486] hover:text-[#111317]'
                }`}
              >
                <span>{tab.label}</span>
                {tab.id === 'vault' && (vaultState?.documents.length ?? 0) > 0 && (
                  <span className="font-mono tabular-nums text-[11px] text-[#6C7486]">
                    ({vaultState?.documents.length})
                  </span>
                )}
                {active && (
                  <motion.span
                    layoutId="header-tab-underline"
                    transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                    className="absolute left-0 right-0 bottom-0 h-[2px] bg-[#111317] rounded-full"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single Primary Action */}
        <button
          type="button"
          onClick={handleStartNewChat}
          className="btn-ink px-4 py-2 text-[12.5px] font-medium rounded-lg whitespace-nowrap shrink-0"
        >
          New Research
        </button>
      </header>

      {/* Compact Mobile Switcher (<lg screens) */}
      <nav
        aria-label="Mobile workspace navigation"
        className="lg:hidden shrink-0 border-b border-[#E4E7EC] bg-white px-3 py-1 flex items-center justify-between gap-1 overflow-x-auto"
      >
        <button
          type="button"
          onClick={() => setMobileFocus('chat')}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors ${
            mobileFocus === 'chat'
              ? 'border-[#111317] text-[#111317]'
              : 'border-transparent text-[#6C7486]'
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
          Chat
        </button>
        {RIGHT_TABS.map((tab) => {
          const active = mobileFocus === 'workspace' && rightTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                if (isDraftNewChat && tab.id !== 'report' && summaries.length > 0) {
                  setIsDraftNewChat(false);
                  if (!session) {
                    handleSelectSession(summaries[0].id);
                  }
                }
                setRightTab(tab.id);
                setMobileFocus('workspace');
              }}
              className={`px-2.5 py-1.5 text-[12px] font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors ${
                active
                  ? 'border-[#111317] text-[#111317]'
                  : 'border-transparent text-[#6C7486]'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </nav>

      {/* Transient Feedback Notice */}
      {bannerNotice && (
        <div className="shrink-0 bg-[#111317] text-white px-5 py-2 flex items-center justify-between text-[12px]">
          <span>{bannerNotice}</span>
          <button
            type="button"
            onClick={() => setBannerNotice(null)}
            aria-label="Dismiss notice"
            className="text-white/70 hover:text-white"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Split Workspace: Left Chat | Precision Resize Handle | Right Report & Council Views */}
      <div
        ref={splitContainerRef}
        className={`flex-1 min-h-0 flex relative overflow-hidden ${
          isDraggingSplit ? 'select-none cursor-col-resize' : ''
        }`}
      >
        {/* LEFT SIDE: Calm Editorial Chat Studio */}
        {layoutSize !== 'full' && (
          <div
            style={{ ['--chat-w' as string]: `${chatWidthPct}%` }}
            className={`h-full min-w-0 shrink-0 w-full lg:w-[var(--chat-w)] ${
              mobileFocus === 'chat' ? 'flex' : 'hidden lg:flex'
            }`}
            data-testid="left-chat-pane"
          >
            <div className="w-full h-full min-w-0">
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
                submitting={chatSubmitting}
                onChangeModel={handleModelChange}
                onChangeThinking={handleThinkingChange}
                onChangeProvider={handleProviderChange}
                onChangeResearchMode={setSelectedResearchMode}
                onSelectSession={handleSelectSession}
                onStartNewChat={handleStartNewChat}
                onSendPrompt={handleSendChatPrompt}
                onStopRun={handleStopRun}
                onEditMessage={handleEditMessage}
                onRetryMessage={handleRetryMessage}
                onOpenReport={() => {
                  setRightTab('report');
                  setMobileFocus('workspace');
                }}
                onOpenOverview={() => {
                  if (isDraftNewChat && summaries.length > 0) {
                    setIsDraftNewChat(false);
                    if (!session) {
                      handleSelectSession(summaries[0].id);
                    }
                  }
                  setRightTab('overview');
                  setMobileFocus('workspace');
                }}
                onOpenBoard={() => {
                  setRightTab('board');
                  setMobileFocus('workspace');
                }}
                onOpenModelSettings={() => {
                  setRightTab('sources');
                  setMobileFocus('workspace');
                }}
                vaultDocumentCount={vaultState?.documents.length ?? 0}
                vaultUploading={vaultUploading}
                onUploadVaultFiles={handleChatVaultUpload}
                onOpenVault={() => {
                  if (isDraftNewChat && summaries.length > 0) {
                    setIsDraftNewChat(false);
                    if (!session) {
                      handleSelectSession(summaries[0].id);
                    }
                  }
                  setRightTab('vault');
                  setMobileFocus('workspace');
                }}
              />
            </div>
          </div>
        )}

        {/* Precision Desktop Resize Handle */}
        {layoutSize !== 'full' && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize chat and report panels"
            aria-valuenow={Math.round(chatWidthPct)}
            aria-valuemin={25}
            aria-valuemax={60}
            tabIndex={0}
            onPointerDown={(e) => {
              e.preventDefault();
              setIsDraggingSplit(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') setChatWidthPct((w) => Math.max(25, w - 3));
              if (e.key === 'ArrowRight') setChatWidthPct((w) => Math.min(60, w + 3));
            }}
            className="hidden lg:flex w-[5px] -mx-[2px] z-20 shrink-0 cursor-col-resize items-center justify-center group focus:outline-none"
          >
            <span className="w-[1px] h-full bg-[#E4E7EC] group-hover:w-[2px] group-hover:bg-[#111317]/60 group-focus:w-[2px] group-focus:bg-[#111317] transition-all" />
          </div>
        )}

        {/* RIGHT SIDE: Archival Paper Report Studio + Overview / Board / Sources */}
        <main
          className={`flex-1 min-w-0 h-full flex flex-col bg-[#F5F6F8] relative ${
            mobileFocus === 'workspace' ? 'flex' : 'hidden lg:flex'
          }`}
          data-testid="right-workspace-pane"
        >
          {/* Restore Chat Strip when in Full Focus Mode */}
          {layoutSize === 'full' && (
            <div className="hidden lg:flex items-center justify-between px-5 py-1.5 border-b border-[#E4E7EC] bg-white">
              <button
                type="button"
                onClick={() => handleLayoutSizeChange('split')}
                className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#111317] hover:text-[#1D4ED8] transition-colors"
              >
                <PanelLeftOpen className="w-3.5 h-3.5" aria-hidden="true" />
                Show Chat Panel
              </button>
              <span className="text-[11.5px] text-[#6C7486]">Full-width reading & editing mode</span>
            </div>
          )}

          {loadError ? (
            <div className="flex-1 flex items-center justify-center px-6">
              <div className="paper-sheet rounded-2xl max-w-md w-full p-8 text-center space-y-2">
                <h1 className="font-editorial text-[20px] font-medium text-[#111317]">
                  Workspace Unavailable
                </h1>
                <p className="text-[13.5px] text-[#B91C1C]">{loadError}</p>
              </div>
            </div>
          ) : isDraftNewChat ? (
            <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
              <div className="paper-sheet rounded-2xl max-w-lg w-full px-10 py-12 space-y-4">
                <div className="text-[11.5px] font-mono text-[#6C7486]">
                  Direct Publication Editor · Grounded Source Dossiers
                </div>
                <h2 className="font-editorial text-[26px] font-medium tracking-[-0.02em] text-[#111317] leading-tight">
                  Your report will open here
                </h2>
                <p className="text-[13.5px] text-[#525A6A] leading-[1.7]">
                  Send a topic or multi-topic brief on the left. Once the Council completes live scout research and citation verification, the formatted publication opens directly here—ready to read, click-to-edit, customize, and export as Markdown.
                </p>
                {summaries.length > 0 && (
                  <div className="pt-3">
                    <button
                      type="button"
                      onClick={() => handleSelectSession(summaries[0].id)}
                      className="btn-subtle inline-flex items-center gap-2 px-4 py-2 text-[12.5px] font-medium rounded-xl"
                    >
                      <span>
                        Open Latest Report: {summaries[0].title.slice(0, 38)}
                        {summaries[0].title.length > 38 ? '…' : ''}
                      </span>
                      <ArrowUpRight className="w-3.5 h-3.5 text-[#6C7486]" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          ) : !session ? (
            <div className="max-w-3xl mx-auto w-full px-8 py-12">
              <div className="paper-sheet rounded-2xl p-10 space-y-5">
                <div className="h-4 w-36 bg-[#EEF0F3] rounded animate-pulse" />
                <div className="h-9 w-4/5 bg-[#EEF0F3] rounded animate-pulse" />
                <div className="space-y-2.5 pt-4">
                  <div className="h-3.5 w-full bg-[#F5F6F8] rounded animate-pulse" />
                  <div className="h-3.5 w-11/12 bg-[#F5F6F8] rounded animate-pulse" />
                  <div className="h-3.5 w-4/5 bg-[#F5F6F8] rounded animate-pulse" />
                </div>
              </div>
            </div>
          ) : rightTab === 'report' ? (
            <ReportStudioView
              session={session}
              layoutSize={layoutSize}
              onChangeLayoutSize={handleLayoutSizeChange}
              onSaveReport={handleSaveReport}
            />
          ) : rightTab === 'overview' ? (
            <div className="flex-1 min-h-0 flex flex-col bg-white overflow-hidden">
              <OverviewView
                session={session}
                models={models}
                vaultDocumentCount={vaultState?.documents.length ?? 0}
                onJumpToSeq={handleJumpToSeq}
                onOpenPieceByName={handleOpenPieceByName}
                onRelayFeedback={handleRelayFeedback}
                onOpenSpawnModal={() => setShowSpawnModal(true)}
                onRunMonitorTick={handleRunMonitorTick}
                onRunPieceTurn={handleRunTurn}
                onSwitchPieceModel={handleSwitchModel}
                onSendDirective={handlePostMessage}
                onWakeAllPieces={handleWakeAllPieces}
                onRunCitationAudit={handleRunCitationAudit}
                onAllocateModels={handleAllocateModels}
                monitorBusy={monitorBusy}
                auditBusy={auditBusy}
                wakeAllBusy={wakeAllBusy}
                allocateBusy={allocateBusy}
              />
            </div>
          ) : (
            <div ref={rightScrollRef} className="flex-1 min-h-0 overflow-y-auto bg-[#F5F6F8]">
              {rightTab === 'vault' ? (
                <KnowledgeVaultView
                  councilId={session.id}
                  vault={vaultState}
                  onVaultUpdated={setVaultState}
                  onAskInCouncilChat={(prompt) => {
                    void handleSendChatPrompt(prompt);
                  }}
                />
              ) : rightTab === 'board' ? (
                <BoardView
                  session={session}
                  selectedChannel={selectedChannel}
                  highlightedSeq={highlightedSeq}
                  onSelectChannel={setSelectedChannel}
                  onJumpToSeq={handleJumpToSeq}
                  onOpenPieceByName={handleOpenPieceByName}
                  onPostMessage={handlePostMessage}
                  onCreateChannel={handleCreateChannel}
                />
              ) : (
                <ProvidersView
                  session={session}
                  providers={providers}
                  models={models}
                  catalogMeta={catalogMeta}
                  catalogRefreshing={catalogRefreshing}
                  onRefreshCatalog={refreshCatalog}
                  onUpdateVisibleModels={handleUpdateVisibleModels}
                  onUpdatePolicy={handleUpdateProviderPolicy}
                />
              )}
            </div>
          )}
        </main>
      </div>

      {/* Piece Inspector Drawer */}
      <PieceInspectorDrawer
        member={inspectedMember}
        models={models}
        nowLine={inspectedMember ? session?.view.now?.[inspectedMember.name] : undefined}
        onClose={() => setInspectedPieceName(null)}
        onSwitchModel={handleSwitchModel}
        onRunTurn={handleRunTurn}
        onKillPiece={handleKillPiece}
      />

      {/* Spawn Piece Modal (opened from Overview) */}
      {session && (
        <SpawnPieceModal
          open={showSpawnModal}
          session={session}
          onClose={() => setShowSpawnModal(false)}
          onSpawn={handleSpawnPiece}
        />
      )}
    </div>
  );
}
