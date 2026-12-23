import { memo, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  Download,
  Edit3,
  MoreHorizontal,
  Pin,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { KeyboardGridIcon, SealCheckIcon } from '../icons';
import type { CouncilSession, CouncilSummary } from '../../council/types';
import { cn, formatUsd } from '../../lib/utils';
import {
  Button,
  Input,
  Kbd,
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from '../ui';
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
  onOpenScopePicker?: () => void;
  onOpenImportModal?: () => void;
  onOpenVault?: () => void;
  onToggleSearchSettings?: () => void;
  onOpenShortcuts?: () => void;
  onClearDraft?: () => void;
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
  copiedChatMd,
  onSelectSession,
  onRenameSession,
  onDeleteSession,
  onDeleteCurrentSession,
  onStartNewChat,
  onOpenShortcuts,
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
  const [inlineRenaming, setInlineRenaming] = useState(false);
  const [inlineRenameDraft, setInlineRenameDraft] = useState('');
  const [sessionActionBusy, setSessionActionBusy] = useState(false);

  const filteredSummaries = useMemo(() => {
    const q = sessionSearch.trim().toLowerCase();
    if (!q) return summaries;
    return summaries.filter(
      (s) => s.title.toLowerCase().includes(q) || s.id.toLowerCase().includes(q),
    );
  }, [summaries, sessionSearch]);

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

  const commitInlineRename = async () => {
    const clean = inlineRenameDraft.trim();
    if (!clean || !session || !onRenameSession || clean === session.title) {
      setInlineRenaming(false);
      return;
    }
    setSessionActionBusy(true);
    try {
      await onRenameSession(session.id, clean);
    } catch {
      // Parent handler reports rename errors.
    } finally {
      setSessionActionBusy(false);
      setInlineRenaming(false);
    }
  };

  const titleLabel = isDraftNewChat
    ? 'New Research'
    : session?.title || 'Untitled Research';

  return (
    <header className="h-[52px] shrink-0 border-b border-hairline px-3 flex items-center justify-between gap-2 bg-surface">
      <div className="min-w-0 flex-1 max-w-[360px]">
        {inlineRenaming && session ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void commitInlineRename();
            }}
            className="flex items-center gap-1"
          >
            <Input
              type="text"
              size="sm"
              autoFocus
              value={inlineRenameDraft}
              onChange={(e) => setInlineRenameDraft(e.target.value)}
              onBlur={() => void commitInlineRename()}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setInlineRenaming(false);
                }
              }}
              aria-label="Rename research session"
              className="flex-1 min-w-0 h-7 text-[13px] font-medium"
            />
          </form>
        ) : hideSessionDrawer ? (
          <button
            type="button"
            id="session-select"
            onDoubleClick={() => {
              if (session && !isDraftNewChat && onRenameSession) {
                setInlineRenameDraft(session.title);
                setInlineRenaming(true);
              }
            }}
            title={
              session && !isDraftNewChat && onRenameSession
                ? `${titleLabel} — double-click to rename`
                : titleLabel
            }
            className="inline-flex items-center gap-1.5 max-w-full h-8 px-2 rounded-md hover:bg-recessed/70 text-[13px] font-medium text-ink transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          >
            <span className="truncate">{titleLabel}</span>
          </button>
        ) : (
          <Popover open={sessionMenuOpen} onOpenChange={setSessionMenuOpen}>
            <PopoverTrigger
              render={
                <button
                  type="button"
                  id="session-select"
                  aria-label="Switch research session"
                  className="group inline-flex items-center gap-1.5 max-w-full h-8 px-2 rounded-md hover:bg-recessed/70 text-[13px] font-medium text-ink transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                />
              }
            >
              <span className="truncate">{titleLabel}</span>
              <ChevronDown
                className="size-3.5 text-ink-faint group-hover:text-ink-muted shrink-0 transition-colors"
                aria-hidden="true"
              />
            </PopoverTrigger>
            <PopoverPopup side="bottom" align="start" sideOffset={6} className="w-80 max-w-[90vw] p-0 overflow-hidden">
              <div className="p-2 border-b border-hairline flex items-center gap-1.5 bg-desk">
                <Search className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                <input
                  type="text"
                  autoFocus
                  value={sessionSearch}
                  onChange={(e) => setSessionSearch(e.target.value)}
                  placeholder="Search sessions…"
                  aria-label="Search sessions"
                  className="flex-1 min-w-0 bg-transparent text-[12px] text-ink placeholder:text-ink-muted focus:outline-none"
                />
                {sessionSearch && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-tiny"
                    onClick={() => setSessionSearch('')}
                    aria-label="Clear search"
                  >
                    <X className="size-3" />
                  </Button>
                )}
              </div>

              <div className="max-h-72 overflow-y-auto p-1.5 space-y-0.5">
                <Button
                  type="button"
                  variant={isDraftNewChat ? 'secondary' : 'ghost'}
                  size="sm"
                  onClick={() => {
                    setSessionMenuOpen(false);
                    onStartNewChat();
                  }}
                  className="w-full justify-start"
                >
                  <Plus className="size-3.5 text-accent shrink-0" aria-hidden="true" />
                  <span>New Research</span>
                </Button>

                {filteredSummaries.length === 0 ? (
                  <div className="px-3 py-4 text-center text-[11.5px] text-ink-muted">
                    No matching sessions
                  </div>
                ) : (
                  filteredSummaries.map((s) => {
                    const active = !isDraftNewChat && session?.id === s.id;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          setSessionMenuOpen(false);
                          onSelectSession(s.id);
                        }}
                        className={cn(
                          'w-full rounded-md px-2.5 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
                          active
                            ? 'bg-elevated text-ink font-medium'
                            : 'text-ink-secondary hover:bg-desk hover:text-ink',
                        )}
                      >
                        <div className="text-[12px] font-medium text-ink truncate">{s.title}</div>
                        <div className="text-[10.5px] font-mono tabular-nums text-ink-muted">
                          {s.wordCount} words · {s.memberCount}{' '}
                          {s.memberCount === 1 ? 'subagent' : 'subagents'}
                          {s.totalCostUsd != null && s.totalCostUsd > 0
                            ? ` · ${formatUsd(s.totalCostUsd)}`
                            : ''}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </PopoverPopup>
          </Popover>
        )}
      </div>

      <div className="flex items-center gap-1 shrink-0">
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
              className="hidden sm:inline-flex items-center gap-1.5 px-2 h-6 rounded-md border border-hairline bg-desk font-mono tabular-nums text-[10.5px] text-ink-secondary max-w-[210px] truncate"
            >
              {isSessionActive && (
                <span
                  className="size-1.5 rounded-full bg-signal-active shrink-0"
                  aria-hidden="true"
                />
              )}
              <span className="truncate">{swarmProgress.compactLabel}</span>
            </span>
          )}

        {session && !isDraftNewChat && onOpenPinnedMemory && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onOpenPinnedMemory}
            title="Pinned notes (preserved across compactions)"
            aria-label={`Pinned notes (${pinnedMemoryCount})`}
            data-testid="chat-pinned-memory-btn"
            className="gap-1 px-2"
          >
            <Pin className="size-3.5 text-accent" aria-hidden="true" />
            {pinnedMemoryCount > 0 && (
              <span className="font-mono tabular-nums text-[11px] text-ink-secondary">
                {pinnedMemoryCount}
              </span>
            )}
          </Button>
        )}

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onStartNewChat}
          title="New research chat"
          aria-label="New research chat"
        >
          <Plus className="size-4" aria-hidden="true" />
        </Button>

        <Menu>
          <MenuTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Chat options"
                title="More options"
                data-testid="chat-more-menu-btn"
              />
            }
          >
            <MoreHorizontal className="size-4" aria-hidden="true" />
          </MenuTrigger>

          <MenuPopup align="end" sideOffset={6} data-testid="chat-more-menu" className="w-56">
            {onChangeWorkGroupFilterMode && (
              <>
                <MenuGroup>
                  <MenuGroupLabel>Activity log</MenuGroupLabel>
                  <MenuRadioGroup
                    value={workGroupFilterMode ?? 'show-all'}
                    onValueChange={(val) => onChangeWorkGroupFilterMode(val as WorkGroupFilterMode)}
                  >
                    {WORK_GROUP_FILTER_MODES.map((opt) => (
                      <MenuRadioItem
                        key={opt.id}
                        value={opt.id}
                        data-testid={`chat-menu-work-filter-${opt.id}`}
                      >
                        {opt.label}
                      </MenuRadioItem>
                    ))}
                  </MenuRadioGroup>
                </MenuGroup>
                <MenuSeparator />
              </>
            )}

            {session && !isDraftNewChat && (
              <>
                {onRunCitationAudit && (
                  <MenuItem onClick={() => void onRunCitationAudit()}>
                    <SealCheckIcon className="size-3.5 text-signal-done shrink-0" aria-hidden="true" />
                    <span>Run Citation Audit</span>
                  </MenuItem>
                )}

                <MenuItem
                  onClick={() => {
                    if (onExportReport) onExportReport();
                    else onOpenReport();
                  }}
                >
                  <Download className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                  <span>Export Report</span>
                </MenuItem>

                <MenuItem
                  data-testid="chat-more-copy-md"
                  onClick={() => void onCopyChatAsMarkdown()}
                >
                  {copiedChatMd ? (
                    <>
                      <Check className="size-3.5 text-signal-done shrink-0" aria-hidden="true" />
                      <span className="text-signal-done font-medium">Copied Markdown</span>
                    </>
                  ) : (
                    <>
                      <Copy className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                      <span>Copy Chat as Markdown</span>
                    </>
                  )}
                </MenuItem>

                {onRenameSession && (
                  <MenuItem
                    onClick={() => {
                      setInlineRenameDraft(session.title);
                      setInlineRenaming(true);
                    }}
                  >
                    <Edit3 className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                    <span>Rename Session</span>
                  </MenuItem>
                )}
              </>
            )}

            {onOpenShortcuts && (
              <>
                {session && !isDraftNewChat && <MenuSeparator />}
                <MenuItem
                  data-testid="chat-more-shortcuts"
                  onClick={onOpenShortcuts}
                  className="justify-between"
                >
                  <span className="inline-flex items-center gap-2">
                    <KeyboardGridIcon className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                    <span>Keyboard Shortcuts</span>
                  </span>
                  <Kbd>?</Kbd>
                </MenuItem>
              </>
            )}

            {session && !isDraftNewChat && (onDeleteCurrentSession || onDeleteSession) && (
              <>
                <MenuSeparator />
                <MenuItem
                  variant="destructive"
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
                      });
                  }}
                >
                  <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>Delete Session</span>
                </MenuItem>
              </>
            )}
          </MenuPopup>
        </Menu>
      </div>
    </header>
  );
});
