import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  FileText,
  GitBranch,
  GitCompare,
  Loader2,
  Pencil,
  Pin,
  Plus,
  Quote,
  RotateCw,
  Square,
  X,
} from 'lucide-react';
import { councilClient } from '../../council/client';
import type { ChatArtifactItem, CompactionSummaryItem } from '../../council/longChatTypes';
import type { ChatMessage, CouncilSession } from '../../council/types';
import { RESEARCH_MODE_PROFILES } from '../../council/researchMode';
import { formatEffortLabel } from '../../council/reasoningSupport';
import { sanitizeChatOutput } from '../../council/outputSanitizer';
import type { ManuscriptActionMode } from '../../council/manuscriptPatch';
import { COUNCIL_MOTION } from '../../design/motion';
import { useVirtualRows } from '../matrix/useVirtualRows';
import { renderInlineChatProse, STARTER_PROMPTS } from './chatHelpers';
import { CompactedMarker } from './CompactedMarker';
import { ElapsedTicker } from './ElapsedTicker';
import { LiveCouncilActivityDrawer } from './LiveCouncilActivityDrawer';
import {
  buildChatStreamItems,
  getMessageDisplayText,
  getPartialCharCount,
  isMessagePartial,
  isMessageStreaming,
  type ChatStreamEntry,
} from './longChatHelpers';
import { TopicPlanCard } from './TopicPlanCard';

const NEAR_BOTTOM_THRESHOLD_PX = 120;

const ArtifactPreviewChip = memo(function ArtifactPreviewChip({
  councilId,
  artifactId,
}: {
  councilId: string;
  artifactId: string;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [artifact, setArtifact] = useState<ChatArtifactItem | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleToggle = async () => {
    const next = !open;
    setOpen(next);
    if (next && !artifact && !loading) {
      setLoading(true);
      setError(null);
      try {
        const res = await councilClient.getArtifact(councilId, artifactId, {
          includeContent: true,
          limitChars: 12_000,
        });
        setArtifact(res.artifact);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load artifact.');
      } finally {
        setLoading(false);
      }
    }
  };

  return (
    <div className="rounded-lg border border-hairline bg-desk/70 overflow-hidden">
      <button
        type="button"
        onClick={() => void handleToggle()}
        aria-expanded={open}
        className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left text-[11px] hover:bg-recessed/70 transition-colors"
      >
        <span className="inline-flex items-center gap-1.5 min-w-0 font-mono text-ink-secondary">
          {open ? <ChevronDown className="w-3 h-3 shrink-0" /> : <ChevronRight className="w-3 h-3 shrink-0" />}
          <FileCode2 className="w-3 h-3 text-accent shrink-0" aria-hidden="true" />
          <span className="truncate">{artifact?.title || artifactId}</span>
        </span>
        {artifact && (
          <span className="font-mono tabular-nums text-[10px] text-ink-faint shrink-0">
            ~{artifact.tokenEstimate} tok
          </span>
        )}
      </button>
      {open && (
        <div className="px-3 py-2 border-t border-hairline bg-paper text-[11.5px] font-mono text-ink-secondary max-h-60 overflow-auto whitespace-pre-wrap break-words">
          {loading ? 'Loading artifact…' : error ? <span className="text-signal-error">{error}</span> : artifact?.content || artifact?.preview || '(empty artifact)'}
        </div>
      )}
    </div>
  );
});

const MemoAssistantProse = memo(function MemoAssistantProse({
  rawText,
  stage,
}: {
  rawText: string;
  stage?: ChatMessage['stage'];
}) {
  const paragraphs = useMemo(() => {
    const cleaned = sanitizeChatOutput(rawText);
    return cleaned
      .split('\n\n')
      .filter((para) => para.trim().length > 0)
      .map((para) => renderInlineChatProse(para));
  }, [rawText]);

  return (
    <div
      className={`text-[13.5px] leading-[1.7] space-y-2.5 ${
        stage === 'error'
          ? 'text-signal-error'
          : stage === 'stopped'
            ? 'text-ink-muted'
            : 'text-ink-secondary'
      }`}
    >
      {paragraphs.map((nodes, idx) => (
        <p key={idx} className="whitespace-pre-wrap break-words">
          {nodes}
        </p>
      ))}
    </div>
  );
});

interface VirtualMeasuredRowProps {
  index: number;
  measureRowHeight: (index: number, height: number) => void;
  children: React.ReactNode;
}

const VirtualMeasuredRow = memo(function VirtualMeasuredRow({
  index,
  measureRowHeight,
  children,
}: VirtualMeasuredRowProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const report = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) measureRowHeight(index, h);
    };
    report();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [index, measureRowHeight]);

  return (
    <div ref={ref} className="pb-6">
      {children}
    </div>
  );
});

interface ChatMessageRowProps {
  councilId: string;
  msg: ChatMessage;
  msgIdx: number;
  isLastMessage: boolean;
  session: CouncilSession | null;
  selectedModel: string;
  isOrchestrating: boolean;
  stopping: boolean;
  isCopiedThis: boolean;
  isEditingThis: boolean;
  editDraft: string;
  isBusyThis: boolean;
  onChangeEditDraft: (value: string) => void;
  onCopyMessage: (msg: ChatMessage) => Promise<void>;
  onBeginEdit: (msg: ChatMessage) => void;
  onCancelEdit: () => void;
  onSaveEdit: (messageId: string) => Promise<void>;
  onRetry: (messageId: string) => Promise<void>;
  onStop: () => Promise<void>;
  onQuoteMessage: (msg: ChatMessage) => void;
  onPinMessage?: (msg: ChatMessage) => void;
  onManuscriptAction: (msg: ChatMessage, msgIndex: number, mode: ManuscriptActionMode) => void;
  canInsertIntoManuscript: boolean;
  canProposeManuscriptPatch: boolean;
  onOpenReport: () => void;
  onOpenOverview?: () => void;
  onOpenSubAgentChat?: (agentName: string) => void;
  onOpenBoard: () => void;
}

const ChatMessageRow = memo(function ChatMessageRow({
  councilId,
  msg,
  msgIdx,
  isLastMessage,
  session,
  selectedModel,
  isOrchestrating,
  stopping,
  isCopiedThis,
  isEditingThis,
  editDraft,
  isBusyThis,
  onChangeEditDraft,
  onCopyMessage,
  onBeginEdit,
  onCancelEdit,
  onSaveEdit,
  onRetry,
  onStop,
  onQuoteMessage,
  onPinMessage,
  onManuscriptAction,
  canInsertIntoManuscript,
  canProposeManuscriptPatch,
  onOpenReport,
  onOpenOverview,
  onOpenSubAgentChat,
  onOpenBoard,
}: ChatMessageRowProps) {
  const isMsgRunning = isMessageStreaming(msg);
  const isPartial = isMessagePartial(msg);
  const isErrorMsg = msg.stage === 'error' || msg.status === 'error';
  const isFailedUpdate =
    isErrorMsg ||
    (msg.routingMeta?.intent === 'report_edit' && !msg.routingMeta.updatedReport);
  const displayText = getMessageDisplayText(msg);
  const partialChars = isPartial ? getPartialCharCount(msg) : 0;

  if (msg.role === 'user') {
    return (
      <div className="ml-auto max-w-[88%] rounded-2xl bg-desk border border-hairline px-4 py-3.5 space-y-2 shadow-[0_1px_2px_var(--c-shadow-sm)]">
        <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-ink">You</span>
            {typeof msg.seq === 'number' && (
              <span className="font-mono tabular-nums text-[10px] text-ink-faint">#{msg.seq}</span>
            )}
          </div>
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
                  ? 'Saving stops the active run and forks a new branch.'
                  : 'Saving forks a new branch while preserving earlier turns.'}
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
            <p className="text-[13.5px] text-ink leading-[1.65] whitespace-pre-wrap break-words">
              {msg.text}
            </p>
            <div className="pt-1 flex flex-wrap items-center gap-3 text-[11.5px] text-ink-muted">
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

              {onPinMessage && (
                <button
                  type="button"
                  onClick={() => onPinMessage(msg)}
                  aria-label="Pin message to memory"
                  data-testid={`chat-pin-msg-${msg.id}`}
                  className="inline-flex items-center gap-1 hover:text-accent transition-colors"
                >
                  <Pin className="w-3 h-3" aria-hidden="true" />
                  <span>Pin</span>
                </button>
              )}
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="px-0.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-ink">Council Chair</span>
          {typeof msg.seq === 'number' && (
            <span className="font-mono tabular-nums text-[10px] text-ink-faint">#{msg.seq}</span>
          )}
        </div>
        <span className="font-mono tabular-nums truncate">
          {msg.researchMode
            ? `${RESEARCH_MODE_PROFILES[msg.researchMode].label} · `
            : ''}
          {msg.model ?? selectedModel}
          {msg.thinkingLevel ? ` · ${formatEffortLabel(msg.thinkingLevel)}` : ''}
        </span>
      </div>

      {displayText ? (
        <MemoAssistantProse rawText={displayText} stage={msg.stage} />
      ) : isMsgRunning ? (
        <div className="text-[12.5px] font-mono text-ink-muted">Drafting response…</div>
      ) : null}

      {isPartial && partialChars > 0 && (
        <div
          data-testid={`partial-output-indicator-${msg.id}`}
          className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg border border-warn-border bg-warn-tint text-[11px] font-mono tabular-nums text-signal-warn"
        >
          <span>
            {msg.status === 'interrupted' ? 'Interrupted' : 'Partial'} · {partialChars.toLocaleString()} chars saved
          </span>
        </div>
      )}

      {msg.artifactIds && msg.artifactIds.length > 0 && councilId && (
        <div className="space-y-1.5 pt-1">
          {msg.artifactIds.map((artId) => (
            <ArtifactPreviewChip key={artId} councilId={councilId} artifactId={artId} />
          ))}
        </div>
      )}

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
                        : msg.stage === 'auditing'
                          ? '95%'
                          : '40%',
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
                    : msg.stage === 'auditing'
                      ? '04 / Adversarial citation audit'
                      : 'Streaming response'}
            </span>
            <div className="flex items-center gap-2.5">
              <span>{session?.evidence.length ?? 0} src</span>
              <ElapsedTicker startTime={msg.startedAt || msg.timestamp} />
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

      {isLastMessage && session && (
        <LiveCouncilActivityDrawer
          activities={session.liveActivities ?? []}
          members={session.members}
          isRunning={isMsgRunning}
          activeStartedAt={msg.startedAt || msg.timestamp}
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
                  ? 'bg-error-tint border-error-border text-signal-error'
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

        <div className="flex flex-wrap items-center gap-3 text-ink-muted">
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

          {!isMsgRunning && !isErrorMsg && displayText.trim().length > 0 && onPinMessage && (
            <button
              type="button"
              onClick={() => onPinMessage(msg)}
              aria-label="Pin response to memory"
              data-testid={`chat-pin-msg-${msg.id}`}
              className="inline-flex items-center gap-1 hover:text-accent transition-colors"
            >
              <Pin className="w-3 h-3" aria-hidden="true" />
              <span>Pin</span>
            </button>
          )}

          {!isMsgRunning && !isErrorMsg && displayText.trim().length > 0 && canInsertIntoManuscript && (
            <button
              type="button"
              onClick={() => onManuscriptAction(msg, msgIdx, 'insert')}
              aria-label="Insert into Manuscript"
              title="Insert this response into the active manuscript"
              data-testid={`chat-insert-manuscript-${msg.id}`}
              className="inline-flex items-center gap-1 hover:text-ink transition-colors"
            >
              <Plus className="w-3 h-3" aria-hidden="true" />
              <span>Insert</span>
            </button>
          )}

          {!isMsgRunning && !isErrorMsg && displayText.trim().length > 0 && canProposeManuscriptPatch && (
            <button
              type="button"
              onClick={() => onManuscriptAction(msg, msgIdx, 'patch')}
              aria-label="Propose Patch"
              title="Open tracked diff review for this response in the manuscript"
              data-testid={`chat-propose-patch-${msg.id}`}
              className="inline-flex items-center gap-1 hover:text-accent transition-colors"
            >
              <GitCompare className="w-3 h-3" aria-hidden="true" />
              <span>Patch</span>
            </button>
          )}

          {!isMsgRunning && displayText.trim().length > 0 && (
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
                msg.stage === 'error' || msg.stage === 'stopped' || isPartial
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
  );
});

export interface ChatMessageListProps {
  session: CouncilSession | null;
  messages: ChatMessage[];
  compactions?: CompactionSummaryItem[];
  hasMoreMessages?: boolean;
  loadingMoreMessages?: boolean;
  onLoadEarlierMessages?: () => void;
  selectedModel: string;
  isOrchestrating: boolean;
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
  onPinMessage?: (msg: ChatMessage) => void;
  onJumpToSeq?: (seq: number) => void;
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
  compactions = [],
  hasMoreMessages = false,
  loadingMoreMessages = false,
  onLoadEarlierMessages,
  selectedModel,
  isOrchestrating,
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
  onPinMessage,
  onJumpToSeq,
  onManuscriptAction,
  canInsertIntoManuscript,
  canProposeManuscriptPatch,
  onOpenReport,
  onOpenOverview,
  onOpenSubAgentChat,
  onOpenBoard,
}: ChatMessageListProps) {
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const isNearBottomRef = useRef(true);
  const prevScrollHeightRef = useRef<number | null>(null);
  const prevSessionIdRef = useRef<string | undefined>(session?.id);
  const prevMessageCountRef = useRef(messages.length);
  const loadingTriggerRef = useRef(false);

  const streamItems = useMemo<ChatStreamEntry[]>(
    () => buildChatStreamItems(messages, compactions),
    [messages, compactions],
  );

  const virtual = useVirtualRows({
    totalCount: streamItems.length,
    estimatedRowHeight: 190,
    overscan: 6,
    defaultViewportHeight: 620,
  });

  // Reset measurements and scroll cleanly when switching sessions
  useEffect(() => {
    if (prevSessionIdRef.current !== session?.id) {
      prevSessionIdRef.current = session?.id;
      virtual.resetMeasurements();
      isNearBottomRef.current = true;
      prevScrollHeightRef.current = null;
      prevMessageCountRef.current = messages.length;
      loadingTriggerRef.current = false;
      if (streamItems.length > 0) {
        requestAnimationFrame(() => {
          const el = virtual.containerRef.current;
          if (el) {
            el.scrollTop = el.scrollHeight;
            setShowScrollToBottom(false);
          }
        });
      }
    }
  }, [session?.id, streamItems.length, messages.length, virtual]);

  // Preserve viewport anchor when older messages are prepended
  useLayoutEffect(() => {
    const el = virtual.containerRef.current;
    if (!el) return;
    if (prevScrollHeightRef.current !== null) {
      const delta = el.scrollHeight - prevScrollHeightRef.current;
      if (delta > 0) {
        el.scrollTop += delta;
      }
      prevScrollHeightRef.current = null;
    }
  }, [messages.length, virtual.containerRef]);

  useEffect(() => {
    if (!loadingMoreMessages) {
      loadingTriggerRef.current = false;
    }
  }, [loadingMoreMessages]);

  // Sticky-bottom auto-scroll (C-35): only follow new turns or intra-message growth when near bottom
  const lastMsg = messages[messages.length - 1];
  const lastMsgLen = lastMsg ? (lastMsg.text?.length ?? 0) + (lastMsg.partialText?.length ?? 0) : 0;

  useEffect(() => {
    const el = virtual.containerRef.current;
    if (!el) return;
    const prevCount = prevMessageCountRef.current;
    prevMessageCountRef.current = messages.length;

    if (messages.length > prevCount && prevScrollHeightRef.current !== null) {
      return; // Prepending older turns — do not yank to bottom
    }
    if (isNearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, lastMsgLen, session?.orchestrationStage, virtual.containerRef]);

  const handleLoadEarlier = useCallback(() => {
    if (!onLoadEarlierMessages || loadingMoreMessages || !hasMoreMessages || loadingTriggerRef.current) {
      return;
    }
    const el = virtual.containerRef.current;
    if (el) prevScrollHeightRef.current = el.scrollHeight;
    loadingTriggerRef.current = true;
    onLoadEarlierMessages();
  }, [onLoadEarlierMessages, loadingMoreMessages, hasMoreMessages, virtual.containerRef]);

  const handleScrollFeed = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      virtual.onScroll(e);
      const el = e.currentTarget;
      const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      const near = distFromBottom < NEAR_BOTTOM_THRESHOLD_PX;
      isNearBottomRef.current = near;
      setShowScrollToBottom(!near);

      if (el.scrollTop < 64 && hasMoreMessages && !loadingMoreMessages && onLoadEarlierMessages) {
        handleLoadEarlier();
      }
    },
    [virtual, hasMoreMessages, loadingMoreMessages, onLoadEarlierMessages, handleLoadEarlier],
  );

  const scrollToBottom = useCallback(() => {
    const el = virtual.containerRef.current;
    if (!el) return;
    isNearBottomRef.current = true;
    setShowScrollToBottom(false);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [virtual.containerRef]);

  const visibleItems =
    streamItems.length > 0 && virtual.endIndex >= virtual.startIndex
      ? streamItems.slice(virtual.startIndex, virtual.endIndex + 1)
      : [];

  return (
    <>
      <div
        ref={virtual.containerRef}
        onScroll={handleScrollFeed}
        data-testid="chat-message-list"
        className="flex-1 min-h-0 overflow-y-auto px-5 py-6"
      >
        {streamItems.length === 0 ? (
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
          <div className="max-w-3xl mx-auto">
            {hasMoreMessages && (
              <div className="pb-5 flex justify-center">
                <button
                  type="button"
                  disabled={loadingMoreMessages}
                  onClick={handleLoadEarlier}
                  data-testid="load-earlier-messages-btn"
                  className="btn-subtle inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11.5px] font-medium disabled:opacity-60"
                >
                  {loadingMoreMessages && (
                    <Loader2 className="w-3 h-3 animate-spin text-accent" aria-hidden="true" />
                  )}
                  <span>{loadingMoreMessages ? 'Loading earlier messages…' : 'Load earlier messages'}</span>
                </button>
              </div>
            )}

            {virtual.topSpacerHeight > 0 && (
              <div style={{ height: virtual.topSpacerHeight }} aria-hidden="true" />
            )}

            {visibleItems.map((entry, localIdx) => {
              const absoluteIdx = virtual.startIndex + localIdx;
              if (entry.kind === 'compacted_marker') {
                return (
                  <VirtualMeasuredRow
                    key={entry.id}
                    index={absoluteIdx}
                    measureRowHeight={virtual.measureRowHeight}
                  >
                    <CompactedMarker
                      councilId={session?.id ?? ''}
                      summary={entry.summary}
                      onJumpToSeq={onJumpToSeq}
                    />
                  </VirtualMeasuredRow>
                );
              }
              const msg = entry.message;
              return (
                <VirtualMeasuredRow
                  key={entry.id}
                  index={absoluteIdx}
                  measureRowHeight={virtual.measureRowHeight}
                >
                  <ChatMessageRow
                    councilId={session?.id ?? ''}
                    msg={msg}
                    msgIdx={entry.msgIndex}
                    isLastMessage={entry.msgIndex === messages.length - 1}
                    session={session}
                    selectedModel={selectedModel}
                    isOrchestrating={isOrchestrating}
                    stopping={stopping}
                    isCopiedThis={copiedMsgId === msg.id}
                    isEditingThis={editingMsgId === msg.id}
                    editDraft={editDraft}
                    isBusyThis={actionBusyId === msg.id}
                    onChangeEditDraft={onChangeEditDraft}
                    onCopyMessage={onCopyMessage}
                    onBeginEdit={onBeginEdit}
                    onCancelEdit={onCancelEdit}
                    onSaveEdit={onSaveEdit}
                    onRetry={onRetry}
                    onStop={onStop}
                    onQuoteMessage={onQuoteMessage}
                    onPinMessage={onPinMessage}
                    onManuscriptAction={onManuscriptAction}
                    canInsertIntoManuscript={canInsertIntoManuscript}
                    canProposeManuscriptPatch={canProposeManuscriptPatch}
                    onOpenReport={onOpenReport}
                    onOpenOverview={onOpenOverview}
                    onOpenSubAgentChat={onOpenSubAgentChat}
                    onOpenBoard={onOpenBoard}
                  />
                </VirtualMeasuredRow>
              );
            })}

            {virtual.bottomSpacerHeight > 0 && (
              <div style={{ height: virtual.bottomSpacerHeight }} aria-hidden="true" />
            )}
          </div>
        )}
      </div>

      <AnimatePresence>
        {showScrollToBottom && (
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 8, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.94 }}
            transition={COUNCIL_MOTION.springSnappy}
            onClick={scrollToBottom}
            aria-label="Jump to latest message"
            data-testid="chat-scroll-to-bottom-btn"
            className="absolute bottom-[132px] left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full popover-surface text-[11.5px] font-medium text-ink hover:text-accent transition-colors"
          >
            <span>Jump to latest</span>
            <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
          </motion.button>
        )}
      </AnimatePresence>
    </>
  );
});
