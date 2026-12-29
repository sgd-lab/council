import { memo, type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Check,
  CheckCircle2,
  CornerDownRight,
  GitPullRequest,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { GitMergeAiIcon, MessageAiIcon } from '../icons';
import { requestOpenStudioFeature } from './featurePanelRegistry';
import type {
  CouncilSession,
  ReportCommentKind,
  ReportCommentRecord,
  ReportCommentsCounts,
  ReportRevisionSnapshot,
} from '../../council/types';
import { councilClient } from '../../council/client';
import { COUNCIL_MOTION } from '../../design/motion';
import { VoiceDictationControl } from '../chat/VoiceInputPill';
import { setHoverDiffPreview } from '../../lib/citationHighlightBus';

type CommentFilterTab = 'open' | 'resolved' | 'all';

const LOCAL_AUTHOR_STORAGE_KEY = 'council.collab.localAuthorName';

function readStoredAuthor(): string {
  try {
    const saved = window.localStorage.getItem(LOCAL_AUTHOR_STORAGE_KEY);
    if (saved && saved.trim()) return saved.trim().slice(0, 80);
  } catch {
    // ignore storage errors
  }
  return 'Local Reviewer';
}

function formatShortTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusPillClasses(status: ReportCommentRecord['status']): string {
  if (status === 'accepted' || status === 'resolved') {
    return 'bg-done-tint text-signal-done border-hairline';
  }
  if (status === 'dismissed') {
    return 'bg-error-tint text-signal-error border-error-border';
  }
  return 'bg-warn-tint text-signal-warn border-hairline';
}

export interface ReportCommentsDrawerProps {
  councilId: string;
  onClose: () => void;
  onCountsChange?: (counts: ReportCommentsCounts) => void;
  onSuggestionAccepted?: (session: CouncilSession, snapshot?: ReportRevisionSnapshot) => void;
}

export const ReportCommentsDrawer = memo(function ReportCommentsDrawer({
  councilId,
  onClose,
  onCountsChange,
  onSuggestionAccepted,
}: ReportCommentsDrawerProps) {
  const [comments, setComments] = useState<ReportCommentRecord[]>([]);
  const [counts, setCounts] = useState<ReportCommentsCounts>({
    total: 0,
    open: 0,
    resolved: 0,
    accepted: 0,
    dismissed: 0,
  });
  const [filter, setFilter] = useState<CommentFilterTab>('open');
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [authorName, setAuthorName] = useState<string>(() => readStoredAuthor());
  const [showComposer, setShowComposer] = useState(false);
  const [draftKind, setDraftKind] = useState<ReportCommentKind>('comment');
  const [draftSectionId, setDraftSectionId] = useState('');
  const [draftAnchorText, setDraftAnchorText] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [draftSuggestedText, setDraftSuggestedText] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [replyParentId, setReplyParentId] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const mountedRef = useRef(true);
  const activeCouncilIdRef = useRef(councilId);
  activeCouncilIdRef.current = councilId;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadReqIdRef = useRef(0);

  const loadComments = useCallback(async () => {
    const reqId = ++loadReqIdRef.current;
    setLoading(true);
    setErrorMessage(null);
    try {
      const res = await councilClient.listReportComments(councilId, { status: 'all' });
      if (loadReqIdRef.current !== reqId) return;
      setComments(res.comments);
      setCounts(res.counts);
      onCountsChange?.(res.counts);
      if (res.localAuthorName) {
        const nextAuthor = res.localAuthorName;
        setAuthorName((prev) => (prev === 'Local Reviewer' ? nextAuthor : prev));
      }
    } catch (err) {
      if (loadReqIdRef.current !== reqId) return;
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to load review comments.',
      );
    } finally {
      if (loadReqIdRef.current === reqId) {
        setLoading(false);
      }
    }
  }, [councilId, onCountsChange]);

  useEffect(() => {
    void loadComments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [councilId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleAuthorChange = (next: string) => {
    const clean = next.slice(0, 80);
    setAuthorName(clean);
    try {
      window.localStorage.setItem(LOCAL_AUTHOR_STORAGE_KEY, clean.trim() || 'Local Reviewer');
    } catch {
      // ignore
    }
  };

  const threadedRoots = useMemo(() => {
    const ordered = [...comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const map = new Map<string, ReportCommentRecord>();
    for (const c of ordered) map.set(c.id, { ...c, replies: [] });
    const roots: ReportCommentRecord[] = [];
    for (const c of ordered) {
      const node = map.get(c.id)!;
      if (c.parentId && map.has(c.parentId)) {
        map.get(c.parentId)!.replies!.push(node);
      } else {
        roots.push(node);
      }
    }
    const sorted = roots.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (filter === 'open') return sorted.filter((c) => c.status === 'open');
    if (filter === 'resolved') return sorted.filter((c) => c.status !== 'open');
    return sorted;
  }, [comments, filter]);

  const resolvedTotal = counts.resolved + counts.accepted + counts.dismissed;

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || !draftBody.trim()) return;
    const targetCouncilId = councilId;
    setSubmitting(true);
    setErrorMessage(null);
    setNoticeMessage(null);
    try {
      const cleanAuthor = authorName.trim() || 'Local Reviewer';
      const res = await councilClient.createReportComment(targetCouncilId, {
        kind: draftKind,
        sectionId: draftSectionId.trim() || null,
        anchorText: draftAnchorText,
        body: draftBody.trim(),
        suggestedText: draftKind === 'suggestion' ? draftSuggestedText : null,
        authorName: cleanAuthor,
        persistAuthorName: true,
      });
      if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) return;
      setComments((prev) => [res.comment, ...prev]);
      setCounts(res.counts);
      onCountsChange?.(res.counts);
      setDraftSectionId('');
      setDraftAnchorText('');
      setDraftBody('');
      setDraftSuggestedText('');
      setShowComposer(false);
      setFilter('open');
      setNoticeMessage(
        draftKind === 'suggestion' ? 'Suggestion added to review queue.' : 'Comment posted.',
      );
    } catch (err) {
      if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) return;
      setErrorMessage(err instanceof Error ? err.message : 'Unable to post comment.');
    } finally {
      if (mountedRef.current && activeCouncilIdRef.current === targetCouncilId) {
        setSubmitting(false);
      }
    }
  };

  const handleReplySubmit = async (parentId: string) => {
    if (busyId || !replyBody.trim()) return;
    const targetCouncilId = councilId;
    setBusyId(`reply-${parentId}`);
    setErrorMessage(null);
    setNoticeMessage(null);
    try {
      const res = await councilClient.createReportComment(targetCouncilId, {
        parentId,
        kind: 'comment',
        body: replyBody.trim(),
        authorName: authorName.trim() || 'Local Reviewer',
      });
      if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) return;
      setComments((prev) => [res.comment, ...prev]);
      setCounts(res.counts);
      onCountsChange?.(res.counts);
      setReplyParentId(null);
      setReplyBody('');
      setNoticeMessage('Reply posted.');
    } catch (err) {
      if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) return;
      setErrorMessage(err instanceof Error ? err.message : 'Unable to post reply.');
    } finally {
      if (mountedRef.current && activeCouncilIdRef.current === targetCouncilId) {
        setBusyId(null);
      }
    }
  };

  const handleAction = async (
    comment: ReportCommentRecord,
    action: 'accept' | 'resolve' | 'reopen' | 'dismiss',
  ) => {
    if (busyId) return;
    const targetCouncilId = councilId;
    setBusyId(comment.id);
    setErrorMessage(null);
    setNoticeMessage(null);
    try {
      const res = await councilClient.updateReportComment(targetCouncilId, comment.id, {
        action,
        authorName: authorName.trim() || 'Local Reviewer',
      });
      if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) return;
      if (res.comment) {
        setComments((prev) => prev.map((c) => (c.id === comment.id ? res.comment : c)));
      }
      setCounts(res.counts);
      onCountsChange?.(res.counts);
      if (action === 'accept' && res.session) {
        onSuggestionAccepted?.(res.session, res.snapshot);
        setNoticeMessage(
          `Suggestion accepted and saved as Rev ${res.session.report.revision}.`,
        );
      } else if (action === 'resolve') {
        setNoticeMessage('Thread marked resolved.');
      } else if (action === 'reopen') {
        setNoticeMessage('Thread reopened.');
      } else {
        setNoticeMessage('Comment dismissed.');
      }
    } catch (err) {
      if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) return;
      setErrorMessage(err instanceof Error ? err.message : `Action "${action}" failed.`);
    } finally {
      if (mountedRef.current && activeCouncilIdRef.current === targetCouncilId) {
        setBusyId(null);
      }
    }
  };

  const handleDelete = async (commentId: string) => {
    if (busyId) return;
    const targetCouncilId = councilId;
    setBusyId(`del-${commentId}`);
    setErrorMessage(null);
    setNoticeMessage(null);
    try {
      const res = await councilClient.deleteReportComment(targetCouncilId, commentId);
      if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) return;
      setComments((prev) => prev.filter((c) => c.id !== commentId && c.parentId !== commentId));
      setCounts(res.counts);
      onCountsChange?.(res.counts);
      setNoticeMessage('Comment deleted.');
    } catch (err) {
      if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) return;
      setErrorMessage(err instanceof Error ? err.message : 'Unable to delete comment.');
    } finally {
      if (mountedRef.current && activeCouncilIdRef.current === targetCouncilId) {
        setBusyId(null);
      }
    }
  };

  const renderThreadCard = (item: ReportCommentRecord, depth = 0) => {
    const isBusy = busyId === item.id || busyId === `del-${item.id}`;
    return (
      <article
        key={item.id}
        data-testid={`comment-item-${item.id}`}
        className={`rounded-xl border border-hairline p-3 space-y-2 ${
          depth > 0 ? 'bg-desk/80 ml-4' : 'bg-paper'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border font-mono text-[10px] uppercase tracking-[0.04em] ${statusPillClasses(item.status)}`}
            >
              {item.status}
            </span>
            {item.kind === 'suggestion' && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-hairline bg-accent-tint text-accent font-mono text-[10px] uppercase tracking-[0.04em]">
                <GitPullRequest className="w-2.5 h-2.5" aria-hidden="true" />
                suggestion
              </span>
            )}
            <span className="text-[11.5px] font-medium text-ink truncate">
              {item.authorName}
            </span>
            {item.sectionId && (
              <span className="font-mono text-[10px] text-ink-muted truncate">
                § {item.sectionId}
              </span>
            )}
          </div>
          <span className="font-mono text-[10px] text-ink-faint tabular-nums shrink-0">
            {formatShortTime(item.createdAt)}
          </span>
        </div>

        {item.anchorText && (
          <blockquote className="pl-2.5 border-l-2 border-accent/60 text-[11.5px] italic text-ink-secondary leading-snug">
            “{item.anchorText}”
          </blockquote>
        )}

        <p className="text-[12.5px] text-ink leading-relaxed whitespace-pre-wrap break-words">
          {item.body}
        </p>

        {item.kind === 'suggestion' && item.suggestedText !== null && (
          <div className="rounded-lg border border-hairline bg-desk overflow-hidden font-mono text-[11px] divide-y divide-hairline/60">
            <div className="px-2.5 py-1 bg-error-tint text-signal-error whitespace-pre-wrap break-words">
              - {item.anchorText || '(no anchor)'}
            </div>
            <div className="px-2.5 py-1 bg-done-tint text-signal-done whitespace-pre-wrap break-words">
              + {item.suggestedText}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1 pt-0.5">
          {item.kind === 'suggestion' && item.status === 'open' && (
            <button
              type="button"
              disabled={isBusy}
              data-testid={`comment-accept-${item.id}`}
              onMouseEnter={() =>
                setHoverDiffPreview({
                  id: item.id,
                  originalText: item.anchorText || '',
                  suggestedText: item.suggestedText || '',
                  sourceLabel: `Suggestion by ${item.authorName}`,
                })
              }
              onMouseLeave={() => setHoverDiffPreview(null)}
              onClick={() => {
                setHoverDiffPreview(null);
                void handleAction(item, 'accept');
              }}
              className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium disabled:opacity-50"
            >
              {busyId === item.id ? (
                <Loader2 className="w-3 h-3 council-spinner-step" aria-hidden="true" />
              ) : (
                <Check className="w-3 h-3" aria-hidden="true" />
              )}
              <span>Accept Suggestion</span>
            </button>
          )}
          {item.status === 'open' ? (
            <button
              type="button"
              disabled={isBusy}
              data-testid={`comment-resolve-${item.id}`}
              onClick={() => void handleAction(item, 'resolve')}
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium disabled:opacity-50"
            >
              <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
              <span>Resolve</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={isBusy}
              data-testid={`comment-reopen-${item.id}`}
              onClick={() => void handleAction(item, 'reopen')}
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium disabled:opacity-50"
            >
              <RotateCcw className="w-3 h-3" aria-hidden="true" />
              <span>Reopen</span>
            </button>
          )}
          {depth === 0 && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                setReplyParentId((prev) => (prev === item.id ? null : item.id));
                setReplyBody('');
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-ink-secondary hover:text-ink hover:bg-recessed transition-colors"
            >
              <CornerDownRight className="w-3 h-3" aria-hidden="true" />
              <span>Reply</span>
            </button>
          )}
          <button
            type="button"
            disabled={isBusy}
            aria-label="Delete comment"
            data-testid={`comment-delete-${item.id}`}
            onClick={() => void handleDelete(item.id)}
            className="ml-auto p-1 rounded-md text-ink-muted hover:text-signal-error hover:bg-error-tint transition-colors disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>

        {replyParentId === item.id && (
          <div className="pt-2 border-t border-hairline/70 space-y-1.5">
            <textarea
              rows={2}
              value={replyBody}
              onChange={(e) => setReplyBody(e.target.value)}
              placeholder="Write a reply…"
              className="w-full px-2.5 py-1.5 text-[12px] text-ink placeholder:text-ink-faint bg-elevated border border-hairline rounded-lg focus:outline-none focus:border-accent resize-y"
            />
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setReplyParentId(null)}
                className="px-2 py-1 text-[11px] text-ink-muted hover:text-ink"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!replyBody.trim() || busyId === `reply-${item.id}`}
                onClick={() => void handleReplySubmit(item.id)}
                className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium disabled:opacity-50"
              >
                {busyId === `reply-${item.id}` && (
                  <Loader2 className="w-3 h-3 council-spinner-step" aria-hidden="true" />
                )}
                <span>Post Reply</span>
              </button>
            </div>
          </div>
        )}

        {item.replies && item.replies.length > 0 && (
          <div className="space-y-2 pt-1">
            {item.replies.map((reply) => renderThreadCard(reply, depth + 1))}
          </div>
        )}
      </article>
    );
  };

  return (
    <motion.aside
      key="report-comments-drawer"
      role="dialog"
      aria-label="Report comments and suggestions"
      data-testid="report-comments-drawer"
      initial={{ x: '100%', opacity: 0.6 }}
      animate={{ x: 0, opacity: 1 }}
      exit={{ x: '100%', opacity: 0.6 }}
      transition={COUNCIL_MOTION.springDrawer}
      className="print-hide absolute right-0 top-0 bottom-0 z-30 w-[460px] max-w-[96%] bg-elevated border-l border-hairline-strong shadow-[var(--shadow-popover)] flex flex-col"
    >
      {/* Header */}
      <div className="px-4 py-3 border-b border-hairline bg-paper flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <MessageAiIcon className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
          <span className="text-[13px] font-semibold text-ink truncate">
            Review Comments &amp; Suggestions
          </span>
          <span className="font-mono text-[10.5px] px-1.5 py-0.5 rounded bg-desk border border-hairline text-ink-secondary tabular-nums">
            {counts.open} open
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            data-testid="comments-open-roundtrip-btn"
            onClick={() => {
              onClose();
              requestOpenStudioFeature('supervisor-roundtrip');
            }}
            title="Import Word (.docx) tracked changes & comments (Alt+W)"
            className="inline-flex items-center gap-1 rounded-md border border-hairline bg-desk px-2 py-1 text-[11px] font-medium text-ink hover:border-accent/60 hover:text-accent transition-colors"
          >
            <GitMergeAiIcon className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Word Round Trip</span>
          </button>
          <button
            type="button"
            onClick={() => void loadComments()}
            aria-label="Refresh comments"
            className="p-1 text-ink-muted hover:text-ink rounded-md hover:bg-recessed transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close comments drawer"
            className="p-1 text-ink-muted hover:text-ink rounded-md hover:bg-recessed transition-colors"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Author & Filter bar */}
      <div className="px-4 py-2.5 border-b border-hairline bg-desk/70 space-y-2">
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-[11px] text-ink-muted shrink-0" htmlFor="collab-author-input">
            <User className="w-3 h-3" aria-hidden="true" />
            <span>Reviewer</span>
          </label>
          <input
            id="collab-author-input"
            type="text"
            value={authorName}
            onChange={(e) => handleAuthorChange(e.target.value)}
            placeholder="Local Reviewer"
            className="flex-1 min-w-0 px-2 py-1 text-[11.5px] text-ink bg-paper border border-hairline rounded-md focus:outline-none focus:border-accent"
          />
          <button
            type="button"
            data-testid="comments-new-btn"
            onClick={() => setShowComposer((v) => !v)}
            className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11.5px] font-medium whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{showComposer ? 'Close Form' : 'New Note'}</span>
          </button>
        </div>

        <div role="tablist" aria-label="Filter comments" className="inline-flex items-center p-0.5 rounded-lg bg-paper border border-hairline">
          {([
            ['open', `Open (${counts.open})`],
            ['resolved', `Resolved (${resolvedTotal})`],
            ['all', `All (${counts.total})`],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={filter === key}
              data-testid={`comments-filter-${key}`}
              onClick={() => setFilter(key)}
              className={`px-2.5 py-1 rounded-md font-mono text-[10.5px] tabular-nums transition-colors ${
                filter === key
                  ? 'bg-ink text-paper font-medium'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Composer */}
      {showComposer && (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="px-4 py-3 border-b border-hairline bg-paper space-y-2"
          data-testid="comments-composer-form"
        >
          <div className="flex items-center gap-1.5">
            {(['comment', 'suggestion'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setDraftKind(k)}
                className={`px-2.5 py-1 rounded-md border text-[11px] font-medium capitalize transition-colors ${
                  draftKind === k
                    ? 'bg-accent-tint text-accent border-accent/40'
                    : 'bg-desk text-ink-secondary border-hairline hover:text-ink'
                }`}
              >
                {k}
              </button>
            ))}
            <input
              type="text"
              value={draftSectionId}
              onChange={(e) => setDraftSectionId(e.target.value)}
              placeholder="Section (optional)"
              className="flex-1 min-w-0 px-2 py-1 text-[11.5px] text-ink placeholder:text-ink-faint bg-desk border border-hairline rounded-md focus:outline-none focus:border-accent"
            />
          </div>

          <input
            type="text"
            value={draftAnchorText}
            onChange={(e) => setDraftAnchorText(e.target.value)}
            placeholder={
              draftKind === 'suggestion'
                ? 'Exact text from report to replace…'
                : 'Anchored excerpt from report (optional)…'
            }
            data-testid="comment-anchor-input"
            className="w-full px-2.5 py-1.5 text-[12px] text-ink placeholder:text-ink-faint bg-desk border border-hairline rounded-lg focus:outline-none focus:border-accent"
          />

          <textarea
            rows={2}
            value={draftBody}
            onChange={(e) => setDraftBody(e.target.value)}
            placeholder={
              draftKind === 'suggestion'
                ? 'Explain why this replacement improves the report…'
                : 'Write your review comment…'
            }
            required
            data-testid="comment-body-input"
            className="w-full px-2.5 py-1.5 text-[12px] text-ink placeholder:text-ink-faint bg-desk border border-hairline rounded-lg focus:outline-none focus:border-accent resize-y"
          />

          <VoiceDictationControl
            ownerKey={`studio-comment:${councilId}`}
            getText={() => draftBody}
            setDraftText={(next) => setDraftBody(next)}
            testId="studio-comment-voice-dictate-btn"
            label="Dictate review comment"
          />

          {draftKind === 'suggestion' && (
            <textarea
              rows={2}
              value={draftSuggestedText}
              onChange={(e) => setDraftSuggestedText(e.target.value)}
              placeholder="Suggested replacement text…"
              required
              data-testid="comment-suggested-input"
              className="w-full px-2.5 py-1.5 text-[12px] font-mono text-ink placeholder:text-ink-faint bg-done-tint border border-hairline rounded-lg focus:outline-none focus:border-accent resize-y"
            />
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowComposer(false)}
              className="px-2.5 py-1 text-[11.5px] text-ink-muted hover:text-ink"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !draftBody.trim() || (draftKind === 'suggestion' && !draftAnchorText.trim())}
              data-testid="comment-submit-btn"
              className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-[11.5px] font-medium disabled:opacity-50"
            >
              {submitting && <Loader2 className="w-3 h-3 council-spinner-step" aria-hidden="true" />}
              <span>{draftKind === 'suggestion' ? 'Post Suggestion' : 'Post Comment'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Feedback banners */}
      {errorMessage && (
        <div
          role="alert"
          className="mx-4 mt-3 rounded-lg border border-error-border bg-error-tint px-3 py-2 text-[12px] text-signal-error flex items-center justify-between gap-2"
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => void loadComments()}
            className="underline font-medium shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {noticeMessage && (
        <div
          role="status"
          aria-live="polite"
          className="mx-4 mt-3 rounded-lg border border-hairline bg-done-tint px-3 py-2 text-[12px] text-signal-done flex items-center justify-between gap-2"
        >
          <span>{noticeMessage}</span>
          <button
            type="button"
            onClick={() => setNoticeMessage(null)}
            aria-label="Dismiss notification"
            className="text-signal-done/80 hover:text-signal-done"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-2.5 bg-desk">
        {loading ? (
          <div className="space-y-2.5" aria-label="Loading comments">
            {[0, 1, 2].map((idx) => (
              <div key={idx} className="rounded-xl border border-hairline bg-paper p-3 space-y-2">
                <div className="h-3 w-1/3 rounded bg-recessed" />
                <div className="h-3 w-5/6 rounded bg-recessed" />
                <div className="h-3 w-2/3 rounded bg-recessed" />
              </div>
            ))}
          </div>
        ) : threadedRoots.length === 0 ? (
          <div className="rounded-xl border border-dashed border-hairline-strong bg-paper p-6 text-center space-y-2.5">
            <MessageAiIcon className="w-5 h-5 text-ink-faint mx-auto" aria-hidden="true" />
            <div className="text-[13px] font-medium text-ink">
              {filter === 'open'
                ? 'No open review notes'
                : filter === 'resolved'
                  ? 'No resolved threads yet'
                  : 'No review comments yet'}
            </div>
            <p className="text-[12px] text-ink-muted leading-relaxed">
              Add local reviewer comments or anchored replacement suggestions to track edits before exporting.
            </p>
            {!showComposer && (
              <button
                type="button"
                onClick={() => setShowComposer(true)}
                className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-medium"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Add First Comment</span>
              </button>
            )}
          </div>
        ) : (
          threadedRoots.map((root) => renderThreadCard(root, 0))
        )}
      </div>
    </motion.aside>
  );
});
