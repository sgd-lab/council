import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from 'react';
import { motion } from 'motion/react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Download,
  FolderPlus,
  Link2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { BooksMethodIcon, ArticleDraftIcon } from '../icons';
import { councilClient } from '../../council/client';
import type {
  ProjectChapterRecord,
  ProjectKind,
  ProjectWithChaptersRecord,
} from '../../council/types';
import { COUNCIL_MOTION } from '../../design/motion';
import {
  invalidateAbortableQueryCache,
  useAbortableQuery,
} from '../../hooks/useAbortableQuery';
import { cn } from '../../lib/utils';
import { Button, Input, OptionSelect, Spinner } from '../ui';
import {
  notifyProjectsChanged,
  PROJECTS_CHANGED_EVENT,
  type StudioFeatureComponentProps,
} from './featurePanelRegistry';

const PROJECT_KIND_OPTIONS: ReadonlyArray<{ value: ProjectKind; label: string }> = [
  { value: 'paper', label: 'Paper' },
  { value: 'thesis', label: 'Thesis' },
  { value: 'book', label: 'Book' },
  { value: 'investigation', label: 'Investigation' },
  { value: 'systematic_review', label: 'Systematic Review' },
];

const KIND_LABELS: Record<ProjectKind, string> = {
  paper: 'Paper',
  thesis: 'Thesis',
  book: 'Book',
  investigation: 'Investigation',
  systematic_review: 'Systematic Review',
};

function formatWordCount(words: number): string {
  if (words >= 1000) {
    return `${(words / 1000).toFixed(1)}k w`;
  }
  return `${words} w`;
}

const ProjectChaptersDrawer = memo(function ProjectChaptersDrawer({
  session,
  draftMarkdown,
  summaries = [],
  onClose,
  onSelectSession,
  onShowToast,
  onOpenWholeThesisExport,
}: StudioFeatureComponentProps) {
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [showCreateProject, setShowCreateProject] = useState(false);
  const [newProjectTitle, setNewProjectTitle] = useState('');
  const [newProjectKind, setNewProjectKind] = useState<ProjectKind>('paper');

  const [showAddChapter, setShowAddChapter] = useState(false);
  const [newChapterTitle, setNewChapterTitle] = useState('');
  const [newChapterMode, setNewChapterMode] = useState<'new' | 'link'>('new');
  const [linkSessionId, setLinkSessionId] = useState<string>(session.id);

  const [renamingChapterId, setRenamingChapterId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteProjectId, setConfirmDeleteProjectId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);

  const fetchProjects = useCallback(async (signal: AbortSignal) => {
    const res = await councilClient.listProjects({ limit: 100 }, signal);
    return res.projects;
  }, []);

  const {
    data: projectsData,
    isLoading,
    isValidating,
    error: queryError,
    refetch,
  } = useAbortableQuery<ProjectWithChaptersRecord[]>({
    key: 'projects:list',
    fetcher: fetchProjects,
    staleTimeMs: 15_000,
  });

  const projects = projectsData ?? [];

  useEffect(() => {
    const onChanged = () => {
      invalidateAbortableQueryCache('projects:');
      void refetch();
    };
    window.addEventListener(PROJECTS_CHANGED_EVENT, onChanged);
    return () => {
      window.removeEventListener(PROJECTS_CHANGED_EVENT, onChanged);
    };
  }, [refetch]);

  // Auto-select the project containing the current session, or fall back to first project
  useEffect(() => {
    if (projects.length === 0) {
      if (selectedProjectId !== null) setSelectedProjectId(null);
      return;
    }
    if (selectedProjectId && projects.some((p) => p.id === selectedProjectId)) {
      return;
    }
    const containing = projects.find((p) =>
      p.chapters.some((ch) => ch.sessionId === session.id),
    );
    setSelectedProjectId((containing ?? projects[0]).id);
  }, [projects, selectedProjectId, session.id]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  );

  const currentSessionChapter = useMemo(() => {
    if (!activeProject) return null;
    return activeProject.chapters.find((ch) => ch.sessionId === session.id) ?? null;
  }, [activeProject, session.id]);

  const availableLinkSessions = useMemo(() => {
    const existingIds = new Set(activeProject?.chapters.map((c) => c.sessionId) ?? []);
    const list = summaries.filter((s) => !existingIds.has(s.id));
    if (!existingIds.has(session.id) && !list.some((s) => s.id === session.id)) {
      return [
        {
          id: session.id,
          title: session.title,
        },
        ...list.map((s) => ({ id: s.id, title: s.title })),
      ];
    }
    return list.map((s) => ({ id: s.id, title: s.title }));
  }, [activeProject, summaries, session.id, session.title]);

  useEffect(() => {
    if (availableLinkSessions.length === 0) {
      if (newChapterMode === 'link') setNewChapterMode('new');
      if (linkSessionId) setLinkSessionId('');
    } else if (!availableLinkSessions.some((s) => s.id === linkSessionId)) {
      setLinkSessionId(availableLinkSessions[0].id);
    }
  }, [availableLinkSessions, newChapterMode, linkSessionId]);

  const refreshProjects = useCallback(
    async (focusProjectId?: string) => {
      invalidateAbortableQueryCache('projects:');
      await refetch();
      if (focusProjectId) setSelectedProjectId(focusProjectId);
      notifyProjectsChanged(focusProjectId);
    },
    [refetch],
  );

  const handleCreateProject = async (e: FormEvent) => {
    e.preventDefault();
    const title = newProjectTitle.trim();
    if (!title || busyAction) return;
    setBusyAction('create-project');
    setMutationError(null);
    try {
      const res = await councilClient.createProject({
        title,
        kind: newProjectKind,
        chapters: [
          {
            title: session.title || 'Chapter 1',
            sessionId: session.id,
            createSession: false,
            content: draftMarkdown,
          },
        ],
      });
      setNewProjectTitle('');
      setShowCreateProject(false);
      await refreshProjects(res.project.id);
      onShowToast?.(`Created project "${res.project.title}" with current manuscript linked.`);
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : 'Unable to create project.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteProject = async (projectId: string) => {
    if (busyAction) return;
    setBusyAction(`delete-project-${projectId}`);
    setMutationError(null);
    try {
      await councilClient.deleteProject(projectId);
      setConfirmDeleteProjectId(null);
      if (selectedProjectId === projectId) setSelectedProjectId(null);
      await refreshProjects();
      onShowToast?.('Project deleted.');
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : 'Unable to delete project.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddChapter = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeProject || busyAction) return;
    const title = newChapterTitle.trim();
    if (!title) return;

    setBusyAction('add-chapter');
    setMutationError(null);
    try {
      const res = await councilClient.addProjectChapter(activeProject.id, {
        title,
        createSession: newChapterMode === 'new',
        sessionId: newChapterMode === 'link' ? linkSessionId : undefined,
        content:
          newChapterMode === 'link' && linkSessionId === session.id ? draftMarkdown : undefined,
      });
      setNewChapterTitle('');
      setShowAddChapter(false);
      await refreshProjects(activeProject.id);
      onShowToast?.(`Added chapter "${res.chapter.title}".`);
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : 'Unable to add chapter.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleMoveChapter = async (index: number, delta: -1 | 1) => {
    if (!activeProject || busyAction) return;
    const target = index + delta;
    if (target < 0 || target >= activeProject.chapters.length) return;
    const nextOrder = activeProject.chapters.map((ch) => ch.id);
    const [moved] = nextOrder.splice(index, 1);
    nextOrder.splice(target, 0, moved);

    setBusyAction(`reorder-${moved}`);
    setMutationError(null);
    try {
      await councilClient.reorderProjectChapters(activeProject.id, nextOrder);
      await refreshProjects(activeProject.id);
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : 'Unable to reorder chapters.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCommitRename = async (chapter: ProjectChapterRecord) => {
    if (!activeProject || busyAction) return;
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === chapter.title) {
      setRenamingChapterId(null);
      return;
    }
    setBusyAction(`rename-${chapter.id}`);
    setMutationError(null);
    try {
      await councilClient.updateProjectChapter(activeProject.id, chapter.id, {
        title: trimmed,
      });
      setRenamingChapterId(null);
      await refreshProjects(activeProject.id);
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : 'Unable to rename chapter.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteChapter = async (chapter: ProjectChapterRecord) => {
    if (!activeProject || busyAction) return;
    setBusyAction(`del-ch-${chapter.id}`);
    setMutationError(null);
    try {
      await councilClient.deleteProjectChapter(activeProject.id, chapter.id);
      await refreshProjects(activeProject.id);
      onShowToast?.(`Removed chapter "${chapter.title}" from project.`);
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : 'Unable to remove chapter.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncCurrentChapter = async () => {
    if (!activeProject || !currentSessionChapter || busyAction) return;
    setBusyAction(`sync-${currentSessionChapter.id}`);
    setMutationError(null);
    try {
      const res = await councilClient.updateProjectChapter(
        activeProject.id,
        currentSessionChapter.id,
        { content: draftMarkdown },
      );
      await refreshProjects(activeProject.id);
      onShowToast?.(
        res.changed
          ? `Synced "${res.chapter.title}" (${res.chapter.wordCount.toLocaleString()} words).`
          : 'Chapter content hash is already up to date.',
      );
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : 'Unable to sync chapter.');
    } finally {
      setBusyAction(null);
    }
  };

  const errorText = mutationError ?? (queryError ? queryError.message : null);

  return (
    <motion.aside
      initial={{ opacity: 0, x: 20 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 20 }}
      transition={COUNCIL_MOTION.springSnappy}
      data-testid="project-chapters-drawer"
      aria-label="Project and Chapters manager"
      className="w-[372px] max-w-[92vw] shrink-0 h-full border-l border-hairline bg-surface flex flex-col z-30 overflow-hidden"
    >
      {/* Header */}
      <div className="h-10 px-3 border-b border-hairline bg-desk flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <BooksMethodIcon className="size-3.5 text-accent shrink-0" aria-hidden="true" />
          <span className="text-xs font-semibold text-ink truncate">Project &amp; Chapters</span>
          {isValidating && !isLoading && (
            <Spinner size="xs" className="text-ink-muted shrink-0" />
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => {
              setShowCreateProject((prev) => !prev);
              setMutationError(null);
            }}
            aria-label="New project"
            data-testid="drawer-new-project-btn"
            title="New multi-chapter project"
          >
            <FolderPlus className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={onClose}
            aria-label="Close Project and Chapters drawer"
            data-testid="drawer-close-btn"
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
        {errorText && (
          <div
            role="alert"
            className="rounded-lg border border-error-border bg-error-tint px-2.5 py-2 text-xs text-signal-error flex items-start justify-between gap-2"
          >
            <span className="min-w-0 break-words">{errorText}</span>
            <button
              type="button"
              onClick={() => setMutationError(null)}
              aria-label="Dismiss error"
              className="text-signal-error/80 hover:text-signal-error shrink-0"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Inline Create Project Form */}
        {showCreateProject && (
          <form
            onSubmit={handleCreateProject}
            data-testid="drawer-create-project-form"
            className="rounded-lg border border-hairline bg-desk p-2.5 space-y-2"
          >
            <div className="text-[11px] font-medium text-ink">New Multi-Chapter Project</div>
            <Input
              value={newProjectTitle}
              onChange={(e) => setNewProjectTitle(e.target.value)}
              placeholder="e.g. Climate Policy Dissertation"
              data-testid="drawer-project-title-input"
              aria-label="Project title"
              size="sm"
              autoFocus
            />
            <div className="flex items-center gap-2">
              <label htmlFor="drawer-project-kind" className="text-[11px] text-ink-muted shrink-0">
                Type
              </label>
              <OptionSelect<ProjectKind>
                id="drawer-project-kind"
                testId="drawer-project-kind-select"
                ariaLabel="Project type"
                value={newProjectKind}
                onChange={setNewProjectKind}
                options={PROJECT_KIND_OPTIONS.map((opt) => ({
                  value: opt.value,
                  label: opt.label,
                }))}
                size="xs"
                fullWidth
                minMenuWidth="w-[220px]"
                className="flex-1 bg-surface"
              />
            </div>
            <p className="text-[11px] text-ink-muted">
              Current manuscript will be linked as Chapter 1.
            </p>
            <div className="flex items-center justify-end gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setShowCreateProject(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="default"
                size="xs"
                disabled={!newProjectTitle.trim() || busyAction === 'create-project'}
                data-testid="drawer-create-project-submit"
              >
                {busyAction === 'create-project' ? 'Creating…' : 'Create Project'}
              </Button>
            </div>
          </form>
        )}

        {isLoading ? (
          <div className="py-10 flex items-center justify-center gap-2 text-xs text-ink-muted">
            <Spinner size="sm" />
            <span>Loading projects…</span>
          </div>
        ) : projects.length === 0 ? (
          <div className="rounded-lg border border-dashed border-hairline bg-desk/50 p-5 text-center space-y-2.5">
            <BooksMethodIcon className="size-6 text-ink-muted mx-auto" aria-hidden="true" />
            <div className="space-y-1">
              <p className="text-xs font-medium text-ink">No multi-chapter projects yet</p>
              <p className="text-[11px] text-ink-muted">
                Group related manuscripts into a thesis, book, paper, or systematic review.
              </p>
            </div>
            <Button
              variant="default"
              size="xs"
              onClick={() => setShowCreateProject(true)}
              data-testid="drawer-empty-create-btn"
              className="gap-1"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>Create First Project</span>
            </Button>
          </div>
        ) : (
          <>
            {/* Project selector */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="drawer-active-project"
                  className="text-[11px] font-medium text-ink-muted uppercase tracking-[0.04em]"
                >
                  Active Project
                </label>
                {activeProject && (
                  <span className="font-mono text-[10.5px] text-ink-muted tabular-nums">
                    {activeProject.chapters.length} ch ·{' '}
                    {activeProject.totalWordCount.toLocaleString()} words
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <OptionSelect
                  id="drawer-active-project"
                  testId="drawer-project-select"
                  ariaLabel="Active project"
                  value={activeProject?.id ?? ''}
                  onChange={(nextId) => {
                    setSelectedProjectId(nextId);
                    setConfirmDeleteProjectId(null);
                  }}
                  options={projects.map((p) => ({
                    value: p.id,
                    label: p.title,
                    meta: KIND_LABELS[p.kind],
                  }))}
                  size="sm"
                  fullWidth
                  minMenuWidth="w-[280px]"
                  className="flex-1 min-w-0 bg-desk"
                />
                {activeProject &&
                  (confirmDeleteProjectId === activeProject.id ? (
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        variant="destructive"
                        size="xs"
                        disabled={busyAction !== null}
                        onClick={() => void handleDeleteProject(activeProject.id)}
                        data-testid="drawer-confirm-delete-project"
                      >
                        Delete
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => setConfirmDeleteProjectId(null)}
                        aria-label="Cancel delete project"
                      >
                        <X className="size-3" aria-hidden="true" />
                      </Button>
                    </div>
                  ) : (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => setConfirmDeleteProjectId(activeProject.id)}
                      aria-label="Delete selected project"
                      title="Delete project (keeps underlying sessions)"
                      data-testid="drawer-delete-project-btn"
                      className="text-ink-muted hover:text-signal-error shrink-0"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </Button>
                  ))}
              </div>
              {activeProject && onOpenWholeThesisExport && (
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => onOpenWholeThesisExport(activeProject.id)}
                  disabled={activeProject.chapters.length === 0}
                  data-testid="project-export-whole-thesis-btn"
                  className="w-full justify-center gap-1.5 border-accent/35 bg-accent-tint/40 hover:bg-accent-tint text-ink"
                >
                  <Download className="size-3.5 text-accent" aria-hidden="true" />
                  <span>Export Whole Thesis…</span>
                </Button>
              )}
            </div>

            {activeProject && (
              <>
                {/* Chapter actions bar */}
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-hairline">
                  <span className="text-[11px] font-medium text-ink-muted uppercase tracking-[0.04em]">
                    Chapters
                  </span>
                  <div className="flex items-center gap-1">
                    {currentSessionChapter && (
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={busyAction !== null}
                        onClick={() => void handleSyncCurrentChapter()}
                        data-testid="drawer-sync-chapter-btn"
                        title="Update chapter word count and SHA-256 content hash"
                        className="gap-1 text-ink-muted hover:text-ink"
                      >
                        <RefreshCw
                          className={cn(
                            'size-3',
                            busyAction === `sync-${currentSessionChapter.id}` && 'animate-spin',
                          )}
                          aria-hidden="true"
                        />
                        <span>Sync</span>
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => {
                        setShowAddChapter((v) => !v);
                        setNewChapterTitle('');
                        if (availableLinkSessions.length > 0) {
                          setLinkSessionId(availableLinkSessions[0].id);
                        }
                      }}
                      data-testid="drawer-add-chapter-btn"
                      className="gap-1"
                    >
                      <Plus className="size-3" aria-hidden="true" />
                      <span>Add Chapter</span>
                    </Button>
                  </div>
                </div>

                {/* Add chapter inline form */}
                {showAddChapter && (
                  <form
                    onSubmit={handleAddChapter}
                    data-testid="drawer-add-chapter-form"
                    className="rounded-lg border border-hairline bg-desk p-2.5 space-y-2"
                  >
                    <div className="flex items-center gap-1 p-0.5 rounded-md bg-recessed border border-hairline">
                      <button
                        type="button"
                        onClick={() => setNewChapterMode('new')}
                        className={cn(
                          'flex-1 h-6 text-[11px] font-medium rounded transition-colors',
                          newChapterMode === 'new'
                            ? 'bg-surface text-ink shadow-xs'
                            : 'text-ink-muted hover:text-ink',
                        )}
                      >
                        New Manuscript
                      </button>
                      <button
                        type="button"
                        onClick={() => setNewChapterMode('link')}
                        disabled={availableLinkSessions.length === 0}
                        className={cn(
                          'flex-1 h-6 text-[11px] font-medium rounded transition-colors inline-flex items-center justify-center gap-1',
                          newChapterMode === 'link'
                            ? 'bg-surface text-ink shadow-xs'
                            : 'text-ink-muted hover:text-ink disabled:opacity-40',
                        )}
                      >
                        <Link2 className="size-3" aria-hidden="true" />
                        <span>Link Existing</span>
                      </button>
                    </div>

                    <Input
                      value={newChapterTitle}
                      onChange={(e) => setNewChapterTitle(e.target.value)}
                      placeholder="Chapter title (e.g. 2. Literature Review)"
                      data-testid="drawer-chapter-title-input"
                      aria-label="Chapter title"
                      size="sm"
                      autoFocus
                    />

                    {newChapterMode === 'link' && availableLinkSessions.length > 0 && (
                      <OptionSelect
                        ariaLabel="Select existing session to link"
                        value={linkSessionId}
                        onChange={(nextId) => {
                          setLinkSessionId(nextId);
                          if (!newChapterTitle.trim()) {
                            const found = availableLinkSessions.find((s) => s.id === nextId);
                            if (found) setNewChapterTitle(found.title);
                          }
                        }}
                        options={availableLinkSessions.map((s) => ({
                          value: s.id,
                          label: s.title,
                        }))}
                        size="xs"
                        fullWidth
                        minMenuWidth="w-[280px]"
                        className="bg-surface"
                      />
                    )}

                    <div className="flex items-center justify-end gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setShowAddChapter(false)}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="submit"
                        variant="default"
                        size="xs"
                        disabled={!newChapterTitle.trim() || busyAction === 'add-chapter'}
                        data-testid="drawer-add-chapter-submit"
                      >
                        {busyAction === 'add-chapter' ? 'Adding…' : 'Add'}
                      </Button>
                    </div>
                  </form>
                )}

                {/* Ordered chapter list */}
                {activeProject.chapters.length === 0 ? (
                  <p className="text-xs text-ink-muted py-4 text-center">
                    No chapters yet. Add a new manuscript or link an existing session.
                  </p>
                ) : (
                  <ol
                    data-testid="drawer-chapters-list"
                    className="space-y-1.5"
                  >
                    {activeProject.chapters.map((chapter, idx) => {
                      const isCurrent = chapter.sessionId === session.id;
                      const isRenaming = renamingChapterId === chapter.id;
                      return (
                        <li
                          key={chapter.id}
                          data-testid={`drawer-chapter-row-${chapter.id}`}
                          className={cn(
                            'group rounded-lg border p-2 transition-colors',
                            isCurrent
                              ? 'border-accent/50 bg-accent-tint/50'
                              : 'border-hairline bg-desk/70 hover:bg-desk',
                          )}
                        >
                          <div className="flex items-start gap-2">
                            <span className="font-mono text-[10.5px] text-ink-muted tabular-nums w-4 pt-0.5 shrink-0 text-right">
                              {idx + 1}.
                            </span>

                            <div className="flex-1 min-w-0">
                              {isRenaming ? (
                                <div className="flex items-center gap-1">
                                  <Input
                                    value={renameDraft}
                                    onChange={(e) => setRenameDraft(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        void handleCommitRename(chapter);
                                      } else if (e.key === 'Escape') {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        setRenamingChapterId(null);
                                      }
                                    }}
                                    size="sm"
                                    autoFocus
                                    aria-label="Rename chapter"
                                  />
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    onClick={() => void handleCommitRename(chapter)}
                                    aria-label="Save chapter title"
                                  >
                                    <Check className="size-3 text-signal-done" aria-hidden="true" />
                                  </Button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => onSelectSession?.(chapter.sessionId)}
                                  data-testid={`drawer-open-chapter-${chapter.id}`}
                                  className="w-full text-left flex items-center gap-1.5 text-xs font-medium text-ink hover:text-accent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
                                >
                                  <ArticleDraftIcon
                                    className={cn(
                                      'size-3.5 shrink-0',
                                      isCurrent ? 'text-accent' : 'text-ink-muted',
                                    )}
                                    aria-hidden="true"
                                  />
                                  <span className="truncate">{chapter.title}</span>
                                </button>
                              )}

                              <div className="mt-1 flex items-center gap-2 text-[10.5px] font-mono text-ink-muted">
                                <span className="tabular-nums">
                                  {formatWordCount(chapter.wordCount)}
                                </span>
                                {chapter.contentHash && (
                                  <span
                                    title={`SHA-256: ${chapter.contentHash}`}
                                    className="truncate opacity-75"
                                  >
                                    #{chapter.contentHash.slice(0, 7)}
                                  </span>
                                )}
                                {isCurrent && (
                                  <span className="text-accent font-sans font-medium">
                                    Active
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Reorder & edit controls */}
                            <div className="flex items-center gap-0.5 shrink-0">
                              <Button
                                variant="ghost"
                                size="icon-tiny"
                                disabled={idx === 0 || busyAction !== null}
                                onClick={() => void handleMoveChapter(idx, -1)}
                                aria-label={`Move ${chapter.title} up`}
                                data-testid={`drawer-chapter-up-${chapter.id}`}
                                title="Move chapter up"
                              >
                                <ArrowUp className="size-3" aria-hidden="true" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-tiny"
                                disabled={
                                  idx === activeProject.chapters.length - 1 || busyAction !== null
                                }
                                onClick={() => void handleMoveChapter(idx, 1)}
                                aria-label={`Move ${chapter.title} down`}
                                data-testid={`drawer-chapter-down-${chapter.id}`}
                                title="Move chapter down"
                              >
                                <ArrowDown className="size-3" aria-hidden="true" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-tiny"
                                disabled={busyAction !== null}
                                onClick={() => {
                                  setRenamingChapterId(chapter.id);
                                  setRenameDraft(chapter.title);
                                }}
                                aria-label={`Rename ${chapter.title}`}
                                title="Rename chapter"
                              >
                                <Pencil className="size-3" aria-hidden="true" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-tiny"
                                disabled={busyAction !== null}
                                onClick={() => void handleDeleteChapter(chapter)}
                                aria-label={`Remove ${chapter.title}`}
                                title="Remove chapter from project"
                                className="hover:text-signal-error"
                              >
                                <Trash2 className="size-3" aria-hidden="true" />
                              </Button>
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </>
            )}
          </>
        )}
      </div>
    </motion.aside>
  );
});

export default ProjectChaptersDrawer;
