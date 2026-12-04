import { memo, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowUp, Hash, Plus, Search } from 'lucide-react';
import type { BoardMessage, CouncilMember, CouncilSession } from '../council/types';
import { ChessPieceIcon } from './ChessPieceIcon';
import { CustomSelect, type SelectOption } from './CustomSelect';

interface BoardViewProps {
  session: CouncilSession;
  selectedChannel: string;
  highlightedSeq: number | null;
  onSelectChannel: (channel: string) => void;
  onJumpToSeq: (seq: number) => void;
  onOpenPieceByName: (name: string) => void;
  onPostMessage: (text: string, channel: string) => Promise<void>;
  onCreateChannel: (channel: string, topic: string) => Promise<void>;
}

export const BoardView = memo(function BoardView({
  session,
  selectedChannel,
  highlightedSeq,
  onSelectChannel,
  onJumpToSeq,
  onOpenPieceByName,
  onPostMessage,
  onCreateChannel,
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

  const msgRefs = useRef<Map<number, HTMLElement>>(new Map());

  useEffect(() => {
    if (selectedChannel !== '*') {
      setComposerChannel(selectedChannel);
    }
  }, [selectedChannel]);

  useEffect(() => {
    if (highlightedSeq) {
      const el = msgRefs.current.get(highlightedSeq);
      el?.scrollIntoView({ behavior: 'auto', block: 'center' });
    }
  }, [highlightedSeq]);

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

  const memberByName = useMemo(() => {
    const map = new Map<string, CouncilMember>();
    for (const m of session.members) map.set(m.name, m);
    return map;
  }, [session.members]);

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

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!composerText.trim()) {
      setPostError('Enter a message with @name, @#channel, or @all.');
      return;
    }
    setPostError(null);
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
            className="font-mono text-[12.5px] font-medium text-cobalt hover:underline"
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
            onClick={() => onJumpToSeq(num)}
            className="font-mono tabular-nums text-[12.5px] font-medium text-ink underline decoration-[#D0D5DD] hover:decoration-[#111317]"
          >
            {tok}
          </button>
        );
      }
      if (/^\[done\]$/i.test(tok)) {
        return (
          <span key={idx} className="font-mono text-[12px] font-semibold text-forest">
            {tok}
          </span>
        );
      }
      if (/^\[stall\]$/i.test(tok)) {
        return (
          <span key={idx} className="font-mono text-[12px] font-semibold text-ochre">
            {tok}
          </span>
        );
      }
      if (/^\[quota\]$/i.test(tok)) {
        return (
          <span key={idx} className="font-mono text-[12px] font-semibold text-carmine">
            {tok}
          </span>
        );
      }
      return <span key={idx}>{tok}</span>;
    });
  };

  const quickMentionPieces = useMemo(
    () => session.members.filter((m) => m.state !== 'killed' && m.name !== 'narrator'),
    [session.members],
  );

  return (
    <div className="flex flex-col h-full bg-desk">

      <div className="px-5 py-3 border-b border-hairline bg-paper flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          <button
            type="button"
            onClick={() => onSelectChannel('*')}
            className={`px-2.5 py-1 text-[12px] font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
              selectedChannel === '*'
                ? 'bg-ink text-paper'
                : 'text-[#525A6A] hover:text-ink hover:bg-[#F2F4F7]'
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
                  : 'text-[#525A6A] hover:text-ink hover:bg-[#F2F4F7]'
              }`}
            >
              #{ch.name}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setShowNewChannel((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium text-[#525A6A] hover:text-ink hover:bg-[#F2F4F7] rounded-lg whitespace-nowrap shrink-0 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            Channel
          </button>
        </div>

        <div className="relative w-full sm:w-64">
          <Search
            className="w-3.5 h-3.5 text-[#8A92A4] absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <label htmlFor="board-search-input" className="sr-only">
            Filter board posts
          </label>
          <input
            id="board-search-input"
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter #seq, piece, or text"
            className="w-full pl-8 pr-3 py-1.5 text-[12px] bg-desk border border-hairline rounded-lg text-ink placeholder:text-[#8A92A4] focus:outline-none focus:bg-paper focus:border-ink/35 transition-colors"
          />
        </div>
      </div>

      {showNewChannel && (
        <form
          onSubmit={handleCreateChannelSubmit}
          className="px-5 py-3 border-b border-hairline bg-paper flex flex-wrap items-center gap-2 shrink-0"
        >
          <Hash className="w-4 h-4 text-ink-muted" aria-hidden="true" />
          <input
            type="text"
            value={newChName}
            onChange={(e) => setNewChName(e.target.value)}
            placeholder="channel-slug"
            aria-label="New channel name"
            className="w-40 bg-desk border border-hairline rounded-lg px-2.5 py-1.5 text-[12px] font-mono focus:bg-paper focus:outline-none focus:border-ink/35"
            required
          />
          <input
            type="text"
            value={newChTopic}
            onChange={(e) => setNewChTopic(e.target.value)}
            placeholder="Channel topic (e.g. Regulatory filings)"
            aria-label="New channel topic"
            className="flex-1 min-w-[200px] bg-desk border border-hairline rounded-lg px-2.5 py-1.5 text-[12px] focus:bg-paper focus:outline-none focus:border-ink/35"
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
        </form>
      )}

      <div className="flex-1 overflow-y-auto px-5 sm:px-8 py-6">
        <div className="paper-sheet rounded-2xl max-w-4xl mx-auto divide-y divide-[#EEF0F3] overflow-hidden">
          {filteredMessages.length === 0 ? (
            <div className="py-14 text-center text-[13.5px] text-ink-muted">
              No board messages match this filter.
            </div>
          ) : (
            filteredMessages.map((msg) => {
              const authorMember = memberByName.get(msg.author);
              const isHighlighted = highlightedSeq === msg.seq;
              const timeStr = msg.timestamp.slice(11, 19);

              return (
                <article
                  key={msg.seq}
                  ref={(el) => {
                    if (el) msgRefs.current.set(msg.seq, el);
                    else msgRefs.current.delete(msg.seq);
                  }}
                  data-seq={msg.seq}
                  className={`px-6 py-4 transition-colors ${
                    isHighlighted ? 'bg-[#1D4ED8]/[0.05]' : 'hover:bg-desk/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono tabular-nums text-[11.5px] font-medium text-[#8A92A4]">
                        #{msg.seq}
                      </span>
                      <button
                        type="button"
                        onClick={() => onOpenPieceByName(msg.author)}
                        className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ink hover:text-cobalt transition-colors"
                      >
                        {authorMember && (
                          <ChessPieceIcon
                            piece={authorMember.chessPiece}
                            className="w-3.5 h-3.5 text-[#525A6A]"
                          />
                        )}
                        <span>{msg.author}</span>
                      </button>
                      <span aria-hidden="true" className="text-[#D0D5DD]">·</span>
                      <button
                        type="button"
                        onClick={() => onSelectChannel(msg.channel)}
                        className="font-mono text-[11.5px] text-ink-muted hover:text-ink"
                      >
                        #{msg.channel}
                      </button>
                    </div>
                    <time className="font-mono tabular-nums text-[11px] text-[#8A92A4] shrink-0">
                      {timeStr} UTC
                    </time>
                  </div>

                  <p className="text-[13.5px] text-[#262B35] leading-[1.65] whitespace-pre-wrap pl-7">
                    {renderMessageText(msg)}
                  </p>
                </article>
              );
            })
          )}
        </div>
      </div>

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
                  onClick={() =>
                    setComposerText((prev) =>
                      prev.includes(`@${m.name}`) ? prev : `@${m.name} ${prev}`,
                    )
                  }
                  className="font-mono text-[11px] text-[#525A6A] hover:text-ink px-2 py-0.5 rounded-md bg-desk hover:bg-recessed transition-colors"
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

          <div className="flex gap-2">
            <label htmlFor="board-composer-input" className="sr-only">
              Post message to council board
            </label>
            <input
              id="board-composer-input"
              type="text"
              value={composerText}
              onChange={(e) => setComposerText(e.target.value)}
              placeholder="Dispatch as coordinator, e.g. @scout-smr Check European SMR dates and post [done]"
              className="flex-1 bg-desk focus:bg-paper border border-hairline focus:border-ink/40 rounded-xl px-3.5 py-2 text-[13px] text-ink placeholder:text-[#8A92A4] focus:outline-none transition-colors"
            />
            <button
              type="submit"
              disabled={posting}
              className="btn-ink inline-flex items-center gap-1.5 px-4 py-2 text-[12.5px] font-medium rounded-xl disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <span>{posting ? 'Posting…' : 'Post'}</span>
              <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
          {postError && (
            <div className="text-[12px] text-carmine" role="alert">
              {postError}
            </div>
          )}
        </div>
      </form>
    </div>
  );
});
