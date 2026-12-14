import { memo, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  Copy,
  FileText,
  GitBranch,
  GitCompare,
  Pencil,
  Plus,
  Quote,
  RotateCw,
  Square,
  X,
} from 'lucide-react';
import type { ChatMessage, CouncilSession } from '../../council/types';
import { RESEARCH_MODE_PROFILES } from '../../council/researchMode';
import { formatEffortLabel } from '../../council/reasoningSupport';
import { sanitizeChatOutput } from '../../council/outputSanitizer';
import type { ManuscriptActionMode } from '../../council/manuscriptPatch';
import { COUNCIL_MOTION } from '../../design/motion';
import { renderInlineChatProse, STARTER_PROMPTS } from './chatHelpers';
import { LiveCouncilActivityDrawer } from './LiveCouncilActivityDrawer';
import { TopicPlanCard } from './TopicPlanCard';

export interface ChatMessageListProps {
  session: CouncilSession | null;
  messages: ChatMessage[];
  selectedModel: string;
  isOrchestrating: boolean;
  elapsedSec: number;
  stopping: boolean;
  copiedMsgId: string | null;
  editingMsgId: string | null;
  editDraft: string;
  actionBusyId: string | null;
  onChangeEditDraft: (value: string) => void;
  onSelectStarterPrompt: (prompt: string) => void;
  onCopyMessage: (msg: ChatMessage) => Promise<void>;
  onBeginEdit: (msg: ChatMessage) => void;
  onCancelEdit: () => void;
  onSaveEdit: (messageId: string) => Promise<void>;
  onRetry: (messageId: string) => Promise<void>;
  onStop: () => Promise<void>;
  onQuoteMessage: (msg: ChatMessage) => void;
  onManuscriptAction: (msg: ChatMessage, msgIndex: number, mode: ManuscriptActionMode) => void;
  canInsertIntoManuscript: boolean;
  canProposeManuscriptPatch: boolean;
  onOpenReport: () => void;
  onOpenOverview?: () => void;
  onOpenSubAgentChat?: (agentName: string) => void;
  onOpenBoard: () => void;
}

export const ChatMessageList = memo(function ChatMessageList({
  session,
  messages,
  selectedModel,
  isOrchestrating,
  elapsedSec,
  stopping,
  copiedMsgId,
  editingMsgId,
  editDraft,
  actionBusyId,
  onChangeEditDraft,
  onSelectStarterPrompt,
  onCopyMessage,
  onBeginEdit,
  onCancelEdit,
  onSaveEdit,
  onRetry,
  onStop,
  onQuoteMessage,
  onManuscriptAction,
  canInsertIntoManuscript,
  canProposeManuscriptPatch,
  onOpenReport,
  onOpenOverview,
  onOpenSubAgentChat,
  onOpenBoard,
}: ChatMessageListProps) {
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const feedEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
  }, [messages.length, session?.orchestrationStage]);

  const handleScrollFeed = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollToBottom(distFromBottom > 120);
  };

  const scrollToBottom = () => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  };

  return (
    <>
      <div
        ref={scrollContainerRef}
        onScroll={handleScrollFeed}
        className="flex-1 min-h-0 overflow-y-auto px-5 py-6"
      >
        {messages.length === 0 ? (
          <div className="h-full flex flex-col justify-center max-w-xl mx-auto py-4 space-y-8">
            <div className="space-y-2.5">
              <h1 className="font-editorial text-[28px] sm:text-[32px] font-medium tracking-[-0.025em] text-ink leading-[1.15]">
                What should the Council investigate?
              </h1>
              <p className="text-[13.5px] text-ink-secondary leading-[1.65]">
                Select your model and reasoning depth below, then describe one topic or
                several connected threads. Scouts research every angle without losing your core
                thesis and compile a directly editable report on the right.
              </p>
            </div>

            <div className="space-y-1">
              <div className="text-[11.5px] font-medium text-ink-muted pb-1.5">
                Suggested multi-topic briefs
              </div>
              <div className="divide-y divide-hairline border-y border-hairline">
                {STARTER_PROMPTS.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => onSelectStarterPrompt(item.prompt)}
                    className="w-full text-left py-3.5 px-2 -mx-2 rounded-xl hover:bg-desk transition-colors group flex items-start gap-3.5"
                  >
                    <span className="font-mono text-[11px] tabular-nums text-ink-faint pt-0.5 shrink-0">
                      {item.index}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] font-semibold text-ink">{item.label}</span>
                        <ArrowUpRight
                          className="w-3.5 h-3.5 text-ink-faint group-hover:text-ink group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all shrink-0"
                          aria-hidden="true"
                        />
                      </div>
                      <p className="text-[12px] text-ink-secondary line-clamp-2 leading-relaxed">
                        {item.prompt}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-7 max-w-3xl mx-auto">
            {messages.map((msg, msgIdx) => {
              const isEditingThis = editingMsgId === msg.id;
              const isCopiedThis = copiedMsgId === msg.id;
              const isBusyThis = actionBusyId === msg.id;
              const isMsgRunning =
                msg.stage === 'planning' ||
                msg.stage === 'researching' ||
                msg.stage === 'synthesizing' ||
                msg.stage === 'auditing';
              const isErrorMsg = msg.stage === 'error';
              const isFailedUpdate =
                isErrorMsg ||
                (msg.routingMeta?.intent === 'report_edit' && !msg.routingMeta.updatedReport);
              const assistantText =
                msg.role === 'assistant' ? sanitizeChatOutput(msg.text) : msg.text;

              return (
                <motion.div
                  key={msg.id}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={COUNCIL_MOTION.springSnappy}
                >
                  {msg.role === 'user' ? (
                    <div className="ml-auto max-w-[88%] rounded-2xl bg-desk border border-hairline px-4 py-3.5 space-y-2 shadow-[0_1px_2px_var(--c-shadow-sm)]">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
                        <span className="font-semibold text-ink">You</span>
                        <span className="font-mono tabular-nums truncate">
                          {msg.researchMode
                            ? `${RESEARCH_MODE_PROFILES[msg.researchMode].label} · `
                            : ''}
                          {msg.model ?? selectedModel}
                          {msg.thinkingLevel ? ` · ${formatEffortLabel(msg.thinkingLevel)}` : ''}
                        </span>
                      </div>

                      {isEditingThis ? (
                        <div className="space-y-2.5 pt-0.5">
                          <label htmlFor={`edit-msg-${msg.id}`} className="sr-only">
                            Edit message
                          </label>
                          <textarea
                            id={`edit-msg-${msg.id}`}
                            rows={3}
                            value={editDraft}
                            onChange={(e) => onChangeEditDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                e.preventDefault();
                                void onSaveEdit(msg.id);
                              } else if (e.key === 'Escape') {
                                onCancelEdit();
                              }
                            }}
                            autoFocus
                            className="w-full resize-y rounded-xl border border-hairline-strong bg-paper px-3 py-2 text-[13px] text-ink leading-relaxed focus:outline-none focus:border-ink"
                          />
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] text-ink-muted">
                              {isOrchestrating
                                ? 'Saving will stop the current run and restart with this prompt.'
                                : 'Resending updates the Council from this turn.'}
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={onCancelEdit}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-medium text-ink-secondary hover:text-ink hover:bg-recessed rounded-lg transition-colors"
                              >
                                <X className="w-3 h-3" aria-hidden="true" />
                                Cancel
                              </button>
                              <motion.button
                                type="button"
                                whileTap={COUNCIL_MOTION.tactileTap}
                                disabled={isBusyThis}
                                onClick={() => void onSaveEdit(msg.id)}
                                className="btn-ink inline-flex items-center gap-1 px-3 py-1.5 text-[11.5px] font-medium rounded-lg disabled:opacity-50"
                              >
                                <ArrowUp className="w-3 h-3" aria-hidden="true" />
                                Save &amp; Resend
                              </motion.button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <>
                          <p className="text-[13.5px] text-ink leading-[1.65] whitespace-pre-wrap">
                            {msg.text}
                          </p>
                          <div className="pt-1 flex items-center gap-3 text-[11.5px] text-ink-muted">
                            <button
                              type="button"
                              onClick={() => void onCopyMessage(msg)}
                              aria-label="Copy message"
                              className="inline-flex items-center gap-1 hover:text-ink transition-colors"
                            >
                              {isCopiedThis ? (
                                <>
                                  <Check className="w-3 h-3 text-signal-done" aria-hidden="true" />
                                  <span className="text-signal-done font-medium">Copied</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" aria-hidden="true" />
                                  <span>Copy</span>
                                </>
                              )}
                            </button>

                            <button
                              type="button"
                              onClick={() => onBeginEdit(msg)}
                              aria-label="Edit and resend message"
                              className="inline-flex items-center gap-1 hover:text-ink transition-colors"
                            >
                              <Pencil className="w-3 h-3" aria-hidden="true" />
                              <span>Edit</span>
                            </button>

                            <button
                              type="button"
                              disabled={isBusyThis}
                              onClick={() => void onRetry(msg.id)}
                              aria-label="Retry message"
                              className="inline-flex items-center gap-1 hover:text-ink transition-colors disabled:opacity-50"
                            >
                              <RotateCw
                                className={`w-3 h-3 ${isBusyThis ? 'animate-spin' : ''}`}
                                aria-hidden="true"
                              />
                              <span>Retry</span>
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  ) : (
                    <div className="px-0.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
                        <span className="font-semibold text-ink">Council Chair</span>
                        <span className="font-mono tabular-nums truncate">
                          {msg.researchMode
                            ? `${RESEARCH_MODE_PROFILES[msg.researchMode].label} · `
                            : ''}
                          {msg.model ?? selectedModel}
                          {msg.thinkingLevel ? ` · ${formatEffortLabel(msg.thinkingLevel)}` : ''}
                        </span>
                      </div>

                      <div
                        className={`text-[13.5px] leading-[1.7] space-y-2.5 ${
                          msg.stage === 'error'
                            ? 'text-signal-error'
                            : msg.stage === 'stopped'
                              ? 'text-ink-muted'
                              : 'text-ink-secondary'
                        }`}
                      >
                        {assistantText
                          .split('\n\n')
                          .filter((para) => para.trim().length > 0)
                          .map((para, idx) => (
                            <p key={idx} className="whitespace-pre-wrap">
                              {renderInlineChatProse(para)}
                            </p>
                          ))}
                      </div>

                      {isMsgRunning && (
                        <div className="pt-1.5 space-y-2">
                          <div className="h-1 w-full bg-recessed rounded-full overflow-hidden">
                            <motion.div
                              className="h-full bg-accent rounded-full"
                              initial={{ width: '15%' }}
                              animate={{
                                width:
                                  msg.stage === 'planning'
                                    ? '22%'
                                    : msg.stage === 'researching'
                                      ? '56%'
                                      : msg.stage === 'synthesizing'
                                        ? '82%'
                                        : '95%',
                              }}
                              transition={COUNCIL_MOTION.springDrawer}
                            />
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted font-mono tabular-nums">
                            <span>
                              {msg.stage === 'planning'
                                ? '01 / Planning tracks'
                                : msg.stage === 'researching'
                                  ? '02 / Scouts & deep-read'
                                  : msg.stage === 'synthesizing'
                                    ? '03 / Writing report & visuals'
                                    : '04 / Adversarial citation audit'}
                            </span>
                            <div className="flex items-center gap-2.5">
                              <span>{session?.evidence.length ?? 0} src</span>
                              {elapsedSec > 0 && <span>{elapsedSec}s</span>}
                              {onOpenOverview && (
                                <button
                                  type="button"
                                  onClick={onOpenOverview}
                                  className="inline-flex items-center gap-1 text-accent hover:underline font-sans font-medium"
                                >
                                  <GitBranch className="w-3 h-3" aria-hidden="true" />
                                  Inspect Sub-Agents
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      )}

                      <TopicPlanCard msg={msg} />

                      {msg.id === messages[messages.length - 1]?.id && session && (
                        <LiveCouncilActivityDrawer
                          activities={session.liveActivities ?? []}
                          members={session.members}
                          isRunning={isMsgRunning}
                          elapsedSec={elapsedSec}
                          sourceCount={session.evidence.length}
                          onOpenOverview={onOpenOverview}
                          onOpenSubAgentChat={onOpenSubAgentChat}
                        />
                      )}

                      {msg.researchStats && (
                        <div className="pt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] text-ink-muted tabular-nums">
                          <span>{msg.researchStats.sourcesIndexed} sources</span>
                          {msg.researchStats.academicPapersIndexed &&
                          msg.researchStats.academicPapersIndexed > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-ink">
                                {msg.researchStats.academicPapersIndexed} papers
                                {msg.researchStats.citationGraphExpanded &&
                                msg.researchStats.citationGraphExpanded > 0
                                  ? ` (+${msg.researchStats.citationGraphExpanded} 1-hop)`
                                  : ''}
                              </span>
                            </>
                          ) : null}
                          <span aria-hidden="true">·</span>
                          <span>{msg.researchStats.pagesDeepRead} pages read</span>
                          {msg.researchStats.scoutRoundsCompleted &&
                          msg.researchStats.scoutRoundsCompleted > 1 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{msg.researchStats.scoutRoundsCompleted} rounds</span>
                            </>
                          ) : null}
                          {msg.researchStats.chaptersDrafted &&
                          msg.researchStats.chaptersDrafted > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{msg.researchStats.chaptersDrafted} chapters</span>
                            </>
                          ) : msg.researchStats.scoutBriefsCount &&
                            msg.researchStats.scoutBriefsCount > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{msg.researchStats.scoutBriefsCount} scout briefs</span>
                            </>
                          ) : null}
                          {msg.researchStats.gapFillRuns > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{msg.researchStats.gapFillRuns} gap checks</span>
                            </>
                          )}
                          {msg.researchStats.stormBlindSpotsCount &&
                          msg.researchStats.stormBlindSpotsCount > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{msg.researchStats.stormBlindSpotsCount} peer-review flags</span>
                            </>
                          ) : null}
                          {msg.researchStats.matrixRowsCount &&
                          msg.researchStats.matrixRowsCount > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{msg.researchStats.matrixRowsCount} matrix rows</span>
                            </>
                          ) : null}
                          {msg.researchStats.remediationApplied && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-signal-done">remediated</span>
                            </>
                          )}
                          {msg.researchStats.elapsedMs && msg.researchStats.elapsedMs > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{Math.round(msg.researchStats.elapsedMs / 1000)}s</span>
                            </>
                          ) : null}
                        </div>
                      )}

                      <div className="pt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[11.5px]">
                        <div className="flex flex-wrap items-center gap-3.5">
                          {msg.routingMeta && (
                            <span
                              data-testid={`chat-intent-badge-${msg.routingMeta.intent}`}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border font-mono text-[10px] ${
                                isFailedUpdate
                                  ? 'bg-signal-error/10 border-signal-error/30 text-signal-error'
                                  : 'bg-desk border-hairline text-ink-secondary'
                              }`}
                            >
                              {isFailedUpdate
                                ? 'Update Failed'
                                : msg.routingMeta.intent === 'chat_qa'
                                  ? 'Chat Reply'
                                  : msg.routingMeta.intent === 'report_edit'
                                    ? 'Report Updated'
                                    : msg.routingMeta.intent === 'targeted_research_append'
                                      ? `Targeted Research${msg.routingMeta.subAgentsUsed > 0 ? ` · ${msg.routingMeta.subAgentsUsed} agents` : ''}`
                                      : `Deep Research${msg.routingMeta.partsCompleted > 1 ? ` · ${msg.routingMeta.partsCompleted} parts` : ''}${msg.routingMeta.subAgentsUsed > 0 ? ` · ${msg.routingMeta.subAgentsUsed} agents` : ''}`}
                            </span>
                          )}
                          {msg.reportUpdated && !isFailedUpdate && (
                            <>
                              <button
                                type="button"
                                onClick={onOpenReport}
                                className="inline-flex items-center gap-1.5 font-medium text-ink hover:text-accent transition-colors"
                              >
                                <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                                Open Report
                              </button>
                              {(onOpenSubAgentChat || onOpenOverview) && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenSubAgentChat
                                      ? onOpenSubAgentChat('coordinator')
                                      : onOpenOverview?.()
                                  }
                                  className="text-ink-muted hover:text-ink transition-colors"
                                >
                                  Sub-Agents
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={onOpenBoard}
                                className="text-ink-muted hover:text-ink transition-colors"
                              >
                                Board
                              </button>
                            </>
                          )}
                        </div>

                        <div className="flex items-center gap-3 text-ink-muted">
                          <button
                            type="button"
                            onClick={() => void onCopyMessage(msg)}
                            aria-label="Copy response"
                            className="inline-flex items-center gap-1 hover:text-ink transition-colors"
                          >
                            {isCopiedThis ? (
                              <>
                                <Check className="w-3 h-3 text-signal-done" aria-hidden="true" />
                                <span className="text-signal-done font-medium">Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" aria-hidden="true" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>

                          {!isMsgRunning && !isErrorMsg && assistantText.trim().length > 0 && canInsertIntoManuscript && (
                            <button
                              type="button"
                              onClick={() => onManuscriptAction(msg, msgIdx, 'insert')}
                              aria-label="Insert into Manuscript"
                              title="Insert this response into the active manuscript"
                              data-testid={`chat-insert-manuscript-${msg.id}`}
                              className="inline-flex items-center gap-1 hover:text-ink transition-colors"
                            >
                              <Plus className="w-3 h-3" aria-hidden="true" />
                              <span>Insert into Manuscript</span>
                            </button>
                          )}

                          {!isMsgRunning && !isErrorMsg && assistantText.trim().length > 0 && canProposeManuscriptPatch && (
                            <button
                              type="button"
                              onClick={() => onManuscriptAction(msg, msgIdx, 'patch')}
                              aria-label="Propose Patch"
                              title="Open tracked diff review for this response in the manuscript"
                              data-testid={`chat-propose-patch-${msg.id}`}
                              className="inline-flex items-center gap-1 hover:text-accent transition-colors"
                            >
                              <GitCompare className="w-3 h-3" aria-hidden="true" />
                              <span>Propose Patch</span>
                            </button>
                          )}

                          {!isMsgRunning && assistantText.trim().length > 0 && (
                            <button
                              type="button"
                              onClick={() => onQuoteMessage(msg)}
                              aria-label="Quote and follow up"
                              title="Quote this response in your follow-up"
                              data-testid={`chat-quote-msg-${msg.id}`}
                              className="inline-flex items-center gap-1 hover:text-ink transition-colors"
                            >
                              <Quote className="w-3 h-3" aria-hidden="true" />
                              <span>Quote</span>
                            </button>
                          )}

                          {isMsgRunning ? (
                            <button
                              type="button"
                              disabled={stopping}
                              onClick={() => void onStop()}
                              aria-label="Stop generation"
                              className="inline-flex items-center gap-1 font-medium text-signal-error hover:opacity-80 transition-opacity disabled:opacity-50"
                            >
                              <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                              <span>{stopping ? 'Stopping…' : 'Stop'}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isBusyThis}
                              onClick={() => void onRetry(msg.id)}
                              aria-label="Retry response"
                              className={`inline-flex items-center gap-1 transition-colors disabled:opacity-50 ${
                                msg.stage === 'error' || msg.stage === 'stopped'
                                  ? 'font-medium text-ink hover:text-accent'
                                  : 'hover:text-ink'
                              }`}
                            >
                              <RotateCw
                                className={`w-3 h-3 ${isBusyThis ? 'animate-spin' : ''}`}
                                aria-hidden="true"
                              />
                              <span>Retry</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </motion.div>
              );
            })}
            <div ref={feedEndRef} />
          </div>
        )}
      </div>

      <AnimatePresence>
        {showScrollToBottom && (
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 8, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.92 }}
            transition={COUNCIL_MOTION.springSnappy}
            onClick={scrollToBottom}
            aria-label="Scroll to latest message"
            data-testid="chat-scroll-to-bottom-btn"
            className="absolute bottom-[132px] left-1/2 -translate-x-1/2 z-20 w-8 h-8 rounded-full popover-surface flex items-center justify-center text-ink-secondary hover:text-ink transition-colors"
          >
            <ArrowDown className="w-4 h-4" aria-hidden="true" />
          </motion.button>
        )}
      </AnimatePresence>
    </>
  );
});
