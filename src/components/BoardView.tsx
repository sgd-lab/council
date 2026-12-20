import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUp, Hash, Loader2, Plus, Search } from 'lucide-react';
import { councilClient } from '../council/client';
import type { BoardMessage, CouncilMember, CouncilSession, CouncilSummary } from '../council/types';
import { extractMentionQuery, insertMention, type MentionMatch } from '../design/keyboard';
import { COUNCIL_MOTION } from '../design/motion';
import { useSafeTimeout } from '../hooks/useSafeTimeout';
import { useVirtualRows } from './matrix/useVirtualRows';
import { ChessPieceIcon, getStateMeta } from './ChessPieceIcon';
import { CustomSelect, type SelectOption } from './CustomSelect';
import { LeftRosterRail } from './LeftRosterRail';

interface BoardViewProps {
  session: CouncilSession;
  summaries?: CouncilSummary[];
  selectedChannel: string;
  highlightedSeq: number | null;
  onSelectSession?: (id: string) => void;
  onSelectChannel: (channel: string) => void;
  onJumpToSeq: (seq: number) => void;
  onOpenPieceByName: (name: string) => void;
  onPostMessage: (text: string, channel: string) => Promise<void>;
  onCreateChannel: (channel: string, topic: string) => Promise<void>;
  onOpenSpawnModal?: () => void;
  onRunMonitorTick?: () => void;
  onRunPieceTurn?: (name: string) => Promise<void>;
  onPrependOlderBoard?: (councilId: string, older: BoardMessage[]) => void;
  monitorBusy?: boolean;
}

const TOKEN_RE = /(@#[a-z0-9-]+|@[a-z0-9-]+|#\d+|\[done\]|\[stall\]|\[quota\])/gi;
const TAG_CLS: Record<string, string> = {
  '[done]': 'text-signal-done',
  '[stall]': 'text-signal-warn',
  '[quota]': 'text-signal-error',
};
const NAV_KEYS = new Set(['ArrowUp', 'ArrowDown', 'Enter', 'Escape', 'Tab']);
const FIELD_CLS = 'bg-desk border border-hairline rounded-lg px-2.5 py-1.5 text-[12px] text-ink placeholder:text-ink-faint focus:bg-paper focus:outline-none focus:border-accent';

interface BoardMessageRowProps {
  msg: BoardMessage;
  authorMember?: CouncilMember;
  isSweeping: boolean;
  sweepNonce?: number;
  isNewArrival: boolean;
  rowIndex: number;
  onMeasureRow: (index: number, height: number) => void;
  onRegisterRef: (seq: number, el: HTMLElement | null) => void;
  onJumpSeq: (seq: number) => void;
  onOpenPiece: (name: string) => void;
  onSelectChannel: (channel: string) => void;
}

const BoardMessageRow = memo(function BoardMessageRow({
  msg, authorMember, isSweeping, sweepNonce, isNewArrival, rowIndex, onMeasureRow, onRegisterRef, onJumpSeq, onOpenPiece, onSelectChannel,
}: BoardMessageRowProps) {
  const tokens = useMemo(() => msg.text.split(TOKEN_RE), [msg.text]);
  const articleRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = articleRef.current;
    if (!el) return;
    const report = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) onMeasureRow(rowIndex, h);
    };
    report();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [rowIndex, onMeasureRow]);

  return (
    <motion.article
      initial={isNewArrival ? COUNCIL_MOTION.messageEnter.initial : false}
      animate={COUNCIL_MOTION.messageEnter.animate}
      transition={COUNCIL_MOTION.messageEnter.transition}
      ref={(el) => {
        articleRef.current = el;
        onRegisterRef(msg.seq, el);
      }}
      data-seq={msg.seq}
      className="relative px-6 py-4 transition-colors hover:bg-desk/50 border-b border-hairline"
    >
      {isSweeping && (
        <span key={sweepNonce} aria-hidden="true" className="ink-sweep-highlight pointer-events-none absolute inset-0" />
      )}
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <div className="flex items-center gap-2 min-w-0">
          <button type="button" onClick={() => onJumpSeq(msg.seq)} title={`Highlight #${msg.seq}`}
            className="font-mono tabular-nums text-[11.5px] font-medium text-ink-faint hover:text-accent transition-colors">
            #{msg.seq}
          </button>
          <button type="button" onClick={() => onOpenPiece(msg.author)}
            className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ink hover:text-accent transition-colors">
            {authorMember && <ChessPieceIcon piece={authorMember.chessPiece} className="w-3.5 h-3.5 text-ink-muted" />}
            <span>{msg.author}</span>
          </button>
          <span aria-hidden="true" className="text-hairline-strong">·</span>
          <button type="button" onClick={() => onSelectChannel(msg.channel)}
            className="font-mono text-[11.5px] text-ink-muted hover:text-ink transition-colors">
            #{msg.channel}
          </button>
        </div>
        <time className="font-mono tabular-nums text-[11px] text-ink-faint shrink-0">
          {msg.timestamp.slice(11, 19)} UTC
        </time>
      </div>
      <p className="text-[13.5px] text-ink-secondary leading-[1.65] whitespace-pre-wrap pl-7">
        {tokens.map((tok, idx) => {
          if (/^@[a-z0-9#-]+$/i.test(tok)) {
            const clean = tok.slice(1).toLowerCase();
            return (
              <button key={idx} type="button"
                onClick={() => (clean.startsWith('#') ? onSelectChannel(clean.slice(1)) : clean !== 'all' ? onOpenPiece(clean) : undefined)}
                className="font-mono text-[12.5px] font-medium text-accent hover:text-accent-bright hover:underline">
                {tok}
              </button>
            );
          }
          if (/^#\d+$/.test(tok)) {
            return (
              <button key={idx} type="button" onClick={() => onJumpSeq(Number(tok.slice(1)))}
                className="font-mono tabular-nums text-[12.5px] font-medium text-ink underline decoration-hairline-strong hover:decoration-accent hover:text-accent transition-colors">
                {tok}
              </button>
            );
          }
          const tagCls = TAG_CLS[tok.toLowerCase()];
          return tagCls ? (
            <span key={idx} className={`font-mono text-[12px] font-semibold ${tagCls}`}>{tok}</span>
          ) : (
            <span key={idx}>{tok}</span>
          );
        })}
      </p>
    </motion.article>
  );
});

export const BoardView = memo(function BoardView({
  session, summaries, selectedChannel, highlightedSeq, onSelectSession, onSelectChannel,
  onJumpToSeq, onOpenPieceByName, onPostMessage, onCreateChannel, onOpenSpawnModal,
  onRunMonitorTick, onRunPieceTurn, onPrependOlderBoard, monitorBusy = false,
}: BoardViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [composerText, setComposerText] = useState('');
  const [composerChannel, setComposerChannel] = useState(selectedChannel === '*' ? 'main' : selectedChannel);
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const [showNewChannel, setShowNewChannel] = useState(false);
  const [newChName, setNewChName] = useState('');
  const [newChTopic, setNewChTopic] = useState('');
  const [mentionMatch, setMentionMatch] = useState<MentionMatch | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [sweepTarget, setSweepTarget] = useState<{ seq: number; nonce: number } | null>(null);
  const [hasMoreBoard, setHasMoreBoard] = useState(false);
  const [nextBoardBeforeSeq, setNextBoardBeforeSeq] = useState<number | null>(null);
  const [loadingOlderBoard, setLoadingOlderBoard] = useState(false);

  const msgRefs = useRef<Map<number, HTMLElement>>(new Map());
  const composerInputRef = useRef<HTMLInputElement>(null);
  const initialMaxSeqRef = useRef(session.board.length > 0 ? session.board[session.board.length - 1].seq : 0);
  const prevBoardSessionIdRef = useRef(session.id);
  const prevBoardScrollHeightRef = useRef<number | null>(null);
  const { setSafeTimeout } = useSafeTimeout();

  // C-37: reset initialMaxSeqRef whenever session.id changes so prior session seq never animates rows
  useEffect(() => {
    if (prevBoardSessionIdRef.current !== session.id) {
      prevBoardSessionIdRef.current = session.id;
      initialMaxSeqRef.current = session.board.length > 0 ? session.board[session.board.length - 1].seq : 0;
      prevBoardScrollHeightRef.current = null;
      setSweepTarget(null);
      setHasMoreBoard(false);
      setNextBoardBeforeSeq(null);
    }
  }, [session.id, session.board]);

  // C-29: check whether earlier board posts exist in SQLite
  useEffect(() => {
    const oldestSeq = session.board[0]?.seq;
    if (typeof oldestSeq !== 'number' || oldestSeq <= 1) {
      setHasMoreBoard(false);
      setNextBoardBeforeSeq(null);
      return;
    }
    let cancelled = false;
    councilClient
      .getBoardPage(session.id, { limit: 1, beforeSeq: oldestSeq })
      .then((page) => {
        if (!cancelled) {
          setHasMoreBoard(page.messages.length > 0);
          setNextBoardBeforeSeq(oldestSeq);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHasMoreBoard(false);
          setNextBoardBeforeSeq(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [session.id, session.board[0]?.seq]);

  const memberByName = useMemo(() => {
    const map = new Map<string, CouncilMember>();
    for (const m of session.members) map.set(m.name, m);
    return map;
  }, [session.members]);

  useEffect(() => {
    if (selectedChannel !== '*') setComposerChannel(selectedChannel);
  }, [selectedChannel]);

  const filteredMessages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return session.board.filter((msg) => {
      if (selectedChannel !== '*' && msg.channel !== selectedChannel) return false;
      return !q || msg.text.toLowerCase().includes(q) || msg.author.toLowerCase().includes(q) || `#${msg.seq}`.includes(q);
    });
  }, [session.board, selectedChannel, searchQuery]);

  const virtual = useVirtualRows({
    totalCount: filteredMessages.length,
    estimatedRowHeight: 92,
    overscan: 8,
    defaultViewportHeight: 600,
  });

  useEffect(() => {
    virtual.resetMeasurements();
  }, [session.id, selectedChannel, searchQuery]);

  useLayoutEffect(() => {
    const el = virtual.containerRef.current;
    if (!el || prevBoardScrollHeightRef.current === null) return;
    const delta = el.scrollHeight - prevBoardScrollHeightRef.current;
    if (delta > 0) el.scrollTop += delta;
    prevBoardScrollHeightRef.current = null;
  }, [session.board.length, virtual.containerRef]);

  const scrollAndSweep = useCallback((seq: number) => {
    setSweepTarget((prev) => ({ seq, nonce: (prev?.nonce ?? 0) + 1 }));
    const idx = filteredMessages.findIndex((m) => m.seq === seq);
    if (idx >= 0) {
      virtual.scrollToRow(idx, 'center');
    }
    requestAnimationFrame(() => msgRefs.current.get(seq)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  }, [filteredMessages, virtual]);

  const handleLoadOlderBoard = useCallback(async () => {
    if (!onPrependOlderBoard || loadingOlderBoard || nextBoardBeforeSeq === null) return;
    const el = virtual.containerRef.current;
    if (el) prevBoardScrollHeightRef.current = el.scrollHeight;
    setLoadingOlderBoard(true);
    try {
      const page = await councilClient.getBoardPage(session.id, {
        limit: 100,
        beforeSeq: nextBoardBeforeSeq,
      });
      if (prevBoardSessionIdRef.current !== session.id) return;
      if (page.messages.length > 0) {
        onPrependOlderBoard(session.id, page.messages);
      }
      setHasMoreBoard(page.hasMore);
      setNextBoardBeforeSeq(page.nextBeforeSeq);
    } catch (err) {
      setPostError(err instanceof Error ? err.message : 'Unable to load earlier board posts.');
    } finally {
      setLoadingOlderBoard(false);
    }
  }, [onPrependOlderBoard, loadingOlderBoard, nextBoardBeforeSeq, session.id, virtual.containerRef]);

  const triggerSeqJump = useCallback((seq: number) => {
    onJumpToSeq(seq);
    scrollAndSweep(seq);
  }, [onJumpToSeq, scrollAndSweep]);

  useEffect(() => {
    if (highlightedSeq) scrollAndSweep(highlightedSeq);
  }, [highlightedSeq, scrollAndSweep]);

  useEffect(() => {
    if (!sweepTarget) return;
    const timer = window.setTimeout(() => {
      setSweepTarget((cur) => (cur && cur.nonce === sweepTarget.nonce ? null : cur));
    }, 950);
    return () => window.clearTimeout(timer);
  }, [sweepTarget]);

  const registerMsgRef = useCallback((seq: number, el: HTMLElement | null) => {
    if (el) msgRefs.current.set(seq, el);
    else msgRefs.current.delete(seq);
  }, []);

  const handleSelectPiece = useCallback((m: CouncilMember) => onOpenPieceByName(m.name), [onOpenPieceByName]);

  const channelTabs = useMemo(
    () => [{ name: '*', label: 'All Channels' }, ...session.channels.map((ch) => ({ name: ch.name, label: `#${ch.name}` }))],
    [session.channels],
  );

  const channelOptions = useMemo<Array<SelectOption<string>>>(
    () => session.channels.filter((c) => !c.archived).map((c) => ({ value: c.name, label: `#${c.name}`, description: c.topic })),
    [session.channels],
  );

  const visibleBoardRows =
    filteredMessages.length > 0 && virtual.endIndex >= virtual.startIndex
      ? filteredMessages.slice(virtual.startIndex, virtual.endIndex + 1)
      : [];

  const quickMentionPieces = useMemo(
    () => session.members.filter((m) => m.state !== 'killed' && m.name !== 'narrator'),
    [session.members],
  );

  const mentionCandidates = useMemo(() => {
    if (!mentionMatch) return [];
    const q = mentionMatch.query.toLowerCase();
    return quickMentionPieces.filter(
      (m) => m.name.toLowerCase().includes(q) || m.role.toLowerCase().includes(q) || m.title.toLowerCase().includes(q),
    );
  }, [mentionMatch, quickMentionPieces]);

  const updateMentionFromInput = (text: string, cursorPos: number | null) => {
    setMentionMatch(extractMentionQuery(text, typeof cursorPos === 'number' ? cursorPos : text.length));
    setMentionIndex(0);
  };

  const applyMentionSelection = (pieceName: string) => {
    if (!mentionMatch) return;
    const { nextText, nextCursor } = insertMention(composerText, mentionMatch, pieceName);
    setComposerText(nextText);
    setMentionMatch(null);
    setMentionIndex(0);
    requestAnimationFrame(() => {
      const input = composerInputRef.current;
      if (input) {
        input.focus();
        input.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const handleComposerKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (!mentionMatch || mentionCandidates.length === 0) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      setMentionIndex((i) => (i + delta + mentionCandidates.length) % mentionCandidates.length);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      const chosen = mentionCandidates[mentionIndex] ?? mentionCandidates[0];
      if (chosen) applyMentionSelection(chosen.name);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setMentionMatch(null);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!composerText.trim()) return setPostError('Enter a message with @name, @#channel, or @all.');
    setPostError(null);
    setMentionMatch(null);
    setPosting(true);
    try {
      await onPostMessage(composerText.trim(), composerChannel);
      setComposerText('');
    } catch (err) {
      setPostError(err instanceof Error ? err.message : 'Failed to post message.');
    } finally {
      setPosting(false);
    }
  };

  const handleCreateChannelSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!newChName.trim()) return;
    try {
      await onCreateChannel(newChName.trim(), newChTopic.trim());
      setNewChName('');
      setNewChTopic('');
      setShowNewChannel(false);
    } catch (err) {
      setPostError(err instanceof Error ? err.message : 'Unable to create channel.');
    }
  };

  return (
    <div className="flex flex-1 min-h-0 h-full w-full bg-desk overflow-hidden" data-testid="board-view">
      <LeftRosterRail
        session={session} summaries={summaries} selectedChannel={selectedChannel}
        onSelectSession={onSelectSession} onSelectPiece={handleSelectPiece} onSelectChannel={onSelectChannel}
        onOpenSpawnModal={onOpenSpawnModal} onRunMonitorTick={onRunMonitorTick} onRunPieceTurn={onRunPieceTurn}
        monitorBusy={monitorBusy}
      />

      <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        <div className="px-5 py-3 border-b border-hairline bg-paper flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-1 overflow-x-auto">
            {channelTabs.map((ch) => (
              <button key={ch.name} type="button" onClick={() => onSelectChannel(ch.name)}
                className={`px-2.5 py-1 text-[12px] font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  selectedChannel === ch.name ? 'bg-ink text-paper' : 'text-ink-muted hover:text-ink hover:bg-recessed'
                }`}>
                {ch.label}
              </button>
            ))}
            <button type="button" onClick={() => setShowNewChannel((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium text-ink-muted hover:text-ink hover:bg-recessed rounded-lg whitespace-nowrap shrink-0 transition-colors">
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />Channel
            </button>
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-ink-faint absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <label htmlFor="board-search-input" className="sr-only">Filter board posts</label>
            <input id="board-search-input" data-search-input="true" type="search" value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)} placeholder="Filter #seq, piece, or text (/)"
              className={`w-full pl-8 pr-3 transition-colors ${FIELD_CLS}`} />
          </div>
        </div>

        <AnimatePresence initial={false}>
          {showNewChannel && (
            <motion.form initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.16 }} onSubmit={handleCreateChannelSubmit}
              className="overflow-hidden border-b border-hairline bg-paper shrink-0">
              <div className="px-5 py-3 flex flex-wrap items-center gap-2">
                <Hash className="w-4 h-4 text-ink-muted" aria-hidden="true" />
                <input type="text" value={newChName} onChange={(e) => setNewChName(e.target.value)}
                  placeholder="channel-slug" aria-label="New channel name" className={`w-40 font-mono ${FIELD_CLS}`} required />
                <input type="text" value={newChTopic} onChange={(e) => setNewChTopic(e.target.value)}
                  placeholder="Channel topic (e.g. Regulatory filings)" aria-label="New channel topic"
                  className={`flex-1 min-w-[200px] ${FIELD_CLS}`} />
                <button type="submit" className="btn-ink px-3 py-1.5 text-[12px] font-medium rounded-lg">Create</button>
                <button type="button" onClick={() => setShowNewChannel(false)} className="px-2.5 py-1.5 text-[12px] text-ink-muted hover:text-ink">Cancel</button>
              </div>
            </motion.form>
          )}
        </AnimatePresence>

        <div ref={virtual.containerRef} onScroll={virtual.onScroll} className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-7 py-5">
          <div className="paper-sheet rounded-2xl max-w-4xl mx-auto overflow-hidden">
            {hasMoreBoard && onPrependOlderBoard && (
              <div className="py-3 px-6 border-b border-hairline bg-desk/50 flex justify-center">
                <button
                  type="button"
                  disabled={loadingOlderBoard}
                  onClick={() => void handleLoadOlderBoard()}
                  data-testid="load-earlier-board-btn"
                  className="btn-subtle inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11.5px] font-medium disabled:opacity-60"
                >
                  {loadingOlderBoard && <Loader2 className="w-3 h-3 animate-spin text-accent" aria-hidden="true" />}
                  <span>{loadingOlderBoard ? 'Loading earlier posts…' : 'Load earlier posts'}</span>
                </button>
              </div>
            )}
            {filteredMessages.length === 0 ? (
              <div className="py-14 px-6 text-center space-y-2">
                <p className="font-editorial text-[17px] text-ink">No transmissions in this view</p>
                <p className="text-[12.5px] text-ink-muted">
                  Clear the search filter or dispatch a new directive below using @piece mentions.
                </p>
                {(searchQuery || selectedChannel !== '*') && (
                  <button type="button" onClick={() => { setSearchQuery(''); onSelectChannel('*'); }}
                    className="btn-subtle mt-2 px-3.5 py-1.5 rounded-lg text-[12px] font-medium">
                    Reset Filter
                  </button>
                )}
              </div>
            ) : (
              <>
                {virtual.topSpacerHeight > 0 && (
                  <div style={{ height: virtual.topSpacerHeight }} aria-hidden="true" />
                )}
                {visibleBoardRows.map((msg, localIdx) => (
                  <BoardMessageRow key={msg.seq} msg={msg} authorMember={memberByName.get(msg.author)}
                    isSweeping={sweepTarget?.seq === msg.seq} sweepNonce={sweepTarget?.nonce}
                    isNewArrival={msg.seq > initialMaxSeqRef.current}
                    rowIndex={virtual.startIndex + localIdx} onMeasureRow={virtual.measureRowHeight}
                    onRegisterRef={registerMsgRef}
                    onJumpSeq={triggerSeqJump} onOpenPiece={onOpenPieceByName} onSelectChannel={onSelectChannel} />
                ))}
                {virtual.bottomSpacerHeight > 0 && (
                  <div style={{ height: virtual.bottomSpacerHeight }} aria-hidden="true" />
                )}
              </>
            )}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="shrink-0 border-t border-hairline bg-paper px-5 py-4 space-y-2.5">
          <div className="max-w-4xl mx-auto space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[11.5px] text-ink-muted mr-1">Wake piece:</span>
                {quickMentionPieces.slice(0, 7).map((m) => (
                  <button key={m.name} type="button"
                    onClick={() => {
                      setComposerText((prev) => (prev.includes(`@${m.name}`) ? prev : `@${m.name} ${prev}`));
                      composerInputRef.current?.focus();
                    }}
                    className="font-mono text-[11px] text-ink-secondary hover:text-ink px-2 py-0.5 rounded-md bg-desk hover:bg-recessed border border-hairline transition-colors">
                    @{m.name}
                  </button>
                ))}
              </div>
              <CustomSelect id="composer-channel-select" ariaLabel="Target channel" prefix="Channel:"
                value={composerChannel} options={channelOptions} direction="up" align="right" minMenuWidth="w-56"
                onChange={setComposerChannel} />
            </div>

            <div className="relative flex gap-2">
              <AnimatePresence>
                {mentionMatch && mentionCandidates.length > 0 && (
                  <motion.div
                    initial={COUNCIL_MOTION.popoverSpring.initial} animate={COUNCIL_MOTION.popoverSpring.animate}
                    exit={COUNCIL_MOTION.popoverSpring.exit} transition={COUNCIL_MOTION.popoverSpring.transition}
                    role="listbox" aria-label="Mention a council chess piece" data-testid="board-mention-popover"
                    className="absolute left-0 bottom-full mb-2 w-full max-w-sm popover-surface rounded-xl overflow-hidden z-30 border border-hairline-strong">
                    <div className="px-3 py-1.5 border-b border-hairline bg-desk flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                      <span>Mention Piece</span>
                      <span className="inline-flex items-center gap-1 normal-case">
                        <kbd className="kbd-keycap">↑↓</kbd><kbd className="kbd-keycap">↵</kbd>
                      </span>
                    </div>
                    <div className="max-h-56 overflow-y-auto py-1">
                      {mentionCandidates.map((piece, idx) => {
                        const selected = idx === mentionIndex;
                        const stateMeta = getStateMeta(piece.state);
                        return (
                          <button key={piece.name} type="button" role="option" aria-selected={selected}
                            onMouseEnter={() => setMentionIndex(idx)}
                            onMouseDown={(e) => { e.preventDefault(); applyMentionSelection(piece.name); }}
                            className={`w-full px-3 py-2 flex items-center justify-between gap-3 text-left transition-colors ${
                              selected ? 'bg-recessed text-ink' : 'text-ink-secondary hover:bg-desk'
                            }`}>
                            <span className="flex items-center gap-2.5 min-w-0">
                              <span className={`shrink-0 ${stateMeta.textClass}`}>
                                <ChessPieceIcon piece={piece.chessPiece} className="w-3.5 h-3.5" />
                              </span>
                              <span className="min-w-0">
                                <span className="block font-mono text-[12.5px] font-semibold text-ink truncate">@{piece.name}</span>
                                <span className="block text-[11px] text-ink-muted truncate">{piece.title}</span>
                              </span>
                            </span>
                            <span className={`font-mono text-[10.5px] whitespace-nowrap shrink-0 ${stateMeta.textClass}`}>
                              {stateMeta.glyph} {stateMeta.label}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              <label htmlFor="board-composer-input" className="sr-only">Post message to council board</label>
              <input ref={composerInputRef} id="board-composer-input" type="text" value={composerText}
                onChange={(e) => { setComposerText(e.target.value); updateMentionFromInput(e.target.value, e.target.selectionStart); }}
                onClick={(e) => updateMentionFromInput(e.currentTarget.value, e.currentTarget.selectionStart)}
                onKeyUp={(e) => { if (!NAV_KEYS.has(e.key)) updateMentionFromInput(e.currentTarget.value, e.currentTarget.selectionStart); }}
                onKeyDown={handleComposerKeyDown}
                onBlur={() => setSafeTimeout(() => setMentionMatch(null), 120)}
                placeholder="Type @ to mention a chess piece, e.g. @scout-smr Check European SMR dates and post [done]"
                className="flex-1 bg-desk focus:bg-paper border border-hairline focus:border-accent rounded-xl px-3.5 py-2 text-[13px] text-ink placeholder:text-ink-faint focus:outline-none transition-colors" />
              <motion.button type="submit" whileTap={COUNCIL_MOTION.tactileTap} disabled={posting}
                className="btn-ink inline-flex items-center gap-1.5 px-4 py-2 text-[12.5px] font-medium rounded-xl disabled:opacity-50 whitespace-nowrap shrink-0">
                <span>{posting ? 'Posting…' : 'Post'}</span>
                <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
              </motion.button>
            </div>
            {postError && <div className="text-[12px] text-signal-error" role="alert">{postError}</div>}
          </div>
        </form>
      </div>
    </div>
  );
});
