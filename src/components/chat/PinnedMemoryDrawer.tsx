import { memo, useEffect, useMemo, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Check, Pencil, Pin, Plus, Trash2, X } from 'lucide-react';
import type { PinnedMemoryItem, PinnedMemoryKind } from '../../council/longChatTypes';
import { COUNCIL_MOTION } from '../../design/motion';
import { OptionSelect } from '../ui';
import { formatTokenCount, LAYER2_PINNED_BUDGET_CAP_TOKENS } from './longChatHelpers';

const MEMORY_KIND_META: Record<PinnedMemoryKind, { label: string; short: string }> = {
  goal: { label: 'Goals', short: 'Goal' },
  constraint: { label: 'Constraints', short: 'Constraint' },
  decision: { label: 'Decisions', short: 'Decision' },
  definition: { label: 'Definitions', short: 'Definition' },
  source: { label: 'Sources', short: 'Source' },
  todo: { label: 'Open Todos', short: 'Todo' },
  pref: { label: 'Preferences', short: 'Pref' },
  question: { label: 'Key Questions', short: 'Question' },
  research_ledger: { label: 'Research Ledger', short: 'Ledger' },
};

const KIND_ORDER: PinnedMemoryKind[] = [
  'goal',
  'constraint',
  'decision',
  'definition',
  'source',
  'todo',
  'pref',
  'question',
  'research_ledger',
];

function formatProvenance(pinnedBy: string): string {
  const clean = (pinnedBy || 'user').toLowerCase();
  if (clean === 'coordinator') return 'Coordinator';
  if (clean === 'system' || clean === 'compaction') return 'Auto-seeded';
  return 'User';
}

export interface PinnedMemoryDrawerProps {
  open: boolean;
  onClose: () => void;
  items: PinnedMemoryItem[];
  totalTokens: number;
  loading?: boolean;
  onAdd: (payload: {
    kind: PinnedMemoryKind;
    title: string;
    content: string;
    priority?: number;
  }) => Promise<void>;
  onUpdate: (
    itemId: string,
    patch: { kind?: PinnedMemoryKind; title?: string; content?: string; active?: boolean },
  ) => Promise<void>;
  onDelete: (itemId: string) => Promise<void>;
  onJumpToSeq?: (seq: number) => void;
}

export const PinnedMemoryDrawer = memo(function PinnedMemoryDrawer({
  open,
  onClose,
  items,
  totalTokens,
  loading = false,
  onAdd,
  onUpdate,
  onDelete,
  onJumpToSeq,
}: PinnedMemoryDrawerProps) {
  const [adding, setAdding] = useState(false);
  const [newKind, setNewKind] = useState<PinnedMemoryKind>('decision');
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const grouped = useMemo(() => {
    const map = new Map<PinnedMemoryKind, PinnedMemoryItem[]>();
    for (const item of items) {
      const list = map.get(item.kind) ?? [];
      list.push(item);
      map.set(item.kind, list);
    }
    return KIND_ORDER.filter((k) => (map.get(k)?.length ?? 0) > 0).map((kind) => ({
      kind,
      meta: MEMORY_KIND_META[kind],
      items: map.get(kind)!,
    }));
  }, [items]);

  const handleSubmitAdd = async (e: FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim();
    const content = newContent.trim();
    if (!title || !content) {
      setError('Both title and content are required.');
      return;
    }
    setBusyId('__add__');
    setError(null);
    try {
      await onAdd({ kind: newKind, title, content });
      setNewTitle('');
      setNewContent('');
      setAdding(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save pinned memory.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveEdit = async (itemId: string) => {
    const title = editTitle.trim();
    const content = editContent.trim();
    if (!title || !content) {
      setError('Title and content cannot be empty.');
      return;
    }
    setBusyId(itemId);
    setError(null);
    try {
      await onUpdate(itemId, { title, content });
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update memory.');
    } finally {
      setBusyId(null);
    }
  };

  const budgetPct = Math.min(
    100,
    Math.round((totalTokens / LAYER2_PINNED_BUDGET_CAP_TOKENS) * 100),
  );

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[75] flex justify-end bg-[var(--c-backdrop)]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.aside
            role="dialog"
            aria-label="Pinned Memory"
            data-testid="pinned-memory-drawer"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={COUNCIL_MOTION.springDrawer}
            className="w-full max-w-md h-full bg-paper border-l border-hairline flex flex-col shadow-[var(--shadow-elevated)]"
          >
            <div className="shrink-0 px-5 py-3.5 border-b border-hairline bg-desk flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Pin className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <h2 className="font-editorial text-[18px] font-medium text-ink leading-tight">
                    Pinned Memory
                  </h2>
                  <p className="text-[11px] text-ink-muted">
                    Verbatim Layer 2 context preserved across every compaction
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close pinned memory drawer"
                className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-recessed transition-colors"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="shrink-0 px-5 py-2.5 border-b border-hairline bg-paper flex items-center justify-between gap-2">
              <span className="font-mono tabular-nums text-[11px] text-ink-muted">
                {items.filter((i) => i.active).length} active · {items.length} total
              </span>
              <motion.button
                type="button"
                whileTap={COUNCIL_MOTION.tactileTap}
                onClick={() => {
                  setAdding((v) => !v);
                  setError(null);
                }}
                data-testid="pinned-memory-add-toggle"
                className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium"
              >
                <Plus className="w-3 h-3" aria-hidden="true" />
                <span>Add Memory</span>
              </motion.button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5">
              {error && (
                <div
                  role="alert"
                  className="rounded-lg border border-error-border bg-error-tint px-3 py-2 text-[11.5px] text-signal-error"
                >
                  {error}
                </div>
              )}

              <AnimatePresence initial={false}>
                {adding && (
                  <motion.form
                    onSubmit={(e) => void handleSubmitAdd(e)}
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={COUNCIL_MOTION.springTactile}
                    className="overflow-hidden"
                  >
                    <div className="rounded-xl border border-hairline-strong bg-desk p-3.5 space-y-2.5">
                      <div className="flex items-center gap-2">
                        <label htmlFor="pin-kind-select" className="sr-only">
                          Memory kind
                        </label>
                        <OptionSelect<PinnedMemoryKind>
                          id="pin-kind-select"
                          ariaLabel="Memory kind"
                          value={newKind}
                          onChange={setNewKind}
                          size="xs"
                          minMenuWidth="w-44"
                          options={KIND_ORDER.map((k) => ({
                            value: k,
                            label: MEMORY_KIND_META[k].short,
                            description: MEMORY_KIND_META[k].label,
                          }))}
                        />
                        <input
                          type="text"
                          value={newTitle}
                          onChange={(e) => setNewTitle(e.target.value)}
                          placeholder="Short title"
                          className="flex-1 min-w-0 rounded-lg border border-hairline bg-paper px-2.5 py-1 text-[12px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent"
                        />
                      </div>
                      <textarea
                        rows={3}
                        value={newContent}
                        onChange={(e) => setNewContent(e.target.value)}
                        placeholder="Exact fact, constraint, decision, or preference to keep verbatim…"
                        className="w-full resize-y rounded-lg border border-hairline bg-paper px-2.5 py-1.5 text-[12.5px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent"
                      />
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setAdding(false)}
                          className="px-2.5 py-1 text-[11.5px] text-ink-muted hover:text-ink"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={busyId === '__add__'}
                          data-testid="pinned-memory-save-btn"
                          className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-3 py-1 rounded-lg text-[11.5px] font-medium disabled:opacity-50"
                        >
                          {busyId === '__add__' ? 'Saving…' : 'Pin Item'}
                        </button>
                      </div>
                    </div>
                  </motion.form>
                )}
              </AnimatePresence>

              {loading && items.length === 0 ? (
                <div className="py-10 text-center font-mono text-[11.5px] text-ink-muted">
                  Loading pinned memory…
                </div>
              ) : grouped.length === 0 ? (
                <div className="py-10 text-center space-y-2">
                  <p className="font-editorial text-[16px] text-ink">No pinned memories yet</p>
                  <p className="text-[12px] text-ink-muted max-w-xs mx-auto leading-relaxed">
                    Pin key goals, constraints, decisions, or message excerpts so they stay verbatim after 500+ turns.
                  </p>
                </div>
              ) : (
                grouped.map((group) => (
                  <section key={group.kind} className="space-y-2">
                    <h3 className="font-mono uppercase tracking-[0.06em] text-[10.5px] text-ink-muted flex items-center justify-between">
                      <span>{group.meta.label}</span>
                      <span className="tabular-nums">{group.items.length}</span>
                    </h3>
                    <div className="space-y-2">
                      {group.items.map((item) => {
                        const isEditing = editingId === item.id;
                        const isBusy = busyId === item.id;
                        return (
                          <article
                            key={item.id}
                            className={`rounded-xl border px-3.5 py-2.5 space-y-1.5 transition-colors ${
                              item.active
                                ? 'border-hairline bg-desk/70'
                                : 'border-hairline bg-paper opacity-60'
                            }`}
                          >
                            {isEditing ? (
                              <div className="space-y-2">
                                <input
                                  type="text"
                                  value={editTitle}
                                  onChange={(e) => setEditTitle(e.target.value)}
                                  className="w-full rounded-lg border border-hairline bg-paper px-2.5 py-1 text-[12px] font-medium text-ink focus:outline-none focus:border-accent"
                                />
                                <textarea
                                  rows={3}
                                  value={editContent}
                                  onChange={(e) => setEditContent(e.target.value)}
                                  className="w-full resize-y rounded-lg border border-hairline bg-paper px-2.5 py-1.5 text-[12px] text-ink focus:outline-none focus:border-accent"
                                />
                                <div className="flex items-center justify-end gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setEditingId(null)}
                                    className="px-2 py-1 text-[11px] text-ink-muted hover:text-ink"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleSaveEdit(item.id)}
                                    className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium"
                                  >
                                    <Check className="w-3 h-3" aria-hidden="true" />
                                    Save
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="text-[12.5px] font-semibold text-ink leading-snug">
                                      {item.title}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5 mt-0.5 font-mono text-[10px] text-ink-muted tabular-nums">
                                      <span>~{item.tokenEstimate} tok</span>
                                      <span aria-hidden="true">·</span>
                                      <span>{formatProvenance(item.pinnedBy)}</span>
                                      {item.sourceSeqStart !== null && (
                                        <>
                                          <span aria-hidden="true">·</span>
                                          <button
                                            type="button"
                                            onClick={() => onJumpToSeq?.(item.sourceSeqStart!)}
                                            className="text-accent hover:underline"
                                          >
                                            #{item.sourceSeqStart}
                                            {item.sourceSeqEnd && item.sourceSeqEnd !== item.sourceSeqStart
                                              ? `–#${item.sourceSeqEnd}`
                                              : ''}
                                          </button>
                                        </>
                                      )}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1 shrink-0">
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => {
                                        setBusyId(item.id);
                                        void onUpdate(item.id, { active: !item.active }).finally(() =>
                                          setBusyId(null),
                                        );
                                      }}
                                      aria-label={item.active ? 'Pause memory' : 'Activate memory'}
                                      className={`px-1.5 py-0.5 rounded font-mono text-[10px] border transition-colors ${
                                        item.active
                                          ? 'border-done-border bg-done-tint text-signal-done'
                                          : 'border-hairline bg-paper text-ink-muted'
                                      }`}
                                    >
                                      {item.active ? 'On' : 'Off'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingId(item.id);
                                        setEditTitle(item.title);
                                        setEditContent(item.content);
                                      }}
                                      aria-label={`Edit ${item.title}`}
                                      className="p-1 rounded text-ink-muted hover:text-ink hover:bg-recessed"
                                    >
                                      <Pencil className="w-3 h-3" aria-hidden="true" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => {
                                        setBusyId(item.id);
                                        void onDelete(item.id).finally(() => setBusyId(null));
                                      }}
                                      aria-label={`Remove ${item.title}`}
                                      className="p-1 rounded text-ink-muted hover:text-signal-error hover:bg-error-tint"
                                    >
                                      <Trash2 className="w-3 h-3" aria-hidden="true" />
                                    </button>
                                  </div>
                                </div>
                                <p className="text-[12px] text-ink-secondary leading-relaxed whitespace-pre-wrap break-words">
                                  {item.content}
                                </p>
                              </>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  </section>
                ))
              )}
            </div>

            <div className="shrink-0 px-5 py-3 border-t border-hairline bg-desk space-y-1.5">
              <div className="flex items-center justify-between font-mono tabular-nums text-[11px]">
                <span className="text-ink-muted">Layer 2 Pinned Budget</span>
                <span className={budgetPct >= 85 ? 'text-signal-warn font-medium' : 'text-ink'}>
                  {formatTokenCount(totalTokens)} / {formatTokenCount(LAYER2_PINNED_BUDGET_CAP_TOKENS)} tok
                </span>
              </div>
              <div className="h-[3px] w-full rounded-full bg-recessed overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-200 ${
                    budgetPct >= 92 ? 'bg-signal-error' : budgetPct >= 75 ? 'bg-signal-warn' : 'bg-accent'
                  }`}
                  style={{ width: `${Math.min(100, budgetPct)}%` }}
                />
              </div>
            </div>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
});

export interface QuickPinModalProps {
  initialTitle: string;
  initialContent: string;
  sourceSeq?: number | null;
  sourceMessageId?: string | null;
  onSave: (payload: {
    kind: PinnedMemoryKind;
    title: string;
    content: string;
    sourceSeqStart?: number | null;
    sourceSeqEnd?: number | null;
    sourceMessageId?: string | null;
  }) => Promise<void>;
  onClose: () => void;
}

export const QuickPinModal = memo(function QuickPinModal({
  initialTitle,
  initialContent,
  sourceSeq,
  sourceMessageId,
  onSave,
  onClose,
}: QuickPinModalProps) {
  const [kind, setKind] = useState<PinnedMemoryKind>('decision');
  const [title, setTitle] = useState(initialTitle);
  const [content, setContent] = useState(initialContent);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) {
      setError('Title and content are required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave({
        kind,
        title: title.trim(),
        content: content.trim(),
        sourceSeqStart: sourceSeq ?? null,
        sourceSeqEnd: sourceSeq ?? null,
        sourceMessageId: sourceMessageId ?? null,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to pin memory.');
    } finally {
      setSaving(false);
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-[var(--c-backdrop)]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <motion.form
        role="dialog"
        aria-modal="true"
        aria-label="Pin to Memory"
        onSubmit={(e) => void handleSubmit(e)}
        initial={COUNCIL_MOTION.popoverSpring.initial}
        animate={COUNCIL_MOTION.popoverSpring.animate}
        exit={COUNCIL_MOTION.popoverSpring.exit}
        transition={COUNCIL_MOTION.popoverSpring.transition}
        className="w-full max-w-md popover-surface rounded-2xl border border-hairline-strong overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-hairline bg-desk flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Pin className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
            <span className="text-[13px] font-semibold text-ink">Pin to Memory</span>
            {typeof sourceSeq === 'number' && (
              <span className="font-mono tabular-nums text-[10.5px] text-ink-muted">
                #{sourceSeq}
              </span>
            )}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-ink-muted hover:text-ink">
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <div className="p-4 space-y-3 bg-paper">
          {error && (
            <div className="rounded-lg border border-error-border bg-error-tint px-3 py-1.5 text-[11.5px] text-signal-error">
              {error}
            </div>
          )}
          <div className="flex items-center gap-2">
            <OptionSelect<PinnedMemoryKind>
              ariaLabel="Memory category"
              value={kind}
              onChange={setKind}
              size="sm"
              minMenuWidth="w-44"
              options={KIND_ORDER.map((k) => ({
                value: k,
                label: MEMORY_KIND_META[k].short,
                description: MEMORY_KIND_META[k].label,
              }))}
            />
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Title"
              className="flex-1 min-w-0 rounded-lg border border-hairline bg-desk px-2.5 py-1.5 text-[12.5px] text-ink focus:outline-none focus:border-accent"
            />
          </div>
          <textarea
            rows={4}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            className="w-full resize-y rounded-lg border border-hairline bg-desk px-2.5 py-2 text-[12.5px] text-ink leading-relaxed focus:outline-none focus:border-accent"
          />
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-[12px] text-ink-muted hover:text-ink"
            >
              Cancel
            </button>
            <motion.button
              type="submit"
              whileTap={COUNCIL_MOTION.tactileTap}
              disabled={saving}
              className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-3.5 py-1.5 rounded-lg text-[12px] font-medium disabled:opacity-50"
            >
              {saving ? 'Pinning…' : 'Pin Verbatim'}
            </motion.button>
          </div>
        </div>
      </motion.form>
    </motion.div>,
    document.body,
  );
});
