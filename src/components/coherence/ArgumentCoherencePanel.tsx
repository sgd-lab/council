import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  EyeOff,
  Navigation,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  X,
} from 'lucide-react';
import { councilClient } from '../../council/client';
import {
  COHERENCE_ISSUE_KINDS,
  COHERENCE_ISSUE_KIND_META,
  type ArgumentNode,
  type CoherenceIssue,
  type CoherenceIssueKind,
  type CoherenceIssueStatus,
  type CoherenceProgressEvent,
  type CoherenceRunRecord,
} from '../../council/coherenceTypes';
import type { ProjectWithChaptersRecord } from '../../council/types';
import { BooksMethodIcon, ChecklistIcon, TopologyStarIcon } from '../icons';
import {
  PROJECTS_CHANGED_EVENT,
  notifyProjectsChanged,
  type StudioFeatureComponentProps,
} from '../studio/featurePanelRegistry';
import { OptionSelect } from '../ui';
import { CoherenceFlowGraph } from './CoherenceFlowGraph';
import { requestJumpToChapterParagraph } from './coherenceJumpBus';
import { CoherenceTraceMatrix } from './CoherenceTraceMatrix';

type CoherenceViewTab = 'matrix' | 'graph' | 'issues';
type IssueKindFilter = 'all' | CoherenceIssueKind;
type IssueStatusFilter = 'open' | 'all' | 'resolved' | 'ignored';

function severityBadgeClass(severity: CoherenceIssue['severity']): string {
  switch (severity) {
    case 'high':
      return 'bg-error-tint text-[var(--color-error,#b91c1c)] border-[var(--color-error,#dc2626)]/35';
    case 'medium':
      return 'bg-warn-tint text-[var(--color-warn,#b45309)] border-[var(--color-warn,#d97706)]/35';
    case 'low':
      return 'bg-desk text-ink-muted border-hairline';
  }
}

export default function ArgumentCoherencePanel({
  session,
  onClose,
  onSelectSession,
  onShowToast,
}: StudioFeatureComponentProps) {
  const [projects, setProjects] = useState<ProjectWithChaptersRecord[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [loadingProjects, setLoadingProjects] = useState<boolean>(true);
  const [creatingProject, setCreatingProject] = useState<boolean>(false);

  const [run, setRun] = useState<CoherenceRunRecord | null>(null);
  const [stale, setStale] = useState<boolean>(false);
  const [loadingRun, setLoadingRun] = useState<boolean>(false);

  const [analyzing, setAnalyzing] = useState<boolean>(false);
  const [progress, setProgress] = useState<CoherenceProgressEvent | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<CoherenceViewTab>('matrix');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [issueKindFilter, setIssueKindFilter] = useState<IssueKindFilter>('all');
  const [issueStatusFilter, setIssueStatusFilter] = useState<IssueStatusFilter>('open');
  const [updatingIssueId, setUpdatingIssueId] = useState<string | null>(null);

  const analyzeAbortRef = useRef<AbortController | null>(null);
  const projectsAbortRef = useRef<AbortController | null>(null);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  );

  // Load projects and auto-select the one containing the active session
  const loadProjects = useCallback(
    async (signal?: AbortSignal) => {
      setLoadingProjects(true);
      try {
        const res = await councilClient.listProjects(undefined, signal);
        const list = res.projects ?? [];
        setProjects(list);
        setSelectedProjectId((prev) => {
          if (prev && list.some((p) => p.id === prev)) return prev;
          const matching = list.find((p) =>
            p.chapters.some((ch) => ch.sessionId === session.id),
          );
          if (matching) return matching.id;
          return list[0]?.id ?? '';
        });
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to load projects.');
        }
      } finally {
        if (!signal?.aborted) {
          setLoadingProjects(false);
        }
      }
    },
    [session.id],
  );

  useEffect(() => {
    const runLoad = () => {
      projectsAbortRef.current?.abort();
      const controller = new AbortController();
      projectsAbortRef.current = controller;
      void loadProjects(controller.signal);
    };
    runLoad();

    const onProjectsChanged = () => {
      runLoad();
    };
    window.addEventListener(PROJECTS_CHANGED_EVENT, onProjectsChanged);
    return () => {
      projectsAbortRef.current?.abort();
      window.removeEventListener(PROJECTS_CHANGED_EVENT, onProjectsChanged);
    };
  }, [loadProjects]);

  // Load latest saved coherence run whenever selectedProjectId changes
  useEffect(() => {
    analyzeAbortRef.current?.abort();
    analyzeAbortRef.current = null;
    setAnalyzing(false);
    setProgress(null);
    setRun(null);
    setStale(false);
    if (!selectedProjectId) {
      setLoadingRun(false);
      return;
    }
    const controller = new AbortController();
    setLoadingRun(true);
    setErrorMsg(null);
    councilClient
      .getLatestCoherenceRun(selectedProjectId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setRun(res.run);
        setStale(res.stale);
      })
      .catch((err) => {
        if ((err as Error)?.name === 'AbortError') return;
        setErrorMsg(err instanceof Error ? err.message : 'Unable to load coherence run.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingRun(false);
      });

    return () => {
      controller.abort();
    };
  }, [selectedProjectId]);

  // Abort active SSE analysis on unmount
  useEffect(() => {
    return () => {
      analyzeAbortRef.current?.abort();
    };
  }, []);

  // Escape key closes drawer
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleCreateProjectFromCurrentSession = useCallback(async () => {
    setCreatingProject(true);
    setErrorMsg(null);
    try {
      const title = session.title?.trim() || 'Multi-Chapter Manuscript';
      const created = await councilClient.createProject({
        title,
        kind: 'thesis',
        chapters: [
          {
            title: `Chapter 1: ${title}`,
            sessionId: session.id,
          },
        ],
      });
      notifyProjectsChanged(created.project.id);
      setProjects((prev) => [created.project, ...prev]);
      setSelectedProjectId(created.project.id);
      onShowToast?.(`Created project "${created.project.title}" with current chapter.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to create project.');
    } finally {
      setCreatingProject(false);
    }
  }, [session.id, session.title, onShowToast]);

  const handleAnalyze = useCallback(
    async (bypassCache = false) => {
      if (!selectedProjectId) return;
      analyzeAbortRef.current?.abort();
      const controller = new AbortController();
      analyzeAbortRef.current = controller;

      setAnalyzing(true);
      setErrorMsg(null);
      setProgress({
        stage: 'loading',
        percent: 4,
        message: 'Starting multi-chapter coherence analysis…',
      });

      try {
        const result = await councilClient.streamCoherenceAnalysis(
          selectedProjectId,
          { bypassCache },
          {
            onProgress: (evt) => {
              if (!controller.signal.aborted) {
                setProgress(evt);
              }
            },
            onDone: (finalRun) => {
              if (!controller.signal.aborted) {
                setRun(finalRun);
                setStale(false);
              }
            },
            onError: (err, aborted) => {
              if (!aborted && !controller.signal.aborted) {
                setErrorMsg(err.message);
              }
            },
          },
          controller.signal,
        );
        if (!controller.signal.aborted) {
          setRun(result);
          setStale(false);
          const openCount = result.issues.filter((i) => i.status === 'open').length;
          onShowToast?.(
            `Coherence analysis complete: ${result.graph.nodes.length} nodes, ${openCount} open ${
              openCount === 1 ? 'issue' : 'issues'
            }.`,
          );
        }
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError' && !controller.signal.aborted) {
          setErrorMsg(err instanceof Error ? err.message : 'Coherence analysis failed.');
        }
      } finally {
        if (analyzeAbortRef.current === controller) {
          analyzeAbortRef.current = null;
          setAnalyzing(false);
        }
      }
    },
    [selectedProjectId, onShowToast],
  );

  const handleCancelAnalysis = useCallback(() => {
    analyzeAbortRef.current?.abort();
    analyzeAbortRef.current = null;
    setAnalyzing(false);
    setProgress(null);
  }, []);

  const jumpToChapterAndParagraph = useCallback(
    (target: {
      sessionId?: string;
      sectionHeading?: string;
      excerpt?: string;
      charOffset?: number;
      chapterTitle?: string;
    }) => {
      if (!target.sessionId) return;
      requestJumpToChapterParagraph({
        sessionId: target.sessionId,
        sectionHeading: target.sectionHeading,
        excerpt: target.excerpt,
        charOffset: target.charOffset,
        chapterTitle: target.chapterTitle,
      });
      if (target.sessionId !== session.id) {
        onSelectSession?.(target.sessionId);
        onShowToast?.(
          `Jumped to "${target.chapterTitle || 'Chapter'}" · ${target.sectionHeading || 'Section'}`,
        );
      } else {
        onShowToast?.(`Scrolled to "${target.sectionHeading || 'target passage'}"`);
      }
    },
    [session.id, onSelectSession, onShowToast],
  );

  const handleJumpToNode = useCallback(
    (node: ArgumentNode) => {
      setSelectedNodeId(node.id);
      jumpToChapterAndParagraph({
        sessionId: node.sessionId,
        sectionHeading: node.sectionHeading,
        excerpt: node.text,
        charOffset: node.charOffset,
        chapterTitle: node.chapterTitle,
      });
    },
    [jumpToChapterAndParagraph],
  );

  const handleUpdateIssueStatus = useCallback(
    async (issue: CoherenceIssue, nextStatus: CoherenceIssueStatus) => {
      if (!run) return;
      setUpdatingIssueId(issue.id);
      setErrorMsg(null);
      try {
        const res = await councilClient.updateCoherenceIssue(run.id, issue.id, {
          status: nextStatus,
        });
        setRun(res.run);
        onShowToast?.(
          nextStatus === 'resolved'
            ? 'Marked coherence issue as resolved.'
            : nextStatus === 'ignored'
              ? 'Ignored coherence issue.'
              : 'Reopened coherence issue.',
        );
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to update issue status.');
      } finally {
        setUpdatingIssueId(null);
      }
    },
    [run, onShowToast],
  );

  const issueCounts = useMemo(() => {
    const issues = run?.issues ?? [];
    const open = issues.filter((i) => i.status === 'open').length;
    const resolved = issues.filter((i) => i.status === 'resolved').length;
    const ignored = issues.filter((i) => i.status === 'ignored').length;
    const byKind: Record<CoherenceIssueKind, number> = {
      orphan_aim: 0,
      unsupported_conclusion: 0,
      claim_inflation: 0,
      sample_size_drift: 0,
      term_drift: 0,
    };
    for (const issue of issues) {
      if (issueStatusFilter === 'all' || issue.status === issueStatusFilter) {
        byKind[issue.kind] += 1;
      }
    }
    return { total: issues.length, open, resolved, ignored, byKind };
  }, [run?.issues, issueStatusFilter]);

  const filteredIssues = useMemo(() => {
    const issues = run?.issues ?? [];
    return issues.filter((issue) => {
      if (issueStatusFilter !== 'all' && issue.status !== issueStatusFilter) return false;
      if (issueKindFilter !== 'all' && issue.kind !== issueKindFilter) return false;
      return true;
    });
  }, [run?.issues, issueKindFilter, issueStatusFilter]);

  return (
    <aside
      role="dialog"
      aria-label="Multi-Chapter Argument Coherence"
      data-testid="argument-coherence-panel"
      className="absolute inset-y-0 right-0 w-[min(1040px,100%)] max-w-full min-w-0 h-full border-l border-hairline bg-surface shadow-[var(--shadow-popover)] flex flex-col z-30"
    >
      {/* Header */}
      <header className="px-4 py-3 border-b border-hairline bg-surface flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-md bg-desk border border-hairline flex items-center justify-center shrink-0">
            <TopologyStarIcon className="w-4 h-4 text-ink" aria-hidden />
          </div>
          <div className="min-w-0">
            <h2 className="text-[13.5px] font-semibold text-ink tracking-[-0.01em] truncate">
              Does My Argument Hold Together?
            </h2>
            <p className="text-[11px] text-ink-muted truncate">
              Multi-chapter traceability, claim-inflation audit, and sample/term drift checks
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {projects.length > 0 && (
            <OptionSelect
              ariaLabel="Select multi-chapter project"
              value={selectedProjectId}
              onChange={setSelectedProjectId}
              disabled={analyzing}
              options={projects.map((p) => ({
                value: p.id,
                label: p.title,
                meta: `${p.chapters.length} ch.`,
              }))}
              align="right"
              size="xs"
              minMenuWidth="w-[260px]"
              className="max-w-[240px] bg-desk"
            />
          )}

          {analyzing ? (
            <button
              type="button"
              onClick={handleCancelAnalysis}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12px] font-medium bg-error-tint text-[var(--color-error,#b91c1c)] border border-[var(--color-error,#dc2626)]/40 hover:opacity-90 cursor-pointer"
            >
              <Square className="w-3 h-3 fill-current" aria-hidden />
              Cancel
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleAnalyze(false)}
              disabled={!selectedProject || selectedProject.chapters.length === 0}
              data-testid="coherence-analyze-btn"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12px] font-medium bg-ink text-surface hover:opacity-90 disabled:opacity-40 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden />
              {run ? 'Re-analyze' : 'Analyze Coherence'}
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Argument Coherence panel"
            className="p-1.5 rounded-md text-ink-muted hover:text-ink hover:bg-desk transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden />
          </button>
        </div>
      </header>

      {/* SSE Progress Bar */}
      {analyzing && progress && (
        <div className="px-4 py-2 border-b border-hairline bg-desk/60 flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-[11.5px]">
            <span className="text-ink font-medium truncate">{progress.message}</span>
            <span className="text-ink-muted tabular-nums shrink-0 ml-2">
              {Math.max(0, Math.min(100, progress.percent))}%
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-hairline/60 overflow-hidden">
            <div
              className="h-full bg-ink transition-[width] duration-200"
              style={{ width: `${Math.max(4, Math.min(100, progress.percent))}%` }}
            />
          </div>
        </div>
      )}

      {/* Error banner */}
      {errorMsg && (
        <div className="px-4 py-2 border-b border-[var(--color-error,#dc2626)]/30 bg-error-tint text-[12px] text-[var(--color-error,#b91c1c)] flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden />
            {errorMsg}
          </span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-[11px] underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Stale warning strip */}
      {stale && !analyzing && run && (
        <div className="px-4 py-1.5 border-b border-hairline bg-warn-tint/60 text-[11.5px] text-ink flex items-center justify-between gap-2">
          <span>
            One or more chapter drafts changed since this coherence check. Unchanged chapters will reuse cached nodes.
          </span>
          <button
            type="button"
            onClick={() => void handleAnalyze(false)}
            className="text-[11.5px] font-medium underline shrink-0 cursor-pointer"
          >
            Update now
          </button>
        </div>
      )}

      {/* Empty state: no multi-chapter projects yet */}
      {!loadingProjects && projects.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
          <div className="w-11 h-11 rounded-xl bg-desk border border-hairline flex items-center justify-center mb-3">
            <BooksMethodIcon className="w-5 h-5 text-ink" aria-hidden />
          </div>
          <h3 className="text-[14px] font-semibold text-ink">
            Link chapters into a multi-chapter project
          </h3>
          <p className="text-[12px] text-ink-muted mt-1.5 max-w-md leading-relaxed">
            Argument Coherence traces Aims, Methods, Results, and Conclusions across chapters to flag orphan aims, claim inflation, sample-size drift, and shifting terminology.
          </p>
          <button
            type="button"
            onClick={() => void handleCreateProjectFromCurrentSession()}
            disabled={creatingProject}
            className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-[12px] font-medium bg-ink text-surface hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden />
            {creatingProject ? 'Creating project…' : 'Create Project From Current Manuscript'}
          </button>
        </div>
      ) : (
        <>
          {/* Summary metrics & view tabs */}
          <div className="px-4 py-2 border-b border-hairline bg-surface flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-1" role="tablist" aria-label="Coherence views">
              {(
                [
                  { id: 'matrix', label: 'Traceability Matrix' },
                  { id: 'graph', label: 'Argument Flow Graph' },
                  {
                    id: 'issues',
                    label: `Issues (${issueCounts.open})`,
                  },
                ] as const
              ).map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`coherence-tab-${tab.id}`}
                    onClick={() => setActiveTab(tab.id)}
                    className={`px-3 py-1.5 rounded-md text-[12px] font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-ink text-surface'
                        : 'text-ink-muted hover:text-ink hover:bg-desk'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {run && (
              <div className="flex items-center gap-3 text-[11px] text-ink-muted tabular-nums flex-wrap">
                <span>
                  <strong className="text-ink font-semibold">
                    {run.chapters.length || selectedProject?.chapters.length || 0}
                  </strong>{' '}
                  chapters
                  {run.stats && run.stats.cachedChapters > 0
                    ? ` (${run.stats.cachedChapters} cached)`
                    : ''}
                </span>
                <span>·</span>
                <span>
                  <strong className="text-ink font-semibold">{run.graph.nodes.length}</strong> nodes ·{' '}
                  <strong className="text-ink font-semibold">{run.graph.edges.length}</strong> links
                </span>
                <span>·</span>
                <span>
                  <strong
                    className={
                      issueCounts.open > 0
                        ? 'text-[var(--color-error,#b91c1c)] font-semibold'
                        : 'text-ink font-semibold'
                    }
                  >
                    {issueCounts.open} open
                  </strong>
                  {issueCounts.resolved > 0 ? ` · ${issueCounts.resolved} resolved` : ''}
                </span>
              </div>
            )}
          </div>

          {/* Main Workspace Body */}
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {loadingRun && !run ? (
              <div className="flex-1 flex items-center justify-center text-[12.5px] text-ink-muted">
                Loading saved coherence graph…
              </div>
            ) : !run ? (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
                <div className="w-11 h-11 rounded-xl bg-desk border border-hairline flex items-center justify-center mb-3">
                  <TopologyStarIcon className="w-5 h-5 text-ink" aria-hidden />
                </div>
                <h3 className="text-[14px] font-semibold text-ink">
                  Ready to check &ldquo;{selectedProject?.title}&rdquo;
                </h3>
                <p className="text-[12px] text-ink-muted mt-1.5 max-w-md leading-relaxed">
                  Analyze {selectedProject?.chapters.length ?? 0}{' '}
                  {selectedProject?.chapters.length === 1 ? 'chapter' : 'chapters'} to build the Aim → Method → Result → Conclusion graph and detect orphan aims, claim inflation, sample-size drift, and terminology drift.
                </p>
                <button
                  type="button"
                  onClick={() => void handleAnalyze(false)}
                  disabled={analyzing || !selectedProject?.chapters.length}
                  className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-[12px] font-medium bg-ink text-surface hover:opacity-90 disabled:opacity-40 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden />
                  Analyze Coherence
                </button>
              </div>
            ) : activeTab === 'matrix' ? (
              <CoherenceTraceMatrix
                nodes={run.graph.nodes}
                edges={run.graph.edges}
                issues={run.issues}
                chapters={run.chapters}
                selectedNodeId={selectedNodeId}
                onJumpToNode={handleJumpToNode}
              />
            ) : activeTab === 'graph' ? (
              <CoherenceFlowGraph
                nodes={run.graph.nodes}
                edges={run.graph.edges}
                issues={run.issues}
                selectedNodeId={selectedNodeId}
                onJumpToNode={handleJumpToNode}
              />
            ) : (
              /* Filterable Issues Drawer View */
              <div className="flex flex-col h-full min-h-0" data-testid="coherence-issues-view">
                {/* Filter bar */}
                <div className="px-4 py-2.5 border-b border-hairline bg-desk/50 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => setIssueKindFilter('all')}
                        data-testid="coherence-filter-all"
                        className={`px-2.5 py-1 rounded text-[11px] font-medium border transition-colors cursor-pointer ${
                          issueKindFilter === 'all'
                            ? 'bg-ink text-surface border-ink'
                            : 'bg-surface text-ink-muted border-hairline hover:text-ink'
                        }`}
                      >
                        All ({issueStatusFilter === 'all' ? issueCounts.total : issueCounts[issueStatusFilter]})
                      </button>
                      {COHERENCE_ISSUE_KINDS.map((kind) => {
                        const count = issueCounts.byKind[kind];
                        const active = issueKindFilter === kind;
                        return (
                          <button
                            key={kind}
                            type="button"
                            onClick={() => setIssueKindFilter(kind)}
                            data-testid={`coherence-filter-${kind}`}
                            className={`px-2.5 py-1 rounded text-[11px] font-medium border transition-colors cursor-pointer tabular-nums ${
                              active
                                ? 'bg-ink text-surface border-ink'
                                : 'bg-surface text-ink-muted border-hairline hover:text-ink'
                            }`}
                          >
                            {COHERENCE_ISSUE_KIND_META[kind].label} ({count})
                          </button>
                        );
                      })}
                    </div>

                    <OptionSelect<IssueStatusFilter>
                      ariaLabel="Filter issues by status"
                      value={issueStatusFilter}
                      onChange={setIssueStatusFilter}
                      options={[
                        { value: 'open', label: 'Open', meta: `${issueCounts.open}` },
                        { value: 'all', label: 'All statuses', meta: `${issueCounts.total}` },
                        { value: 'resolved', label: 'Resolved', meta: `${issueCounts.resolved}` },
                        { value: 'ignored', label: 'Ignored', meta: `${issueCounts.ignored}` },
                      ]}
                      align="right"
                      size="xs"
                      minMenuWidth="w-[180px]"
                      className="bg-surface"
                    />
                  </div>
                </div>

                {/* Issue cards list */}
                <div className="flex-1 overflow-auto p-4 flex flex-col gap-3">
                  {filteredIssues.length === 0 ? (
                    <div className="h-48 rounded-lg border border-dashed border-hairline flex flex-col items-center justify-center text-center px-6">
                      <ChecklistIcon className="w-5 h-5 text-ink-muted mb-2" aria-hidden />
                      <p className="text-[13px] font-medium text-ink">
                        No matching coherence issues.
                      </p>
                      <p className="text-[11.5px] text-ink-muted mt-1">
                        {issueStatusFilter === 'open'
                          ? 'All flagged issues in this category are resolved or none were detected.'
                          : 'Switch filter tabs to inspect other issue categories.'}
                      </p>
                    </div>
                  ) : (
                    filteredIssues.map((issue) => {
                      const isBusy = updatingIssueId === issue.id;
                      return (
                        <article
                          key={issue.id}
                          data-testid={`coherence-issue-${issue.kind}`}
                          className={`rounded-lg border p-3.5 flex flex-col gap-2.5 transition-colors ${
                            issue.status === 'open'
                              ? 'border-hairline bg-surface'
                              : 'border-hairline/70 bg-desk/45 opacity-85'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-3 flex-wrap">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded text-[10.5px] font-semibold uppercase tracking-[0.04em] border ${severityBadgeClass(
                                  issue.severity,
                                )}`}
                              >
                                {issue.severity}
                              </span>
                              <span className="inline-flex items-center px-2 py-0.5 rounded text-[10.5px] font-medium bg-desk text-ink border border-hairline">
                                {COHERENCE_ISSUE_KIND_META[issue.kind].shortLabel}
                              </span>
                              {issue.status !== 'open' && (
                                <span className="inline-flex items-center px-2 py-0.5 rounded text-[10.5px] font-medium bg-done-tint text-ink border border-hairline capitalize">
                                  {issue.status}
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5">
                              {issue.status === 'open' ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleUpdateIssueStatus(issue, 'resolved')}
                                    data-testid={`resolve-issue-${issue.id}`}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium bg-done-tint text-ink border border-hairline hover:border-ink/40 disabled:opacity-40 cursor-pointer"
                                  >
                                    <Check className="w-3 h-3" aria-hidden />
                                    Resolve
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleUpdateIssueStatus(issue, 'ignored')}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] text-ink-muted hover:text-ink hover:bg-desk border border-transparent hover:border-hairline disabled:opacity-40 cursor-pointer"
                                  >
                                    <EyeOff className="w-3 h-3" aria-hidden />
                                    Ignore
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleUpdateIssueStatus(issue, 'open')}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium bg-surface text-ink border border-hairline hover:border-ink/40 disabled:opacity-40 cursor-pointer"
                                >
                                  <RotateCcw className="w-3 h-3" aria-hidden />
                                  Reopen
                                </button>
                              )}
                            </div>
                          </div>

                          <p className="text-[12.5px] text-ink font-medium leading-snug">
                            {issue.summary}
                          </p>

                          {/* Side-by-side Evidence A / Evidence B */}
                          <div
                            className={`grid gap-2.5 ${
                              issue.evidenceB ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'
                            }`}
                          >
                            <div className="rounded-md border border-hairline/80 bg-desk/50 p-2.5 flex flex-col gap-1.5">
                              <div className="flex items-center justify-between gap-2 text-[10.5px] text-ink-muted">
                                <span className="font-medium text-ink truncate">
                                  {issue.sourceChapterTitle || 'Source Chapter'}
                                  {issue.sourceSectionHeading ? ` · ${issue.sourceSectionHeading}` : ''}
                                </span>
                                {issue.sourceSessionId && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      jumpToChapterAndParagraph({
                                        sessionId: issue.sourceSessionId,
                                        sectionHeading: issue.sourceSectionHeading,
                                        excerpt: issue.evidenceA,
                                        charOffset: issue.sourceCharOffset,
                                        chapterTitle: issue.sourceChapterTitle,
                                      })
                                    }
                                    className="inline-flex items-center gap-1 text-[10.5px] font-medium text-ink hover:underline shrink-0 cursor-pointer"
                                  >
                                    <Navigation className="w-2.5 h-2.5" aria-hidden />
                                    Jump
                                  </button>
                                )}
                              </div>
                              <blockquote className="text-[11.5px] text-ink/90 leading-relaxed border-l-2 border-hairline pl-2.5">
                                {issue.evidenceA}
                              </blockquote>
                            </div>

                            {issue.evidenceB && (
                              <div className="rounded-md border border-hairline/80 bg-desk/50 p-2.5 flex flex-col gap-1.5">
                                <div className="flex items-center justify-between gap-2 text-[10.5px] text-ink-muted">
                                  <span className="font-medium text-ink truncate">
                                    {issue.targetChapterTitle || 'Target Chapter'}
                                    {issue.targetSectionHeading ? ` · ${issue.targetSectionHeading}` : ''}
                                  </span>
                                  {issue.targetSessionId && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        jumpToChapterAndParagraph({
                                          sessionId: issue.targetSessionId,
                                          sectionHeading: issue.targetSectionHeading,
                                          excerpt: issue.evidenceB,
                                          charOffset: issue.targetCharOffset,
                                          chapterTitle: issue.targetChapterTitle,
                                        })
                                      }
                                      className="inline-flex items-center gap-1 text-[10.5px] font-medium text-ink hover:underline shrink-0 cursor-pointer"
                                    >
                                      <Navigation className="w-2.5 h-2.5" aria-hidden />
                                      Jump
                                    </button>
                                  )}
                                </div>
                                <blockquote className="text-[11.5px] text-ink/90 leading-relaxed border-l-2 border-hairline pl-2.5">
                                  {issue.evidenceB}
                                </blockquote>
                              </div>
                            )}
                          </div>
                        </article>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
