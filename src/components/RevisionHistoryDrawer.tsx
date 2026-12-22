import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  BookmarkPlus,
  Clock,
  GitCompare,
  History,
  Loader2,
  RotateCcw,
  X,
} from 'lucide-react';
import type { CouncilSession, ReportRevisionSnapshot } from '../council/types';
import { councilClient } from '../council/client';
import { COUNCIL_MOTION } from '../design/motion';

interface LineDiffRow {
  type: 'equal' | 'add' | 'remove';
  text: string;
}

function computeLineDiff(baseText: string, currentText: string): LineDiffRow[] {
  const a = baseText.replace(/\r\n/g, '\n').split('\n');
  const b = currentText.replace(/\r\n/g, '\n').split('\n');

  if (a.length * b.length > 200_000) {
    return [
      ...a.map((text): LineDiffRow => ({ type: 'remove', text })),
      ...b.map((text): LineDiffRow => ({ type: 'add', text })),
    ];
  }

  const m = a.length;
  const n = b.length;
  const dp = new Uint16Array((m + 1) * (n + 1));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i * (n + 1) + j] = dp[(i + 1) * (n + 1) + (j + 1)] + 1;
      } else {
        const down = dp[(i + 1) * (n + 1) + j];
        const right = dp[i * (n + 1) + (j + 1)];
        dp[i * (n + 1) + j] = down >= right ? down : right;
      }
    }
  }

  const rows: LineDiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      rows.push({ type: 'equal', text: a[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * (n + 1) + j] >= dp[i * (n + 1) + (j + 1)]) {
      rows.push({ type: 'remove', text: a[i] });
      i++;
    } else {
      rows.push({ type: 'add', text: b[j] });
      j++;
    }
  }
  while (i < m) rows.push({ type: 'remove', text: a[i++] });
  while (j < n) rows.push({ type: 'add', text: b[j++] });
  return rows;
}

interface RevisionHistoryDrawerProps {
  councilId: string;
  currentMarkdown: string;
  onClose: () => void;
  onRestored: (session: CouncilSession, snapshot: ReportRevisionSnapshot) => void;
}

export const RevisionHistoryDrawer = memo(function RevisionHistoryDrawer({
  councilId,
  currentMarkdown,
  onClose,
  onRestored,
}: RevisionHistoryDrawerProps) {
  const [revisions, setRevisions] = useState<ReportRevisionSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checkpointLabel, setCheckpointLabel] = useState('');
  const [savingCheckpoint, setSavingCheckpoint] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [diffMode, setDiffMode] = useState<'diff' | 'snapshot'>('diff');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadSeqRef = useRef(0);

  const loadRevisions = async (resetSelection = false) => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setErrorMessage(null);
    if (resetSelection) {
      setSelectedId(null);
    }
    try {
      const res = await councilClient.listRevisions(councilId);
      if (seq !== loadSeqRef.current) return;
      const list = Array.isArray(res.revisions) ? res.revisions : [];
      setRevisions(list);
      setSelectedId((prev) => {
        if (!resetSelection && prev && list.some((r) => r.id === prev)) return prev;
        return list.length > 0 ? list[0].id : null;
      });
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setErrorMessage(err instanceof Error ? err.message : 'Unable to load revision history.');
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    void loadRevisions(true);
    return () => {
      loadSeqRef.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [councilId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const selectedSnapshot = useMemo(
    () => revisions.find((r) => r.id === selectedId) ?? revisions[0] ?? null,
    [revisions, selectedId],
  );

  const diffRows = useMemo(() => {
    if (!selectedSnapshot) return [];
    return computeLineDiff(selectedSnapshot.markdown, currentMarkdown);
  }, [selectedSnapshot, currentMarkdown]);

  const diffCounts = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const r of diffRows) {
      if (r.type === 'add') added++;
      else if (r.type === 'remove') removed++;
    }
    return { added, removed };
  }, [diffRows]);

  const handleSaveCheckpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingCheckpoint) return;
    const seq = loadSeqRef.current;
    const targetCouncilId = councilId;
    setSavingCheckpoint(true);
    setErrorMessage(null);
    try {
      const res = await councilClient.createRevisionCheckpoint(targetCouncilId, {
        label: checkpointLabel.trim() || 'Manual checkpoint',
        author: 'researcher',
        markdown: currentMarkdown,
      });
      if (seq !== loadSeqRef.current) return;
      setCheckpointLabel('');
      setRevisions((prev) => [res.snapshot, ...prev.filter((r) => r.id !== res.snapshot.id)]);
      setSelectedId(res.snapshot.id);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setErrorMessage(err instanceof Error ? err.message : 'Unable to save checkpoint.');
    } finally {
      if (seq === loadSeqRef.current) {
        setSavingCheckpoint(false);
      }
    }
  };

  const handleRestore = async (snap: ReportRevisionSnapshot) => {
    if (restoringId) return;
    const seq = loadSeqRef.current;
    const targetCouncilId = councilId;
    setRestoringId(snap.id);
    setErrorMessage(null);
    try {
      const res = await councilClient.restoreRevision(targetCouncilId, snap.id);
      if (seq !== loadSeqRef.current) return;
      onRestored(res.session, res.snapshot);
      await loadRevisions();
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setErrorMessage(err instanceof Error ? err.message : 'Unable to restore revision.');
    } finally {
      if (seq === loadSeqRef.current) {
        setRestoringId(null);
      }
    }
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
      className="print-hide absolute right-0 top-0 bottom-0 z-30 w-[680px] max-w-[96%] bg-elevated border-l border-hairline-strong shadow-[var(--shadow-popover)] flex flex-col"
    >
      <div className="px-5 py-3.5 border-b border-hairline bg-paper flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <History className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
          <span className="text-[13px] font-semibold text-ink truncate">
            Revision History &amp; Diffs
          </span>
          <span className="font-mono text-[11px] text-ink-muted tabular-nums">
            {revisions.length} snapshot{revisions.length === 1 ? '' : 's'}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close revision history"
          className="p-1 text-ink-muted hover:text-ink rounded-md hover:bg-recessed transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <form
        onSubmit={handleSaveCheckpoint}
        className="px-5 py-3 border-b border-hairline bg-desk/60 flex items-center gap-2"
      >
        <input
          type="text"
          value={checkpointLabel}
          onChange={(e) => setCheckpointLabel(e.target.value)}
          placeholder="Checkpoint label (e.g., Pre-STORM submission draft)…"
          disabled={savingCheckpoint}
          data-testid="revision-checkpoint-input"
          className="flex-1 min-w-0 px-3 py-1.5 text-[12px] text-ink placeholder:text-ink-faint bg-paper border border-hairline rounded-lg focus:outline-none focus:border-accent"
        />
        <motion.button
          type="submit"
          whileTap={COUNCIL_MOTION.tactileTap}
          disabled={savingCheckpoint}
          data-testid="revision-save-checkpoint-btn"
          className="btn-ink inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-lg disabled:opacity-50 whitespace-nowrap"
        >
          {savingCheckpoint ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          <span>Save Checkpoint</span>
        </motion.button>
      </form>

      {errorMessage && (
        <div
          role="alert"
          className="mx-5 mt-3 rounded-lg border border-error-border bg-error-tint px-3 py-2 text-[12px] text-signal-error"
        >
          {errorMessage}
        </div>
      )}

      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left timeline column */}
        <div className="w-56 shrink-0 border-r border-hairline bg-paper overflow-y-auto p-2.5 space-y-1">
          {loading ? (
            <div className="flex items-center gap-2 px-2 py-4 text-[12px] text-ink-muted">
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              Loading snapshots…
            </div>
          ) : revisions.length === 0 ? (
            <div className="px-2 py-4 text-[12px] text-ink-muted leading-relaxed">
              No immutable snapshots recorded yet. Save a checkpoint above to anchor your current manuscript.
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
              return (
                <button
                  key={snap.id}
                  type="button"
                  data-testid={`revision-item-${snap.id}`}
                  onClick={() => setSelectedId(snap.id)}
                  className={`w-full text-left px-2.5 py-2 rounded-xl border transition-colors space-y-0.5 ${
                    active
                      ? 'bg-accent-tint border-accent/40 text-ink'
                      : 'bg-transparent border-transparent hover:bg-recessed text-ink-secondary'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-mono text-[10.5px] font-semibold text-accent tabular-nums">
                      Rev {snap.revision}
                    </span>
                    <span className="font-mono text-[10px] text-ink-faint tabular-nums">
                      {snap.wordCount.toLocaleString()}w
                    </span>
                  </div>
                  <div className="text-[12px] font-medium text-ink line-clamp-1">
                    {snap.label}
                  </div>
                  <div className="flex items-center gap-1 text-[10.5px] text-ink-muted">
                    <Clock className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{timeLabel}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Right diff / preview column */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden bg-desk">
          {selectedSnapshot ? (
            <>
              <div className="px-4 py-2.5 border-b border-hairline bg-paper flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold text-ink truncate">
                    {selectedSnapshot.label}
                  </div>
                  <div className="text-[11px] font-mono text-ink-muted tabular-nums">
                    By {selectedSnapshot.author} ·{' '}
                    <span className="text-signal-done">+{diffCounts.added}</span> /{' '}
                    <span className="text-signal-error">-{diffCounts.removed}</span> lines vs current draft
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <div className="inline-flex items-center p-0.5 rounded-lg bg-desk border border-hairline">
                    <button
                      type="button"
                      onClick={() => setDiffMode('diff')}
                      className={`px-2 py-0.5 text-[11px] font-medium rounded-md transition-colors ${
                        diffMode === 'diff'
                          ? 'bg-elevated text-ink shadow-xs'
                          : 'text-ink-muted hover:text-ink'
                      }`}
                    >
                      <GitCompare className="w-3 h-3 inline mr-1" aria-hidden="true" />
                      Diff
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
                    className="btn-ink inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-medium rounded-lg disabled:opacity-50"
                  >
                    {restoringId === selectedSnapshot.id ? (
                      <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                    ) : (
                      <RotateCcw className="w-3 h-3" aria-hidden="true" />
                    )}
                    <span>Restore</span>
                  </motion.button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-3 font-mono text-[11.5px] leading-[1.65]">
                {diffMode === 'snapshot' ? (
                  <pre className="whitespace-pre-wrap text-ink-secondary bg-paper border border-hairline rounded-xl p-4">
                    {selectedSnapshot.markdown}
                  </pre>
                ) : (
                  <div className="rounded-xl border border-hairline bg-paper overflow-hidden divide-y divide-hairline/40">
                    {diffRows.map((row, idx) => (
                      <div
                        key={idx}
                        className={`px-3 py-0.5 whitespace-pre-wrap break-words flex gap-2 ${
                          row.type === 'add'
                            ? 'bg-done-tint text-signal-done'
                            : row.type === 'remove'
                              ? 'bg-error-tint text-signal-error'
                              : 'text-ink-secondary'
                        }`}
                      >
                        <span className="select-none opacity-65 w-3 shrink-0">
                          {row.type === 'add' ? '+' : row.type === 'remove' ? '-' : ' '}
                        </span>
                        <span className="min-w-0 flex-1">{row.text || ' '}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center p-6 text-[12.5px] text-ink-muted">
              Select a snapshot to compare against your active draft.
            </div>
          )}
        </div>
      </div>
    </motion.aside>
  );
});
