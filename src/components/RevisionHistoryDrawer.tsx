import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  BookmarkPlus,
  Check,
  Clock,
  Columns2,
  GitCompare,
  History,
  Loader2,
  Pencil,
  RotateCcw,
  Rows3,
  Tag,
  X,
} from 'lucide-react';
import type {
  CouncilSession,
  DiffLineEntry,
  ReportRevisionSnapshot,
} from '../council/types';
import { computeLineDiff, computeWordDiff } from '../council/diffEngine';
import { OptionSelect } from './ui';
import { councilClient } from '../council/client';
import { COUNCIL_MOTION } from '../design/motion';
import { ActionableErrorBanner } from './ActionableErrorBanner';
import { FingerprintLockIcon } from './icons';
import { requestOpenStudioFeature } from './studio/featurePanelRegistry';

const CURRENT_DRAFT_KEY = '__current__';

interface SideBySideRow {
  left: DiffLineEntry | null;
  right: DiffLineEntry | null;
  isModifiedPair: boolean;
}

function pairLinesSideBySide(lines: readonly DiffLineEntry[]): SideBySideRow[] {
  const rows: SideBySideRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i];
    if (cur.type === 'equal') {
      rows.push({ left: cur, right: cur, isModifiedPair: false });
      i += 1;
      continue;
    }
    const removes: DiffLineEntry[] = [];
    const adds: DiffLineEntry[] = [];
    while (i < lines.length && lines[i].type === 'remove') {
      removes.push(lines[i]);
      i += 1;
    }
    while (i < lines.length && lines[i].type === 'add') {
      adds.push(lines[i]);
      i += 1;
    }
    const maxLen = Math.max(removes.length, adds.length);
    for (let k = 0; k < maxLen; k += 1) {
      const left = removes[k] ?? null;
      const right = adds[k] ?? null;
      rows.push({ left, right, isModifiedPair: Boolean(left && right) });
    }
  }
  return rows;
}

interface RevisionHistoryDrawerProps {
  councilId: string;
  currentMarkdown: string;
  initialRevisionId?: string | null;
  onClose: () => void;
  onRestored: (session: CouncilSession, snapshot: ReportRevisionSnapshot) => void;
}

type RevisionMetaItem = Omit<ReportRevisionSnapshot, 'markdown'> & { markdown?: string };

export const RevisionHistoryDrawer = memo(function RevisionHistoryDrawer({
  councilId,
  currentMarkdown,
  initialRevisionId = null,
  onClose,
  onRestored,
}: RevisionHistoryDrawerProps) {
  const [revisions, setRevisions] = useState<RevisionMetaItem[]>([]);
  const [markdownById, setMarkdownById] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(initialRevisionId);
  const [compareFromId, setCompareFromId] = useState<string | null>(null);
  const [compareToId, setCompareToId] = useState<string>(CURRENT_DRAFT_KEY);
  const [checkpointLabel, setCheckpointLabel] = useState('');
  const [checkpointNote, setCheckpointNote] = useState('');
  const [savingCheckpoint, setSavingCheckpoint] = useState(false);
  const [editingLabelId, setEditingLabelId] = useState<string | null>(null);
  const [editingLabelText, setEditingLabelText] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [diffMode, setDiffMode] = useState<'unified' | 'side-by-side' | 'snapshot'>('unified');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const activeCouncilIdRef = useRef(councilId);
  activeCouncilIdRef.current = councilId;
  const loadReqIdRef = useRef(0);
  const markdownByIdRef = useRef<Record<string, string>>({});
  markdownByIdRef.current = markdownById;
  const inFlightMarkdownRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setMarkdownById({});
    markdownByIdRef.current = {};
    inFlightMarkdownRef.current.clear();
  }, [councilId]);

  const loadRevisions = async () => {
    const targetCouncilId = councilId;
    const reqId = ++loadReqIdRef.current;
    setLoading(true);
    setErrorMessage(null);
    try {
      const res = await councilClient.listRevisions(targetCouncilId, { includeMarkdown: false });
      if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId || loadReqIdRef.current !== reqId) return;
      const list = Array.isArray(res.revisions) ? res.revisions : [];
      setRevisions(list);
      const seeded: Record<string, string> = {};
      for (const item of list) {
        if (typeof item.markdown === 'string' && item.markdown.length > 0) {
          seeded[item.id] = item.markdown;
        }
      }
      if (Object.keys(seeded).length > 0) {
        setMarkdownById((prev) => ({ ...seeded, ...prev }));
      }
      if (list.length > 0) {
        setSelectedId((prev) => prev ?? list[0].id);
        setCompareFromId((prev) => prev ?? (list.length > 1 ? list[1].id : list[0].id));
      }
    } catch (err) {
      if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId || loadReqIdRef.current !== reqId) return;
      setErrorMessage(err instanceof Error ? err.message : 'Unable to load revision history.');
    } finally {
      if (mountedRef.current && activeCouncilIdRef.current === targetCouncilId && loadReqIdRef.current === reqId) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    void loadRevisions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [councilId]);

  useEffect(() => {
    if (initialRevisionId) {
      setSelectedId(initialRevisionId);
      setCompareFromId(initialRevisionId);
    }
  }, [initialRevisionId]);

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

  const selectedSnapshot = useMemo(
    () => revisions.find((r) => r.id === selectedId) ?? revisions[0] ?? null,
    [revisions, selectedId],
  );

  const fromSnapshot = useMemo(
    () => revisions.find((r) => r.id === compareFromId) ?? selectedSnapshot,
    [revisions, compareFromId, selectedSnapshot],
  );

  const toSnapshot = useMemo(
    () => (compareToId === CURRENT_DRAFT_KEY ? null : revisions.find((r) => r.id === compareToId) ?? null),
    [revisions, compareToId],
  );

  // Lazily fetch & cache full markdown only for the selected / compared revision(s).
  useEffect(() => {
    const targetCouncilId = councilId;
    const neededIds = new Set<string>();
    if (diffMode === 'snapshot') {
      if (selectedSnapshot?.id) neededIds.add(selectedSnapshot.id);
    } else {
      if (fromSnapshot?.id) neededIds.add(fromSnapshot.id);
      if (compareToId !== CURRENT_DRAFT_KEY && toSnapshot?.id) {
        neededIds.add(toSnapshot.id);
      }
    }

    for (const revId of neededIds) {
      if (
        markdownByIdRef.current[revId] !== undefined ||
        inFlightMarkdownRef.current.has(revId)
      ) {
        continue;
      }
      inFlightMarkdownRef.current.add(revId);
      void councilClient
        .getRevision(targetCouncilId, revId)
        .then((res) => {
          inFlightMarkdownRef.current.delete(revId);
          if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) return;
          const md = typeof res.snapshot?.markdown === 'string' ? res.snapshot.markdown : '';
          setMarkdownById((prev) => (prev[revId] === md ? prev : { ...prev, [revId]: md }));
        })
        .catch((err) => {
          inFlightMarkdownRef.current.delete(revId);
          if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) return;
          setErrorMessage(
            err instanceof Error ? err.message : 'Unable to load revision snapshot content.',
          );
        });
    }
  }, [councilId, diffMode, selectedSnapshot?.id, fromSnapshot?.id, toSnapshot?.id, compareToId]);

  const selectedMarkdown = selectedSnapshot
    ? (markdownById[selectedSnapshot.id] ?? selectedSnapshot.markdown)
    : undefined;
  const fromMarkdown = fromSnapshot
    ? (markdownById[fromSnapshot.id] ?? fromSnapshot.markdown)
    : undefined;
  const toMarkdown =
    compareToId === CURRENT_DRAFT_KEY
      ? currentMarkdown
      : toSnapshot
        ? (markdownById[toSnapshot.id] ?? toSnapshot.markdown)
        : currentMarkdown;

  const computedDiff = useMemo(() => {
    if (!fromSnapshot || fromMarkdown === undefined || toMarkdown === undefined) return null;
    return computeLineDiff(fromMarkdown, toMarkdown);
  }, [fromSnapshot, fromMarkdown, toMarkdown]);

  const sideBySideRows = useMemo(() => {
    if (!computedDiff || diffMode !== 'side-by-side') return [];
    return pairLinesSideBySide(computedDiff.lines);
  }, [computedDiff, diffMode]);

  const handleSaveCheckpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingCheckpoint) return;
    const targetCouncilId = councilId;
    setSavingCheckpoint(true);
    setErrorMessage(null);
    setNoticeMessage(null);
    const label = checkpointLabel.trim() || 'Named snapshot';
    try {
      const res = await councilClient.createNamedRevisionSnapshot(targetCouncilId, {
        label,
        note: checkpointNote.trim() || undefined,
        markdown: currentMarkdown,
      });
      if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) return;
      setCheckpointLabel('');
      setCheckpointNote('');
      setMarkdownById((prev) => ({ ...prev, [res.snapshot.id]: res.snapshot.markdown }));
      setRevisions((prev) => [res.snapshot, ...prev.filter((r) => r.id !== res.snapshot.id)]);
      setSelectedId(res.snapshot.id);
      setCompareFromId(res.snapshot.id);
      setNoticeMessage(`Saved snapshot "${res.snapshot.label}".`);
    } catch (err) {
      if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) return;
      setErrorMessage(err instanceof Error ? err.message : 'Unable to save named snapshot.');
    } finally {
      if (mountedRef.current && activeCouncilIdRef.current === targetCouncilId) {
        setSavingCheckpoint(false);
      }
    }
  };

  const handleRenameSnapshot = async (snap: RevisionMetaItem) => {
    const clean = editingLabelText.trim();
    if (!clean || renamingId) return;
    const targetCouncilId = councilId;
    setRenamingId(snap.id);
    setErrorMessage(null);
    setNoticeMessage(null);
    try {
      const res = await councilClient.labelRevisionSnapshot(targetCouncilId, snap.id, clean);
      if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) return;
      if (typeof res.snapshot.markdown === 'string' && res.snapshot.markdown.length > 0) {
        setMarkdownById((prev) => ({ ...prev, [snap.id]: res.snapshot.markdown }));
      }
      setRevisions((prev) => prev.map((r) => (r.id === snap.id ? res.snapshot : r)));
      setEditingLabelId(null);
      setEditingLabelText('');
      setNoticeMessage(`Renamed snapshot to "${res.snapshot.label}".`);
    } catch (err) {
      if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) return;
      setErrorMessage(err instanceof Error ? err.message : 'Unable to rename snapshot.');
    } finally {
      if (mountedRef.current && activeCouncilIdRef.current === targetCouncilId) {
        setRenamingId(null);
      }
    }
  };

  const handleRestore = async (snap: RevisionMetaItem) => {
    if (restoringId) return;
    const targetCouncilId = councilId;
    setRestoringId(snap.id);
    setErrorMessage(null);
    setNoticeMessage(null);
    try {
      const res = await councilClient.restoreRevision(targetCouncilId, snap.id);
      if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) return;
      onRestored(res.session, res.snapshot);
      await loadRevisions();
    } catch (err) {
      if (!mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) return;
      setErrorMessage(err instanceof Error ? err.message : 'Unable to restore revision.');
    } finally {
      if (mountedRef.current && activeCouncilIdRef.current === targetCouncilId) {
        setRestoringId(null);
      }
    }
  };

  const renderInlineWordHighlighted = (oldText: string, newText: string, side: 'left' | 'right') => {
    const segs = computeWordDiff(oldText, newText);
    return segs
      .filter((seg) => (side === 'left' ? seg.type !== 'add' : seg.type !== 'remove'))
      .map((seg, idx) => (
        <span
          key={idx}
          className={
            seg.type === 'remove'
              ? 'bg-signal-error/20 underline decoration-signal-error/60'
              : seg.type === 'add'
                ? 'bg-signal-done/20 underline decoration-signal-done/60'
                : ''
          }
        >
          {seg.text}
        </span>
      ));
  };

  return (
    <motion.aside
      key="revision-history-drawer"
      role="dialog"
      aria-label="Report revision history"
      data-testid="revision-history-drawer"
      initial={{ x: '100%', opacity: 0.6 }}
      animate={{ x: 0, opacity: 1 }}
      exit={{ x: '100%', opacity: 0.6 }}
      transition={COUNCIL_MOTION.springDrawer}
      className="print-hide absolute right-0 top-0 bottom-0 z-30 w-[760px] max-w-[97%] bg-elevated border-l border-hairline-strong shadow-[var(--shadow-popover)] flex flex-col"
    >
      <div className="px-5 py-3.5 border-b border-hairline bg-paper flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <History className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
          <span className="text-[13px] font-semibold text-ink truncate">
            Revision History &amp; Compare
          </span>
          <span className="font-mono text-[11px] text-ink-muted tabular-nums">
            {revisions.length} snapshot{revisions.length === 1 ? '' : 's'}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              onClose();
              requestOpenStudioFeature('writing-record');
            }}
            data-testid="revision-open-writing-record-btn"
            title="Open My Writing Record (Alt+H) for local authorship timeline & AI-use disclosure"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11.5px] font-medium text-ink-muted hover:text-ink bg-surface hover:bg-recessed border border-hairline rounded-md transition-colors"
          >
            <FingerprintLockIcon className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
            <span>Writing Record</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close revision history"
            className="p-1 text-ink-muted hover:text-ink rounded-md hover:bg-recessed transition-colors"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Save Named Snapshot form */}
      <form
        onSubmit={(e) => void handleSaveCheckpoint(e)}
        className="px-5 py-3 border-b border-hairline bg-desk/60 flex flex-wrap items-center gap-2"
      >
        <input
          type="text"
          value={checkpointLabel}
          onChange={(e) => setCheckpointLabel(e.target.value)}
          placeholder="Snapshot label (e.g., Pre-submission draft)…"
          disabled={savingCheckpoint}
          data-testid="revision-checkpoint-input"
          className="flex-1 min-w-[180px] px-3 py-1.5 text-[12px] text-ink placeholder:text-ink-faint bg-paper border border-hairline rounded-lg focus:outline-none focus:border-accent"
        />
        <input
          type="text"
          value={checkpointNote}
          onChange={(e) => setCheckpointNote(e.target.value)}
          placeholder="Optional note…"
          disabled={savingCheckpoint}
          data-testid="revision-note-input"
          className="w-44 min-w-0 px-2.5 py-1.5 text-[12px] text-ink placeholder:text-ink-faint bg-paper border border-hairline rounded-lg focus:outline-none focus:border-accent"
        />
        <motion.button
          type="submit"
          whileTap={COUNCIL_MOTION.tactileTap}
          disabled={savingCheckpoint}
          data-testid="revision-save-checkpoint-btn"
          className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-lg disabled:opacity-50 whitespace-nowrap"
        >
          {savingCheckpoint ? (
            <Loader2 className="w-3.5 h-3.5 council-spinner-step" aria-hidden="true" />
          ) : (
            <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          <span>Save Named Snapshot</span>
        </motion.button>
      </form>

      {errorMessage && (
        <ActionableErrorBanner
          error={errorMessage}
          fallbackMessage="Unable to load or restore revision history."
          handlers={{ retry: () => void loadRevisions() }}
          onDismiss={() => setErrorMessage(null)}
          className="mx-5 mt-3"
          testId="revision-history-error"
        />
      )}

      {noticeMessage && (
        <div
          role="status"
          aria-live="polite"
          className="mx-5 mt-3 rounded-lg border border-hairline bg-done-tint px-3 py-2 text-[12px] text-signal-done flex items-center justify-between gap-2"
        >
          <span>{noticeMessage}</span>
          <button
            type="button"
            onClick={() => setNoticeMessage(null)}
            aria-label="Dismiss notice"
            className="text-signal-done/80 hover:text-signal-done"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left timeline column */}
        <div className="w-60 shrink-0 border-r border-hairline bg-paper overflow-y-auto p-2.5 space-y-1">
          {loading ? (
            <div className="space-y-2 p-1" aria-label="Loading snapshots">
              {[0, 1, 2].map((idx) => (
                <div key={idx} className="rounded-xl border border-hairline bg-desk p-2.5 space-y-1.5">
                  <div className="h-2.5 w-12 rounded bg-recessed" />
                  <div className="h-3 w-3/4 rounded bg-recessed" />
                </div>
              ))}
            </div>
          ) : revisions.length === 0 ? (
            <div className="px-2 py-4 text-[12px] text-ink-muted leading-relaxed">
              No immutable snapshots recorded yet. Save a named snapshot above to anchor your manuscript.
            </div>
          ) : (
            revisions.map((snap) => {
              const active = selectedSnapshot?.id === snap.id;
              const dt = new Date(snap.createdAt);
              const timeLabel = Number.isNaN(dt.getTime())
                ? snap.createdAt
                : dt.toLocaleString(undefined, {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  });
              const isEditing = editingLabelId === snap.id;
              return (
                <div
                  key={snap.id}
                  className={`rounded-xl border transition-colors ${
                    active
                      ? 'bg-accent-tint border-accent/40 text-ink'
                      : 'bg-transparent border-transparent hover:bg-recessed text-ink-secondary'
                  }`}
                >
                  <button
                    type="button"
                    data-testid={`revision-item-${snap.id}`}
                    onClick={() => {
                      setSelectedId(snap.id);
                      setCompareFromId(snap.id);
                    }}
                    className="w-full text-left px-2.5 py-2 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono text-[10.5px] font-semibold text-accent tabular-nums">
                        Rev {snap.revision}
                      </span>
                      <span className="font-mono text-[10px] text-ink-faint tabular-nums">
                        {snap.wordCount.toLocaleString()}w
                      </span>
                    </div>
                    <div className="inline-flex items-center gap-1 max-w-full px-1.5 py-0.5 rounded bg-elevated border border-hairline text-[11px] font-medium text-ink">
                      <Tag className="w-2.5 h-2.5 text-accent shrink-0" aria-hidden="true" />
                      <span className="truncate">{snap.label}</span>
                    </div>
                    {snap.summary && (
                      <div className="text-[10.5px] text-ink-muted line-clamp-1">{snap.summary}</div>
                    )}
                    <div className="flex items-center gap-1 text-[10.5px] text-ink-muted">
                      <Clock className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">{timeLabel}</span>
                    </div>
                  </button>
                  {isEditing ? (
                    <div className="px-2.5 pb-2 flex items-center gap-1">
                      <input
                        type="text"
                        value={editingLabelText}
                        onChange={(e) => setEditingLabelText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleRenameSnapshot(snap);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditingLabelId(null);
                          }
                        }}
                        aria-label="New snapshot label"
                        className="flex-1 min-w-0 px-1.5 py-0.5 text-[11px] text-ink bg-paper border border-hairline rounded focus:outline-none focus:border-accent"
                      />
                      <button
                        type="button"
                        disabled={renamingId === snap.id || !editingLabelText.trim()}
                        aria-label="Save label"
                        onClick={() => void handleRenameSnapshot(snap)}
                        className="p-1 rounded bg-ink text-paper disabled:opacity-50"
                      >
                        <Check className="w-3 h-3" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="Cancel rename"
                        onClick={() => setEditingLabelId(null)}
                        className="p-1 rounded text-ink-muted hover:text-ink"
                      >
                        <X className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <div className="px-2.5 pb-1.5 flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingLabelId(snap.id);
                          setEditingLabelText(snap.label);
                        }}
                        aria-label={`Rename snapshot ${snap.label}`}
                        className="inline-flex items-center gap-1 text-[10px] text-ink-muted hover:text-ink"
                      >
                        <Pencil className="w-2.5 h-2.5" aria-hidden="true" />
                        <span>Label</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Right diff / compare / preview column */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden bg-desk">
          {selectedSnapshot ? (
            <>
              {/* Compare Two Revisions bar */}
              <div className="px-4 py-2.5 border-b border-hairline bg-paper space-y-2">
                <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                  <GitCompare className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                  <label className="text-ink-muted shrink-0" htmlFor="rev-compare-from">From</label>
                  <OptionSelect
                    id="rev-compare-from"
                    testId="revision-compare-from"
                    ariaLabel="Compare from revision"
                    value={fromSnapshot?.id ?? ''}
                    onChange={setCompareFromId}
                    size="xs"
                    fullWidth
                    minMenuWidth="w-56"
                    className="min-w-0 flex-1"
                    options={revisions.map((r) => ({
                      value: r.id,
                      label: `Rev ${r.revision} — ${r.label}`,
                    }))}
                  />
                  <label className="text-ink-muted shrink-0" htmlFor="rev-compare-to">To</label>
                  <OptionSelect
                    id="rev-compare-to"
                    testId="revision-compare-to"
                    ariaLabel="Compare to revision"
                    value={compareToId}
                    onChange={setCompareToId}
                    size="xs"
                    fullWidth
                    align="right"
                    minMenuWidth="w-56"
                    className="min-w-0 flex-1"
                    options={[
                      { value: CURRENT_DRAFT_KEY, label: 'Current Active Draft' },
                      ...revisions.map((r) => ({
                        value: r.id,
                        label: `Rev ${r.revision} — ${r.label}`,
                      })),
                    ]}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[11px] font-mono text-ink-muted tabular-nums">
                    {computedDiff && (
                      <>
                        <span className="text-signal-done">+{computedDiff.addedLines}</span> /{' '}
                        <span className="text-signal-error">-{computedDiff.removedLines}</span> lines ·{' '}
                        <span>{computedDiff.algorithm}</span>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <div className="inline-flex items-center p-0.5 rounded-lg bg-desk border border-hairline">
                      <button
                        type="button"
                        onClick={() => setDiffMode('unified')}
                        className={`px-2 py-0.5 text-[11px] font-medium rounded-md transition-colors ${
                          diffMode === 'unified'
                            ? 'bg-elevated text-ink shadow-xs'
                            : 'text-ink-muted hover:text-ink'
                        }`}
                      >
                        <Rows3 className="w-3 h-3 inline mr-1" aria-hidden="true" />
                        Unified
                      </button>
                      <button
                        type="button"
                        onClick={() => setDiffMode('side-by-side')}
                        data-testid="revision-mode-side-by-side"
                        className={`px-2 py-0.5 text-[11px] font-medium rounded-md transition-colors ${
                          diffMode === 'side-by-side'
                            ? 'bg-elevated text-ink shadow-xs'
                            : 'text-ink-muted hover:text-ink'
                        }`}
                      >
                        <Columns2 className="w-3 h-3 inline mr-1" aria-hidden="true" />
                        Split
                      </button>
                      <button
                        type="button"
                        onClick={() => setDiffMode('snapshot')}
                        className={`px-2 py-0.5 text-[11px] font-medium rounded-md transition-colors ${
                          diffMode === 'snapshot'
                            ? 'bg-elevated text-ink shadow-xs'
                            : 'text-ink-muted hover:text-ink'
                        }`}
                      >
                        Snapshot
                      </button>
                    </div>

                    <motion.button
                      type="button"
                      whileTap={COUNCIL_MOTION.tactileTap}
                      disabled={restoringId === selectedSnapshot.id}
                      data-testid="revision-restore-btn"
                      onClick={() => void handleRestore(selectedSnapshot)}
                      className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-medium rounded-lg disabled:opacity-50"
                    >
                      {restoringId === selectedSnapshot.id ? (
                        <Loader2 className="w-3 h-3 council-spinner-step" aria-hidden="true" />
                      ) : (
                        <RotateCcw className="w-3 h-3" aria-hidden="true" />
                      )}
                      <span>Restore</span>
                    </motion.button>
                  </div>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-3 font-mono text-[11.5px] leading-[1.6]">
                {diffMode === 'snapshot' ? (
                  selectedMarkdown === undefined ? (
                    <div className="flex items-center justify-center gap-2 py-12 text-ink-muted text-[12px]">
                      <Loader2 className="w-4 h-4 council-spinner-step" aria-hidden="true" />
                      <span>Loading snapshot content…</span>
                    </div>
                  ) : (
                    <pre className="whitespace-pre-wrap text-ink-secondary bg-paper border border-hairline rounded-xl p-4">
                      {selectedMarkdown}
                    </pre>
                  )
                ) : computedDiff === null ? (
                  <div className="flex items-center justify-center gap-2 py-12 text-ink-muted text-[12px]">
                    <Loader2 className="w-4 h-4 council-spinner-step" aria-hidden="true" />
                    <span>Loading revision diff…</span>
                  </div>
                ) : diffMode === 'side-by-side' ? (
                  <div className="rounded-xl border border-hairline bg-paper overflow-hidden divide-y divide-hairline/40">
                    {sideBySideRows.map((row, idx) => (
                      <div key={idx} className="grid grid-cols-2 divide-x divide-hairline/50">
                        <div
                          className={`px-2 py-0.5 whitespace-pre-wrap break-words flex gap-2 ${
                            row.left?.type === 'remove'
                              ? 'bg-error-tint text-signal-error'
                              : 'text-ink-secondary'
                          }`}
                        >
                          <span className="w-7 text-right text-[10px] opacity-60 tabular-nums shrink-0 select-none">
                            {row.left?.oldLineNo ?? ''}
                          </span>
                          <span className="min-w-0 flex-1">
                            {row.isModifiedPair && row.left && row.right
                              ? renderInlineWordHighlighted(row.left.text, row.right.text, 'left')
                              : (row.left?.text || ' ')}
                          </span>
                        </div>
                        <div
                          className={`px-2 py-0.5 whitespace-pre-wrap break-words flex gap-2 ${
                            row.right?.type === 'add'
                              ? 'bg-done-tint text-signal-done'
                              : 'text-ink-secondary'
                          }`}
                        >
                          <span className="w-7 text-right text-[10px] opacity-60 tabular-nums shrink-0 select-none">
                            {row.right?.newLineNo ?? ''}
                          </span>
                          <span className="min-w-0 flex-1">
                            {row.isModifiedPair && row.left && row.right
                              ? renderInlineWordHighlighted(row.left.text, row.right.text, 'right')
                              : (row.right?.text || ' ')}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-xl border border-hairline bg-paper overflow-hidden divide-y divide-hairline/40">
                    {(() => {
                      const lines = computedDiff?.lines ?? [];
                      const nodes: React.ReactNode[] = [];
                      let i = 0;
                      while (i < lines.length) {
                        const row = lines[i];
                        if (row.type === 'remove') {
                          const removes: typeof lines = [];
                          const adds: typeof lines = [];
                          while (i < lines.length && lines[i].type === 'remove') {
                            removes.push(lines[i]);
                            i += 1;
                          }
                          while (i < lines.length && lines[i].type === 'add') {
                            adds.push(lines[i]);
                            i += 1;
                          }
                          const pairCount = Math.min(removes.length, adds.length);
                          removes.forEach((rem, rIdx) => {
                            const pairedAdd = rIdx < pairCount ? adds[rIdx] : null;
                            nodes.push(
                              <div
                                key={`rem-${i}-${rIdx}`}
                                className="px-3 py-0.5 whitespace-pre-wrap break-words flex gap-2 bg-error-tint text-signal-error"
                              >
                                <span className="w-7 text-right text-[10px] opacity-55 tabular-nums shrink-0 select-none">
                                  {rem.oldLineNo ?? ''}
                                </span>
                                <span className="w-7 text-right text-[10px] opacity-55 tabular-nums shrink-0 select-none">
                                  {rem.newLineNo ?? ''}
                                </span>
                                <span className="select-none opacity-65 w-3 shrink-0">-</span>
                                <span className="min-w-0 flex-1">
                                  {pairedAdd
                                    ? renderInlineWordHighlighted(rem.text, pairedAdd.text, 'left')
                                    : (rem.text || ' ')}
                                </span>
                              </div>,
                            );
                          });
                          adds.forEach((add, aIdx) => {
                            const pairedRem = aIdx < pairCount ? removes[aIdx] : null;
                            nodes.push(
                              <div
                                key={`add-${i}-${aIdx}`}
                                className="px-3 py-0.5 whitespace-pre-wrap break-words flex gap-2 bg-done-tint text-signal-done"
                              >
                                <span className="w-7 text-right text-[10px] opacity-55 tabular-nums shrink-0 select-none">
                                  {add.oldLineNo ?? ''}
                                </span>
                                <span className="w-7 text-right text-[10px] opacity-55 tabular-nums shrink-0 select-none">
                                  {add.newLineNo ?? ''}
                                </span>
                                <span className="select-none opacity-65 w-3 shrink-0">+</span>
                                <span className="min-w-0 flex-1">
                                  {pairedRem
                                    ? renderInlineWordHighlighted(pairedRem.text, add.text, 'right')
                                    : (add.text || ' ')}
                                </span>
                              </div>,
                            );
                          });
                          continue;
                        }
                        nodes.push(
                          <div
                            key={`ctx-${i}`}
                            className={`px-3 py-0.5 whitespace-pre-wrap break-words flex gap-2 ${
                              row.type === 'add'
                                ? 'bg-done-tint text-signal-done'
                                : 'text-ink-secondary'
                            }`}
                          >
                            <span className="w-7 text-right text-[10px] opacity-55 tabular-nums shrink-0 select-none">
                              {row.oldLineNo ?? ''}
                            </span>
                            <span className="w-7 text-right text-[10px] opacity-55 tabular-nums shrink-0 select-none">
                              {row.newLineNo ?? ''}
                            </span>
                            <span className="select-none opacity-65 w-3 shrink-0">
                              {row.type === 'add' ? '+' : ' '}
                            </span>
                            <span className="min-w-0 flex-1">{row.text || ' '}</span>
                          </div>,
                        );
                        i += 1;
                      }
                      return nodes;
                    })()}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center p-6 text-[12.5px] text-ink-muted">
              Select a snapshot to compare against another revision or your active draft.
            </div>
          )}
        </div>
      </div>
    </motion.aside>
  );
});
