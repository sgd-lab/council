import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  Download,
  Edit3,
  Eraser,
  Keyboard,
  MoreVertical,
  Pin,
  Plus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { CouncilSession, CouncilSummary } from '../../council/types';
import { COUNCIL_MOTION } from '../../design/motion';
import { summarizeSwarmProgress } from './LiveCouncilActivityDrawer';
import {
  WORK_GROUP_FILTER_MODES,
  type WorkGroupFilterMode,
} from './TimelineWorkGroupRows.logic';

export interface ChatHeaderBarProps {
  session: CouncilSession | null;
  isDraftNewChat: boolean;
  summaries: CouncilSummary[];
  hideSessionDrawer: boolean;
  scopedDocCount: number;
  hasDraft: boolean;
  showSearchSettings: boolean;
  copiedChatMd: boolean;
  onSelectSession: (id: string) => void;
  onRenameSession?: (id: string, title: string) => Promise<void>;
  onDeleteSession?: (id: string) => Promise<void>;
  onDeleteCurrentSession?: () => Promise<void> | void;
  onStartNewChat: () => void;
  onOpenScopePicker: () => void;
  onOpenImportModal?: () => void;
  onOpenVault?: () => void;
  onToggleSearchSettings: () => void;
  onOpenShortcuts?: () => void;
  onClearDraft: () => void;
  onRunCitationAudit?: () => Promise<void> | void;
  onExportReport?: () => void;
  onOpenReport: () => void;
  onCopyChatAsMarkdown: () => Promise<void>;
  pinnedMemoryCount?: number;
  onOpenPinnedMemory?: () => void;
  workGroupFilterMode?: WorkGroupFilterMode;
  onChangeWorkGroupFilterMode?: (mode: WorkGroupFilterMode) => void;
}

export const ChatHeaderBar = memo(function ChatHeaderBar({
  session,
  isDraftNewChat,
  summaries,
  hideSessionDrawer,
  scopedDocCount,
  hasDraft,
  showSearchSettings,
  copiedChatMd,
  onSelectSession,
  onRenameSession,
  onDeleteSession,
  onDeleteCurrentSession,
  onStartNewChat,
  onOpenScopePicker,
  onOpenImportModal,
  onOpenVault,
  onToggleSearchSettings,
  onOpenShortcuts,
  onClearDraft,
  onRunCitationAudit,
  onExportReport,
  onOpenReport,
  onCopyChatAsMarkdown,
  pinnedMemoryCount = 0,
  onOpenPinnedMemory,
  workGroupFilterMode,
  onChangeWorkGroupFilterMode,
}: ChatHeaderBarProps) {
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false);
  const [sessionSearch, setSessionSearch] = useState('');
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [sessionActionBusy, setSessionActionBusy] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [inlineRenaming, setInlineRenaming] = useState(false);
  const [inlineRenameDraft, setInlineRenameDraft] = useState('');
  const [confirmDeleteCurrent, setConfirmDeleteCurrent] = useState(false);

  const sessionMenuRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!sessionMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (sessionMenuRef.current && !sessionMenuRef.current.contains(e.target as Node)) {
        setSessionMenuOpen(false);
        setRenamingSessionId(null);
        setConfirmDeleteId(null);
      }
    };
    window.addEventListener('mousedown', onDocClick);
    return () => window.removeEventListener('mousedown', onDocClick);
  }, [sessionMenuOpen]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
        setConfirmDeleteCurrent(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMoreMenuOpen(false);
        setConfirmDeleteCurrent(false);
      }
    };
    window.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [moreMenuOpen]);

  const filteredSummaries = useMemo(() => {
    const q = sessionSearch.trim().toLowerCase();
    if (!q) return summaries;
    return summaries.filter(
      (s) => s.title.toLowerCase().includes(q) || s.id.toLowerCase().includes(q),
    );
  }, [summaries, sessionSearch]);

  const recentTopSummaries = useMemo(
    () =>
      [...summaries]
        .sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''))
        .slice(0, 5),
    [summaries],
  );

  const isSessionActive = Boolean(
    session &&
      !isDraftNewChat &&
      (session.orchestrationStage === 'planning' ||
        session.orchestrationStage === 'researching' ||
        session.orchestrationStage === 'synthesizing' ||
        session.orchestrationStage === 'auditing'),
  );

  const swarmProgress = useMemo(() => {
    if (!session || isDraftNewChat) return null;
    return summarizeSwarmProgress({
      members: session.members,
      activities: session.liveActivities ?? [],
    });
  }, [session, isDraftNewChat]);

  const handleInlineRenameSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const clean = inlineRenameDraft.trim();
    if (!clean || !session || !onRenameSession) {
      setInlineRenaming(false);
      return;
    }
    setSessionActionBusy(true);
    try {
      await onRenameSession(session.id, clean);
    } catch {
      // Parent handler reports rename errors; prevent unhandled rejection.
    } finally {
      setSessionActionBusy(false);
      setInlineRenaming(false);
    }
  };

  return (
    <div className="h-11 shrink-0 border-b border-hairline px-3.5 flex items-center justify-between gap-2 bg-paper">
      <div ref={sessionMenuRef} className="relative min-w-0 flex-1 max-w-[340px]">
        {inlineRenaming && session ? (
          <form
            onSubmit={(e) => void handleInlineRenameSubmit(e)}
            className="flex items-center gap-1"
          >
            <input
              type="text"
              autoFocus
              value={inlineRenameDraft}
              onChange={(e) => setInlineRenameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setInlineRenaming(false);
              }}
              aria-label="Rename research session"
              className="flex-1 min-w-0 px-2 py-1 text-[12.5px] font-medium rounded-lg bg-desk border border-accent text-ink focus:outline-none"
            />
            <button
              type="submit"
              disabled={sessionActionBusy}
              aria-label="Save session title"
              className="p-1 rounded-md bg-ink text-paper hover:opacity-90"
            >
              <Check className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setInlineRenaming(false)}
              aria-label="Cancel rename"
              className="p-1 rounded-md text-ink-muted hover:text-ink"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </form>
        ) : (
          <button
            type="button"
            id="session-select"
            aria-label={hideSessionDrawer ? 'Session details and rename' : 'Switch research session'}
            aria-expanded={sessionMenuOpen}
            onClick={() => setSessionMenuOpen((v) => !v)}
            className="group inline-flex items-center gap-1.5 max-w-full px-2 py-1 rounded-lg hover:bg-recessed/70 text-[13px] font-medium text-ink transition-colors"
          >
            <span className="truncate">
              {isDraftNewChat ? 'New Research' : session?.title || 'Untitled Research'}
            </span>
            <ChevronDown
              className="w-3.5 h-3.5 text-ink-faint group-hover:text-ink-muted shrink-0 transition-colors"
              aria-hidden="true"
            />
          </button>
        )}

        {sessionMenuOpen && (
          <div className="absolute left-0 top-full mt-1.5 w-80 max-w-[90vw] z-40 popover-surface rounded-xl overflow-hidden">
            {hideSessionDrawer ? (
              <div className="p-2.5 space-y-2">
                <div className="px-1 space-y-1">
                  <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-faint">
                    Active Session
                  </div>
                  <div className="text-[13px] font-semibold text-ink leading-snug">
                    {isDraftNewChat ? 'New Research Draft' : session?.title || 'Untitled Research'}
                  </div>
                  {onChangeWorkGroupFilterMode && (
                  <>
                    <div className="my-1 border-t border-hairline" />
                    <div
                      role="group"
                      aria-label="Activity log filter"
                      data-testid="chat-menu-activity-filter"
                      className="px-2 py-1.5 space-y-1"
                    >
                      <div className="text-[10px] font-mono uppercase tracking-[0.06em] text-ink-faint px-0.5">
                        Activity log
                      </div>
                      <div className="grid grid-cols-2 gap-1">
                        {WORK_GROUP_FILTER_MODES.map((opt) => {
                          const active = workGroupFilterMode === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              aria-pressed={active}
                              title={opt.description}
                              data-testid={`chat-menu-work-filter-${opt.id}`}
                              onClick={() => onChangeWorkGroupFilterMode(opt.id)}
                              className={`px-2 py-1 rounded-md text-[11px] font-medium text-left transition-colors ${
                                active
                                  ? 'bg-accent-tint text-accent'
                                  : 'bg-desk/70 text-ink-secondary hover:bg-recessed hover:text-ink'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}

                {session && !isDraftNewChat && (
                    <div className="text-[11px] font-mono tabular-nums text-ink-muted">
                      {session.evidence.length} sources · {session.members.length} pieces
                      {session.citations.length > 0 ? ` · ${session.citations.length} citations` : ''}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  {session && !isDraftNewChat && onRenameSession && (
                    <button
                      type="button"
                      onClick={() => {
                        setSessionMenuOpen(false);
                        setInlineRenameDraft(session.title);
                        setInlineRenaming(true);
                      }}
                      className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-desk hover:bg-recessed text-[12px] font-medium text-ink transition-colors"
                    >
                      <Edit3 className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                      <span>Rename</span>
                    </button>
                  )}
                  {!isDraftNewChat && (
                    <button
                      type="button"
                      onClick={() => {
                        setSessionMenuOpen(false);
                        onStartNewChat();
                      }}
                      className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-desk hover:bg-recessed text-[12px] font-medium text-ink transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                      <span>New Chat</span>
                    </button>
                  )}
                </div>

                {recentTopSummaries.length > 0 && (
                  <div className="pt-1.5 border-t border-hairline space-y-0.5">
                    <div className="px-1.5 pb-1 text-[10px] font-mono uppercase tracking-[0.06em] text-ink-faint">
                      Recent Sessions
                    </div>
                    {recentTopSummaries.map((s) => {
                      const isCurrent = !isDraftNewChat && session?.id === s.id;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => {
                            setSessionMenuOpen(false);
                            onSelectSession(s.id);
                          }}
                          className={`w-full text-left px-2 py-1.5 rounded-lg transition-colors flex items-center justify-between gap-2 ${
                            isCurrent
                              ? 'bg-recessed text-ink font-medium'
                              : 'text-ink-secondary hover:bg-desk hover:text-ink'
                          }`}
                        >
                          <span className="truncate text-[12px]">{s.title}</span>
                          <span className="font-mono text-[10px] text-ink-faint shrink-0 tabular-nums">
                            {s.wordCount > 0 ? `${s.wordCount}w` : s.status}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <>
                <div className="p-2 border-b border-hairline flex items-center gap-1.5 bg-desk">
                  <Search className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                  <input
                    type="text"
                    autoFocus
                    value={sessionSearch}
                    onChange={(e) => setSessionSearch(e.target.value)}
                    placeholder="Search sessions…"
                    className="flex-1 min-w-0 bg-transparent text-[12px] text-ink placeholder:text-ink-muted focus:outline-none"
                  />
                  {sessionSearch && (
                    <button
                      type="button"
                      onClick={() => setSessionSearch('')}
                      className="text-ink-muted hover:text-ink"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>

                <div className="max-h-72 overflow-y-auto p-1.5 space-y-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setSessionMenuOpen(false);
                      onStartNewChat();
                    }}
                    className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-[12px] transition-colors ${
                      isDraftNewChat
                        ? 'bg-elevated text-ink font-medium'
                        : 'text-ink-secondary hover:bg-desk hover:text-ink'
                    }`}
                  >
                    <Plus className="w-3.5 h-3.5 text-accent shrink-0" />
                    <span>New Research Chat</span>
                  </button>

                  {filteredSummaries.length === 0 ? (
                    <div className="px-3 py-4 text-center text-[11.5px] text-ink-muted">
                      No matching sessions
                    </div>
                  ) : (
                    filteredSummaries.map((s) => {
                      const active = !isDraftNewChat && session?.id === s.id;
                      const isRenaming = renamingSessionId === s.id;
                      const isConfirmingDel = confirmDeleteId === s.id;

                      return (
                        <div
                          key={s.id}
                          className={`group rounded-lg px-2.5 py-1.5 transition-colors ${
                            active ? 'bg-elevated border border-hairline-strong' : 'hover:bg-desk border border-transparent'
                          }`}
                        >
                          {isRenaming ? (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                const clean = renameDraft.trim();
                                if (!clean || !onRenameSession) {
                                  setRenamingSessionId(null);
                                  return;
                                }
                                setSessionActionBusy(true);
                                void onRenameSession(s.id, clean)
                                  .catch(() => {})
                                  .finally(() => {
                                    setSessionActionBusy(false);
                                    setRenamingSessionId(null);
                                  });
                              }}
                              className="flex items-center gap-1"
                            >
                              <input
                                type="text"
                                autoFocus
                                value={renameDraft}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                className="flex-1 min-w-0 px-1.5 py-0.5 text-[12px] rounded bg-paper border border-accent text-ink focus:outline-none"
                              />
                              <button
                                type="submit"
                                disabled={sessionActionBusy}
                                className="p-1 rounded bg-ink text-paper"
                                aria-label="Save title"
                              >
                                <Check className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setRenamingSessionId(null)}
                                className="p-1 text-ink-muted hover:text-ink"
                                aria-label="Cancel rename"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </form>
                          ) : isConfirmingDel ? (
                            <div className="flex items-center justify-between gap-2 text-[11.5px]">
                              <span className="text-signal-error truncate">Delete session?</span>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  disabled={sessionActionBusy}
                                  onClick={() => {
                                    if (!onDeleteSession) return;
                                    setSessionActionBusy(true);
                                    void onDeleteSession(s.id)
                                      .catch(() => {})
                                      .finally(() => {
                                        setSessionActionBusy(false);
                                        setConfirmDeleteId(null);
                                      });
                                  }}
                                  className="px-2 py-0.5 rounded bg-signal-error text-white text-[11px] font-medium"
                                >
                                  Delete
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="px-1.5 py-0.5 text-ink-muted hover:text-ink text-[11px]"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setSessionMenuOpen(false);
                                  onSelectSession(s.id);
                                }}
                                className="flex-1 min-w-0 text-left"
                              >
                                <div className="text-[12px] font-medium text-ink truncate">
                                  {s.title}
                                </div>
                                <div className="text-[10.5px] font-mono text-ink-muted">
                                  {s.wordCount} words · {s.memberCount} pieces
                                  {s.totalCostUsd != null && s.totalCostUsd > 0
                                    ? ` · $${s.totalCostUsd.toFixed(2)}`
                                    : ''}
                                </div>
                              </button>
                              <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
                                {onRenameSession && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setRenamingSessionId(s.id);
                                      setRenameDraft(s.title);
                                      setConfirmDeleteId(null);
                                    }}
                                    aria-label={`Rename ${s.title}`}
                                    className="p-1 rounded text-ink-muted hover:text-ink hover:bg-paper"
                                  >
                                    <Edit3 className="w-3 h-3" />
                                  </button>
                                )}
                                {onDeleteSession && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setConfirmDeleteId(s.id);
                                      setRenamingSessionId(null);
                                    }}
                                    aria-label={`Delete ${s.title}`}
                                    className="p-1 rounded text-ink-muted hover:text-signal-error hover:bg-paper"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {swarmProgress?.compactLabel &&
          (isSessionActive ||
            swarmProgress.partProgress !== null ||
            swarmProgress.waveProgress !== null) && (
            <span
              data-testid="chat-header-progress-pill"
              title={
                swarmProgress.activeAgents > 0
                  ? `${swarmProgress.compactLabel} (${swarmProgress.activeAgents} active, ${swarmProgress.completedAgents}/${swarmProgress.totalAgents} done)`
                  : swarmProgress.compactLabel
              }
              className="hidden sm:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border border-hairline bg-desk font-mono tabular-nums text-[10.5px] text-ink-secondary max-w-[230px] truncate"
            >
              {isSessionActive && (
                <motion.span
                  animate={{ opacity: [1, 0.35, 1] }}
                  transition={{ duration: 1.8, repeat: Infinity, ease: 'easeInOut' }}
                  className="w-1.5 h-1.5 rounded-full bg-signal-active shrink-0"
                  aria-hidden="true"
                />
              )}
              <span className="truncate">{swarmProgress.compactLabel}</span>
            </span>
          )}

        {session && !isDraftNewChat && onOpenPinnedMemory && (
          <motion.button
            type="button"
            whileTap={COUNCIL_MOTION.tactileTap}
            onClick={onOpenPinnedMemory}
            title="Open Pinned Memory drawer (preserved across compactions)"
            aria-label={`Pinned memory (${pinnedMemoryCount} items)`}
            data-testid="chat-pinned-memory-btn"
            className="inline-flex items-center gap-1 px-2 h-7 rounded-lg text-ink-secondary hover:text-ink hover:bg-recessed transition-colors"
          >
            <Pin className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
            {pinnedMemoryCount > 0 && (
              <span className="font-mono tabular-nums text-[10.5px] font-medium px-1.5 py-0.5 rounded-full bg-accent-tint text-accent leading-none">
                {pinnedMemoryCount}
              </span>
            )}
          </motion.button>
        )}

        <motion.button
          type="button"
          whileTap={COUNCIL_MOTION.tactileTap}
          onClick={onStartNewChat}
          title="New research chat"
          aria-label="New research chat"
          className="p-1.5 text-ink-secondary hover:text-ink hover:bg-recessed rounded-lg transition-colors"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
        </motion.button>

        <div ref={moreMenuRef} className="relative">
          <button
            type="button"
            onClick={() => setMoreMenuOpen((v) => !v)}
            aria-expanded={moreMenuOpen}
            aria-haspopup="menu"
            aria-label="Chat options"
            title="More options"
            data-testid="chat-more-menu-btn"
            className={`p-1.5 rounded-lg transition-colors ${
              moreMenuOpen
                ? 'bg-recessed text-ink'
                : 'text-ink-secondary hover:text-ink hover:bg-recessed'
            }`}
          >
            <MoreVertical className="w-4 h-4" aria-hidden="true" />
          </button>

          <AnimatePresence>
            {moreMenuOpen && (
              <motion.div
                role="menu"
                data-testid="chat-more-menu"
                initial={COUNCIL_MOTION.popoverSpring.initial}
                animate={COUNCIL_MOTION.popoverSpring.animate}
                exit={COUNCIL_MOTION.popoverSpring.exit}
                transition={COUNCIL_MOTION.popoverSpring.transition}
                className="absolute right-0 top-9 z-40 w-60 popover-surface rounded-xl p-1.5 space-y-0.5"
              >
                <button
                  type="button"
                  role="menuitem"
                  data-testid="chat-more-scope-docs"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onOpenScopePicker();
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <BookOpen className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                    <span className="truncate">Scope Library Docs</span>
                  </span>
                  {scopedDocCount > 0 && (
                    <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-accent-tint text-accent shrink-0">
                      {scopedDocCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  role="menuitem"
                  data-testid="chat-more-import"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    if (onOpenImportModal) onOpenImportModal();
                    else onOpenVault?.();
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                >
                  <Upload className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                  <span>Import DOI / Zotero / BibTeX</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  data-testid="chat-more-search-mesh"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onToggleSearchSettings();
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                >
                  <span className="inline-flex items-center gap-2">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                    <span>Search Mesh &amp; Models</span>
                  </span>
                  {showSearchSettings && (
                    <span className="font-mono text-[10px] text-accent">open</span>
                  )}
                </button>

                {onOpenShortcuts && (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="chat-more-shortcuts"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      onOpenShortcuts();
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Keyboard className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                      <span>Keyboard Shortcuts</span>
                    </span>
                    <kbd className="kbd-keycap">?</kbd>
                  </button>
                )}

                {hasDraft && (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="chat-more-clear-draft"
                    onClick={() => {
                      onClearDraft();
                      setMoreMenuOpen(false);
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                  >
                    <Eraser className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                    <span>Clear Draft</span>
                  </button>
                )}

                {onChangeWorkGroupFilterMode && (
                  <>
                    <div className="my-1 border-t border-hairline" />
                    <div
                      role="group"
                      aria-label="Activity log filter"
                      data-testid="chat-menu-activity-filter"
                      className="px-2 py-1.5 space-y-1"
                    >
                      <div className="text-[10px] font-mono uppercase tracking-[0.06em] text-ink-faint px-0.5">
                        Activity log
                      </div>
                      <div className="grid grid-cols-2 gap-1">
                        {WORK_GROUP_FILTER_MODES.map((opt) => {
                          const active = workGroupFilterMode === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              aria-pressed={active}
                              title={opt.description}
                              data-testid={`chat-menu-work-filter-${opt.id}`}
                              onClick={() => onChangeWorkGroupFilterMode(opt.id)}
                              className={`px-2 py-1 rounded-md text-[11px] font-medium text-left transition-colors ${
                                active
                                  ? 'bg-accent-tint text-accent'
                                  : 'bg-desk/70 text-ink-secondary hover:bg-recessed hover:text-ink'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}

                {session && !isDraftNewChat && (
                  <>
                    <div className="my-1 border-t border-hairline" />

                    {onRunCitationAudit && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          void onRunCitationAudit();
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                      >
                        <ShieldCheck className="w-3.5 h-3.5 text-signal-done shrink-0" aria-hidden="true" />
                        <span>Run Citation Audit</span>
                      </button>
                    )}

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        if (onExportReport) onExportReport();
                        else onOpenReport();
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                    >
                      <Download className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                      <span>Export Report</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      data-testid="chat-more-copy-md"
                      onClick={() => void onCopyChatAsMarkdown()}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                    >
                      {copiedChatMd ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-signal-done shrink-0" aria-hidden="true" />
                          <span className="text-signal-done font-medium">Copied Markdown</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                          <span>Copy Chat as Markdown</span>
                        </>
                      )}
                    </button>

                    {onRenameSession && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          setInlineRenameDraft(session.title);
                          setInlineRenaming(true);
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[12px] text-ink hover:bg-recessed transition-colors text-left"
                      >
                        <Edit3 className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                        <span>Rename Session</span>
                      </button>
                    )}

                    {(onDeleteCurrentSession || onDeleteSession) && (
                      <>
                        <div className="my-1 border-t border-hairline" />
                        {confirmDeleteCurrent ? (
                          <div className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11.5px]">
                            <span className="text-signal-error font-medium">Delete?</span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={sessionActionBusy}
                                onClick={() => {
                                  setSessionActionBusy(true);
                                  const prom = onDeleteCurrentSession
                                    ? Promise.resolve(onDeleteCurrentSession())
                                    : onDeleteSession
                                      ? onDeleteSession(session.id)
                                      : Promise.resolve();
                                  void prom
                                    .catch((err) => {
                                      console.error('Failed to delete session:', err);
                                    })
                                    .finally(() => {
                                      setSessionActionBusy(false);
                                      setConfirmDeleteCurrent(false);
                                      setMoreMenuOpen(false);
                                    });
                                }}
                                className="px-2 py-0.5 rounded bg-signal-error text-white text-[11px] font-medium"
                              >
                                Yes
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteCurrent(false)}
                                className="px-1.5 py-0.5 text-ink-muted hover:text-ink text-[11px]"
                              >
                                No
                              </button>
                            </div>
                          </div>
                        ) : (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => setConfirmDeleteCurrent(true)}
                            className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[12px] text-signal-error hover:bg-error-tint transition-colors text-left"
                          >
                            <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>Delete Session</span>
                          </button>
                        )}
                      </>
                    )}
                  </>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
});
