import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUp, Hash, Plus, Search } from 'lucide-react';
import type {
  BoardMessage,
  CouncilMember,
  CouncilSession,
  CouncilSummary,
} from '../council/types';
import {
  extractMentionQuery,
  insertMention,
  type MentionMatch,
} from '../design/keyboard';
import { COUNCIL_MOTION } from '../design/motion';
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
  monitorBusy?: boolean;
}

export const BoardView = memo(function BoardView({
  session,
  summaries,
  selectedChannel,
  highlightedSeq,
  onSelectSession,
  onSelectChannel,
  onJumpToSeq,
  onOpenPieceByName,
  onPostMessage,
  onCreateChannel,
  onOpenSpawnModal,
  onRunMonitorTick,
  onRunPieceTurn,
  monitorBusy = false,
}: BoardViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [composerText, setComposerText] = useState('');
  const [composerChannel, setComposerChannel] = useState(
    selectedChannel === '*' ? 'main' : selectedChannel,
  );
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const [showNewChannel, setShowNewChannel] = useState(false);
  const [newChName, setNewChName] = useState('');
  const [newChTopic, setNewChTopic] = useState('');

  // Inline @ mention autocomplete state
  const [mentionMatch, setMentionMatch] = useState<MentionMatch | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);

  // 900ms warm amber ink-sweep state for #seq jumps
  const [sweepTarget, setSweepTarget] = useState<{ seq: number; nonce: number } | null>(null);

  const msgRefs = useRef<Map<number, HTMLElement>>(new Map());
  const composerInputRef = useRef<HTMLInputElement>(null);
  const initialMaxSeqRef = useRef<number>(
    session.board.length > 0 ? session.board[session.board.length - 1].seq : 0,
  );

  // O(1) member lookup map
  const memberByName = useMemo(() => {
    const map = new Map<string, CouncilMember>();
    for (const m of session.members) {
      map.set(m.name, m);
    }
    return map;
  }, [session.members]);

  useEffect(() => {
    if (selectedChannel !== '*') {
      setComposerChannel(selectedChannel);
    }
  }, [selectedChannel]);

  const triggerSeqJump = useCallback(
    (seq: number) => {
      onJumpToSeq(seq);
      setSweepTarget((prev) => ({ seq, nonce: (prev?.nonce ?? 0) + 1 }));
      requestAnimationFrame(() => {
        const el = msgRefs.current.get(seq);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    },
    [onJumpToSeq],
  );

  useEffect(() => {
    if (!highlightedSeq) return;
    setSweepTarget((prev) => ({ seq: highlightedSeq, nonce: (prev?.nonce ?? 0) + 1 }));
    requestAnimationFrame(() => {
      const el = msgRefs.current.get(highlightedSeq);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }, [highlightedSeq]);

  useEffect(() => {
    if (!sweepTarget) return;
    const timer = window.setTimeout(() => {
      setSweepTarget((cur) => (cur && cur.nonce === sweepTarget.nonce ? null : cur));
    }, 950);
    return () => window.clearTimeout(timer);
  }, [sweepTarget]);

  const channelOptions = useMemo<Array<SelectOption<string>>>(
    () =>
      session.channels
        .filter((c) => !c.archived)
        .map((c) => ({
          value: c.name,
          label: `#${c.name}`,
          description: c.topic,
        })),
    [session.channels],
  );

  const filteredMessages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return session.board.filter((msg) => {
      if (selectedChannel !== '*' && msg.channel !== selectedChannel) return false;
      if (q) {
        return (
          msg.text.toLowerCase().includes(q) ||
          msg.author.toLowerCase().includes(q) ||
          `#${msg.seq}`.includes(q)
        );
      }
      return true;
    });
  }, [session.board, selectedChannel, searchQuery]);

  const quickMentionPieces = useMemo(
    () => session.members.filter((m) => m.state !== 'killed' && m.name !== 'narrator'),
    [session.members],
  );

  const mentionCandidates = useMemo(() => {
    if (!mentionMatch) return [];
    const q = mentionMatch.query.toLowerCase();
    return quickMentionPieces.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.role.toLowerCase().includes(q) ||
        m.title.toLowerCase().includes(q),
    );
  }, [mentionMatch, quickMentionPieces]);

  const updateMentionFromInput = (text: string, cursorPos: number | null) => {
    const pos = typeof cursorPos === 'number' ? cursorPos : text.length;
    const match = extractMentionQuery(text, pos);
    setMentionMatch(match);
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
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setMentionIndex((i) => (i + 1) % mentionCandidates.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setMentionIndex((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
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
    if (!composerText.trim()) {
      setPostError('Enter a message with @name, @#channel, or @all.');
      return;
    }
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

  const renderMessageText = (msg: BoardMessage) => {
    const tokens = msg.text.split(/(@#[a-z0-9-]+|@[a-z0-9-]+|#\d+|\[done\]|\[stall\]|\[quota\])/gi);
    return tokens.map((tok, idx) => {
      if (/^@[a-z0-9#-]+$/i.test(tok)) {
        const clean = tok.slice(1).toLowerCase();
        return (
          <button
            key={idx}
            type="button"
            onClick={() => {
              if (clean.startsWith('#')) {
                onSelectChannel(clean.slice(1));
              } else if (clean !== 'all') {
                onOpenPieceByName(clean);
              }
            }}
            className="font-mono text-[12.5px] font-medium text-accent hover:text-accent-bright hover:underline"
          >
            {tok}
          </button>
        );
      }
      if (/^#\d+$/.test(tok)) {
        const num = Number(tok.slice(1));
        return (
          <button
            key={idx}
            type="button"
            onClick={() => triggerSeqJump(num)}
            className="font-mono tabular-nums text-[12.5px] font-medium text-ink underline decoration-hairline-strong hover:decoration-accent hover:text-accent transition-colors"
          >
            {tok}
          </button>
        );
      }
      if (/^\[done\]$/i.test(tok)) {
        return (
          <span key={idx} className="font-mono text-[12px] font-semibold text-signal-done">
            {tok}
          </span>
        );
      }
      if (/^\[stall\]$/i.test(tok)) {
        return (
          <span key={idx} className="font-mono text-[12px] font-semibold text-signal-warn">
            {tok}
          </span>
        );
      }
      if (/^\[quota\]$/i.test(tok)) {
        return (
          <span key={idx} className="font-mono text-[12px] font-semibold text-signal-error">
            {tok}
          </span>
        );
      }
      return <span key={idx}>{tok}</span>;
    });
  };

  return (
    <div className="flex flex-1 min-h-0 h-full w-full bg-desk overflow-hidden" data-testid="board-view">
      {/* Collapsible Living Chess Roster & Channel Rail */}
      <LeftRosterRail
        session={session}
        summaries={summaries}
        selectedChannel={selectedChannel}
        onSelectSession={onSelectSession}
        onSelectPiece={(m) => onOpenPieceByName(m.name)}
        onSelectChannel={onSelectChannel}
        onOpenSpawnModal={onOpenSpawnModal}
        onRunMonitorTick={onRunMonitorTick}
        onRunPieceTurn={onRunPieceTurn}
        monitorBusy={monitorBusy}
      />

      {/* Right Column: Board Stream & Mention-Aware Composer */}
      <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        {/* Board Channel & Search Toolbar */}
        <div className="px-5 py-3 border-b border-hairline bg-paper flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-1 overflow-x-auto">
            <button
              type="button"
              onClick={() => onSelectChannel('*')}
              className={`relative px-2.5 py-1 text-[12px] font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                selectedChannel === '*'
                  ? 'bg-ink text-paper'
                  : 'text-ink-muted hover:text-ink hover:bg-recessed'
              }`}
            >
              All Channels
            </button>
            {session.channels.map((ch) => (
              <button
                key={ch.name}
                type="button"
                onClick={() => onSelectChannel(ch.name)}
                className={`px-2.5 py-1 text-[12px] font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  selectedChannel === ch.name
                    ? 'bg-ink text-paper'
                    : 'text-ink-muted hover:text-ink hover:bg-recessed'
                }`}
              >
                #{ch.name}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setShowNewChannel((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium text-ink-muted hover:text-ink hover:bg-recessed rounded-lg whitespace-nowrap shrink-0 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              Channel
            </button>
          </div>

          <div className="relative w-full sm:w-64">
            <Search
              className="w-3.5 h-3.5 text-ink-faint absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <label htmlFor="board-search-input" className="sr-only">
              Filter board posts
            </label>
            <input
              id="board-search-input"
              data-search-input="true"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter #seq, piece, or text (/)"
              className="w-full pl-8 pr-3 py-1.5 text-[12px] bg-desk border border-hairline rounded-lg text-ink placeholder:text-ink-faint focus:outline-none focus:bg-paper focus:border-accent transition-colors"
            />
          </div>
        </div>

        {/* Inline Create Channel Bar */}
        <AnimatePresence initial={false}>
          {showNewChannel && (
            <motion.form
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.16 }}
              onSubmit={handleCreateChannelSubmit}
              className="overflow-hidden border-b border-hairline bg-paper shrink-0"
            >
              <div className="px-5 py-3 flex flex-wrap items-center gap-2">
                <Hash className="w-4 h-4 text-ink-muted" aria-hidden="true" />
                <input
                  type="text"
                  value={newChName}
                  onChange={(e) => setNewChName(e.target.value)}
                  placeholder="channel-slug"
                  aria-label="New channel name"
                  className="w-40 bg-desk border border-hairline rounded-lg px-2.5 py-1.5 text-[12px] font-mono text-ink placeholder:text-ink-faint focus:bg-paper focus:outline-none focus:border-accent"
                  required
                />
                <input
                  type="text"
                  value={newChTopic}
                  onChange={(e) => setNewChTopic(e.target.value)}
                  placeholder="Channel topic (e.g. Regulatory filings)"
                  aria-label="New channel topic"
                  className="flex-1 min-w-[200px] bg-desk border border-hairline rounded-lg px-2.5 py-1.5 text-[12px] text-ink placeholder:text-ink-faint focus:bg-paper focus:outline-none focus:border-accent"
                />
                <button
                  type="submit"
                  className="btn-ink px-3 py-1.5 text-[12px] font-medium rounded-lg"
                >
                  Create
                </button>
                <button
                  type="button"
                  onClick={() => setShowNewChannel(false)}
                  className="px-2.5 py-1.5 text-[12px] text-ink-muted hover:text-ink"
                >
                  Cancel
                </button>
              </div>
            </motion.form>
          )}
        </AnimatePresence>

        {/* Message Stream inside Framed Paper Feed */}
        <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-7 py-5">
          <div className="paper-sheet rounded-2xl max-w-4xl mx-auto divide-y divide-hairline overflow-hidden">
            {filteredMessages.length === 0 ? (
              <div className="py-14 px-6 text-center space-y-2">
                <p className="font-editorial text-[17px] text-ink">
                  No transmissions in this view
                </p>
                <p className="text-[12.5px] text-ink-muted">
                  Clear the search filter or dispatch a new directive below using @piece mentions.
                </p>
                {(searchQuery || selectedChannel !== '*') && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      onSelectChannel('*');
                    }}
                    className="btn-subtle mt-2 px-3.5 py-1.5 rounded-lg text-[12px] font-medium"
                  >
                    Reset Filter
                  </button>
                )}
              </div>
            ) : (
              filteredMessages.map((msg) => {
                const authorMember = memberByName.get(msg.author);
                const isSweeping = sweepTarget?.seq === msg.seq;
                const isNewArrival = msg.seq > initialMaxSeqRef.current;
                const timeStr = msg.timestamp.slice(11, 19);

                return (
                  <motion.article
                    key={msg.seq}
                    initial={isNewArrival ? COUNCIL_MOTION.messageEnter.initial : false}
                    animate={COUNCIL_MOTION.messageEnter.animate}
                    transition={COUNCIL_MOTION.messageEnter.transition}
                    ref={(el) => {
                      if (el) msgRefs.current.set(msg.seq, el);
                      else msgRefs.current.delete(msg.seq);
                    }}
                    data-seq={msg.seq}
                    className="relative px-6 py-4 transition-colors hover:bg-desk/50"
                  >
                    {isSweeping && (
                      <span
                        key={sweepTarget?.nonce}
                        aria-hidden="true"
                        className="ink-sweep-highlight pointer-events-none absolute inset-0"
                      />
                    )}
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <button
                          type="button"
                          onClick={() => triggerSeqJump(msg.seq)}
                          className="font-mono tabular-nums text-[11.5px] font-medium text-ink-faint hover:text-accent transition-colors"
                          title={`Highlight #${msg.seq}`}
                        >
                          #{msg.seq}
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenPieceByName(msg.author)}
                          className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ink hover:text-accent transition-colors"
                        >
                          {authorMember && (
                            <ChessPieceIcon
                              piece={authorMember.chessPiece}
                              className="w-3.5 h-3.5 text-ink-muted"
                            />
                          )}
                          <span>{msg.author}</span>
                        </button>
                        <span aria-hidden="true" className="text-hairline-strong">·</span>
                        <button
                          type="button"
                          onClick={() => onSelectChannel(msg.channel)}
                          className="font-mono text-[11.5px] text-ink-muted hover:text-ink transition-colors"
                        >
                          #{msg.channel}
                        </button>
                      </div>
                      <time className="font-mono tabular-nums text-[11px] text-ink-faint shrink-0">
                        {timeStr} UTC
                      </time>
                    </div>

                    <p className="text-[13.5px] text-ink-secondary leading-[1.65] whitespace-pre-wrap pl-7">
                      {renderMessageText(msg)}
                    </p>
                  </motion.article>
                );
              })
            )}
          </div>
        </div>

        {/* Tactile Coordinator Command Composer with Inline @ Mention Autocomplete */}
        <form
          onSubmit={handleSubmit}
          className="shrink-0 border-t border-hairline bg-paper px-5 py-4 space-y-2.5"
        >
          <div className="max-w-4xl mx-auto space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[11.5px] text-ink-muted mr-1">Wake piece:</span>
                {quickMentionPieces.slice(0, 7).map((m) => (
                  <button
                    key={m.name}
                    type="button"
                    onClick={() => {
                      setComposerText((prev) =>
                        prev.includes(`@${m.name}`) ? prev : `@${m.name} ${prev}`,
                      );
                      composerInputRef.current?.focus();
                    }}
                    className="font-mono text-[11px] text-ink-secondary hover:text-ink px-2 py-0.5 rounded-md bg-desk hover:bg-recessed border border-hairline transition-colors"
                  >
                    @{m.name}
                  </button>
                ))}
              </div>

              <CustomSelect
                id="composer-channel-select"
                ariaLabel="Target channel"
                prefix="Channel:"
                value={composerChannel}
                options={channelOptions}
                direction="up"
                align="right"
                minMenuWidth="w-56"
                onChange={setComposerChannel}
              />
            </div>

            <div className="relative flex gap-2">
              {/* Inline @ Mention Autocomplete Popover */}
              <AnimatePresence>
                {mentionMatch && mentionCandidates.length > 0 && (
                  <motion.div
                    initial={COUNCIL_MOTION.popoverSpring.initial}
                    animate={COUNCIL_MOTION.popoverSpring.animate}
                    exit={COUNCIL_MOTION.popoverSpring.exit}
                    transition={COUNCIL_MOTION.popoverSpring.transition}
                    role="listbox"
                    aria-label="Mention a council chess piece"
                    data-testid="board-mention-popover"
                    className="absolute left-0 bottom-full mb-2 w-full max-w-sm popover-surface rounded-xl overflow-hidden z-30 border border-hairline-strong"
                  >
                    <div className="px-3 py-1.5 border-b border-hairline bg-desk flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                      <span>Mention Piece</span>
                      <span className="inline-flex items-center gap-1 normal-case">
                        <kbd className="kbd-keycap">↑↓</kbd>
                        <kbd className="kbd-keycap">↵</kbd>
                      </span>
                    </div>
                    <div className="max-h-56 overflow-y-auto py-1">
                      {mentionCandidates.map((piece, idx) => {
                        const selected = idx === mentionIndex;
                        const stateMeta = getStateMeta(piece.state);
                        return (
                          <button
                            key={piece.name}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            onMouseEnter={() => setMentionIndex(idx)}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              applyMentionSelection(piece.name);
                            }}
                            className={`w-full px-3 py-2 flex items-center justify-between gap-3 text-left transition-colors ${
                              selected ? 'bg-recessed text-ink' : 'text-ink-secondary hover:bg-desk'
                            }`}
                          >
                            <span className="flex items-center gap-2.5 min-w-0">
                              <span className={`shrink-0 ${stateMeta.textClass}`}>
                                <ChessPieceIcon piece={piece.chessPiece} className="w-3.5 h-3.5" />
                              </span>
                              <span className="min-w-0">
                                <span className="block font-mono text-[12.5px] font-semibold text-ink truncate">
                                  @{piece.name}
                                </span>
                                <span className="block text-[11px] text-ink-muted truncate">
                                  {piece.title}
                                </span>
                              </span>
                            </span>
                            <span
                              className={`font-mono text-[10.5px] whitespace-nowrap shrink-0 ${stateMeta.textClass}`}
                            >
                              {stateMeta.glyph} {stateMeta.label}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              <label htmlFor="board-composer-input" className="sr-only">
                Post message to council board
              </label>
              <input
                ref={composerInputRef}
                id="board-composer-input"
                type="text"
                value={composerText}
                onChange={(e) => {
                  setComposerText(e.target.value);
                  updateMentionFromInput(e.target.value, e.target.selectionStart);
                }}
                onClick={(e) =>
                  updateMentionFromInput(e.currentTarget.value, e.currentTarget.selectionStart)
                }
                onKeyUp={(e) => {
                  if (
                    e.key !== 'ArrowUp' &&
                    e.key !== 'ArrowDown' &&
                    e.key !== 'Enter' &&
                    e.key !== 'Escape' &&
                    e.key !== 'Tab'
                  ) {
                    updateMentionFromInput(e.currentTarget.value, e.currentTarget.selectionStart);
                  }
                }}
                onKeyDown={handleComposerKeyDown}
                onBlur={() => {
                  window.setTimeout(() => setMentionMatch(null), 120);
                }}
                placeholder="Type @ to mention a chess piece, e.g. @scout-smr Check European SMR dates and post [done]"
                className="flex-1 bg-desk focus:bg-paper border border-hairline focus:border-accent rounded-xl px-3.5 py-2 text-[13px] text-ink placeholder:text-ink-faint focus:outline-none transition-colors"
              />
              <motion.button
                type="submit"
                whileTap={COUNCIL_MOTION.tactileTap}
                disabled={posting}
                className="btn-ink inline-flex items-center gap-1.5 px-4 py-2 text-[12.5px] font-medium rounded-xl disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <span>{posting ? 'Posting…' : 'Post'}</span>
                <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
              </motion.button>
            </div>
            {postError && (
              <div className="text-[12px] text-signal-error" role="alert">
                {postError}
              </div>
            )}
          </div>
        </form>
      </div>
    </div>
  );
});
