import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from 'react';
import {
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Plus,
  SlidersHorizontal,
} from 'lucide-react';
import { ArticleDraftIcon, BooksMethodIcon } from '../icons';
import { councilClient } from '../../council/client';
import type {
  ProjectKind,
  ProjectWithChaptersRecord,
} from '../../council/types';
import {
  invalidateAbortableQueryCache,
  useAbortableQuery,
} from '../../hooks/useAbortableQuery';
import { cn } from '../../lib/utils';
import {
  Button,
  Input,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Spinner,
} from '../ui';
import {
  notifyProjectsChanged,
  PROJECTS_CHANGED_EVENT,
  requestOpenStudioFeature,
} from './featurePanelRegistry';

const PROJECT_KINDS: ReadonlyArray<{ value: ProjectKind; label: string }> = [
  { value: 'paper', label: 'Paper' },
  { value: 'thesis', label: 'Thesis' },
  { value: 'book', label: 'Book' },
  { value: 'investigation', label: 'Investigation' },
  { value: 'systematic_review', label: 'Systematic Review' },
];

export interface ProjectChapterSwitcherProps {
  variant: 'rail' | 'toolbar';
  activeSessionId: string | null;
  activeSessionTitle?: string;
  onSelectSession?: (councilId: string) => void;
  onOpenChaptersDrawer?: () => void;
}

export const ProjectChapterSwitcher = memo(function ProjectChapterSwitcher({
  variant,
  activeSessionId,
  activeSessionTitle,
  onSelectSession,
  onOpenChaptersDrawer,
}: ProjectChapterSwitcherProps) {
  const [expanded, setExpanded] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [showNewProjectForm, setShowNewProjectForm] = useState(false);
  const [newProjectTitle, setNewProjectTitle] = useState('');
  const [newProjectKind, setNewProjectKind] = useState<ProjectKind>('paper');
  const [showAddChapterForm, setShowAddChapterForm] = useState(false);
  const [newChapterTitle, setNewChapterTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchProjects = useCallback(async (signal: AbortSignal) => {
    const res = await councilClient.listProjects({ limit: 50 }, signal);
    return res.projects;
  }, []);

  const {
    data: projectsData,
    isLoading,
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

  useEffect(() => {
    setSelectedProjectId(null);
  }, [activeSessionId]);

  // Prefer the project containing the active session
  const activeProject = useMemo(() => {
    if (projects.length === 0) return null;
    if (activeSessionId) {
      const bySession = projects.find((p) =>
        p.chapters.some((ch) => ch.sessionId === activeSessionId),
      );
      if (bySession && (!selectedProjectId || selectedProjectId === bySession.id)) {
        return bySession;
      }
    }
    if (selectedProjectId) {
      const picked = projects.find((p) => p.id === selectedProjectId);
      if (picked) return picked;
    }
    return projects[0];
  }, [projects, activeSessionId, selectedProjectId]);

  const activeChapterIndex = useMemo(() => {
    if (!activeProject || !activeSessionId) return -1;
    return activeProject.chapters.findIndex((ch) => ch.sessionId === activeSessionId);
  }, [activeProject, activeSessionId]);

  const handleOpenManager = useCallback(() => {
    setPopoverOpen(false);
    if (onOpenChaptersDrawer) {
      onOpenChaptersDrawer();
    } else {
      requestOpenStudioFeature('project-chapters', activeProject?.id);
    }
  }, [onOpenChaptersDrawer, activeProject?.id]);

  const handleCreateProject = async (e: FormEvent) => {
    e.preventDefault();
    const title = newProjectTitle.trim();
    if (!title || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await councilClient.createProject({
        title,
        kind: newProjectKind,
        chapters: activeSessionId
          ? [
              {
                title: activeSessionTitle || 'Chapter 1',
                sessionId: activeSessionId,
                createSession: false,
              },
            ]
          : undefined,
      });
      setNewProjectTitle('');
      setShowNewProjectForm(false);
      setSelectedProjectId(res.project.id);
      setExpanded(true);
      invalidateAbortableQueryCache('projects:');
      await refetch();
      notifyProjectsChanged(res.project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create project.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddChapter = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeProject || busy) return;
    const title = newChapterTitle.trim();
    if (!title) return;
    setBusy(true);
    setError(null);
    try {
      const res = await councilClient.addProjectChapter(activeProject.id, {
        title,
        createSession: true,
      });
      setNewChapterTitle('');
      setShowAddChapterForm(false);
      invalidateAbortableQueryCache('projects:');
      await refetch();
      notifyProjectsChanged(activeProject.id);
      if (res.chapter.sessionId) {
        onSelectSession?.(res.chapter.sessionId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add chapter.');
    } finally {
      setBusy(false);
    }
  };

  if (variant === 'toolbar') {
    const label =
      activeProject && activeChapterIndex >= 0
        ? `Ch ${activeChapterIndex + 1}/${activeProject.chapters.length}`
        : activeProject
          ? activeProject.title
          : 'Chapters';

    return (
      <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
        <PopoverTrigger
          render={
            <Button
              variant={activeChapterIndex >= 0 ? 'secondary' : 'outline'}
              size="xs"
              data-testid="studio-project-switcher-btn"
              title={
                activeProject
                  ? `${activeProject.title} (${activeProject.chapters.length} chapters)`
                  : 'Switch project or manage chapters'
              }
              className="gap-1 max-w-[116px] shrink-0 px-1.5 @[760px]:px-2"
            >
              <BooksMethodIcon className="size-3.5 text-accent shrink-0" aria-hidden="true" />
              <span className="hidden @[760px]:inline truncate font-mono text-[11px]">{label}</span>
              <ChevronDown className="hidden @[760px]:inline size-3 text-ink-muted shrink-0" aria-hidden="true" />
            </Button>
          }
        />
        <PopoverPopup
          align="start"
          sideOffset={6}
          data-testid="studio-project-switcher-popover"
          className="w-72 p-2.5 space-y-2 bg-surface border border-hairline"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-muted">
              Project &amp; Chapters
            </span>
            <Button
              variant="ghost"
              size="xs"
              onClick={handleOpenManager}
              data-testid="studio-switcher-open-drawer-btn"
              className="gap-1 h-6 px-1.5 text-[11px]"
            >
              <SlidersHorizontal className="size-3" aria-hidden="true" />
              <span>Manage</span>
            </Button>
          </div>

          {isLoading ? (
            <div className="py-4 flex items-center justify-center gap-1.5 text-xs text-ink-muted">
              <Spinner size="xs" />
              <span>Loading…</span>
            </div>
          ) : projects.length === 0 ? (
            <div className="py-2 space-y-2 text-xs text-ink-muted">
              <p>Organize manuscripts into multi-chapter projects.</p>
              <Button
                variant="default"
                size="xs"
                onClick={handleOpenManager}
                className="w-full gap-1"
              >
                <FolderPlus className="size-3.5" aria-hidden="true" />
                <span>Create Project</span>
              </Button>
            </div>
          ) : (
            <>
              {projects.length > 1 && (
                <select
                  value={activeProject?.id ?? ''}
                  onChange={(e) => setSelectedProjectId(e.target.value)}
                  aria-label="Switch active project"
                  className="w-full h-7 rounded-md border border-hairline bg-desk px-2 text-xs font-medium text-ink focus:outline-none focus:ring-2 focus:ring-accent"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
              )}

              {activeProject && (
                <div className="space-y-1 max-h-52 overflow-y-auto">
                  {activeProject.chapters.length === 0 ? (
                    <p className="text-[11px] text-ink-muted py-1">No chapters yet.</p>
                  ) : (
                    activeProject.chapters.map((ch, idx) => {
                      const isCurrent = ch.sessionId === activeSessionId;
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          onClick={() => {
                            setPopoverOpen(false);
                            onSelectSession?.(ch.sessionId);
                          }}
                          data-testid={`studio-switcher-chapter-${ch.id}`}
                          className={cn(
                            'w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-left text-xs transition-colors',
                            isCurrent
                              ? 'bg-accent-tint text-ink font-medium'
                              : 'text-ink-muted hover:text-ink hover:bg-desk',
                          )}
                        >
                          <span className="flex items-center gap-1.5 min-w-0">
                            <span className="font-mono text-[10px] tabular-nums opacity-70">
                              {idx + 1}.
                            </span>
                            <span className="truncate">{ch.title}</span>
                          </span>
                          <span className="font-mono text-[10px] tabular-nums shrink-0 opacity-75">
                            {ch.wordCount}w
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </>
          )}
        </PopoverPopup>
      </Popover>
    );
  }

  // ── LeftNavigationRail compact collapsible switcher ────────────────────────
  return (
    <section
      data-testid="rail-project-switcher"
      aria-label="Projects and chapters"
      className="px-2.5 pb-2 shrink-0"
    >
      <div className="rounded-lg border border-hairline bg-desk/75 overflow-hidden">
        <div className="flex items-center justify-between gap-1 px-2 h-8">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            data-testid="rail-project-switcher-toggle"
            className="flex-1 min-w-0 flex items-center gap-1.5 text-left text-xs font-medium text-ink hover:text-accent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
          >
            {expanded ? (
              <ChevronDown className="size-3 text-ink-muted shrink-0" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3 text-ink-muted shrink-0" aria-hidden="true" />
            )}
            <BooksMethodIcon className="size-3.5 text-accent shrink-0" aria-hidden="true" />
            <span className="truncate">
              {activeProject ? activeProject.title : 'Projects'}
            </span>
          </button>

          {activeProject && (
            <span className="font-mono text-[10px] text-ink-muted tabular-nums shrink-0">
              {activeProject.chapters.length}ch
            </span>
          )}

          <Button
            variant="ghost"
            size="icon-tiny"
            onClick={() => {
              setExpanded(true);
              setShowNewProjectForm((v) => !v);
              setShowAddChapterForm(false);
              setError(null);
            }}
            aria-label="Create new project"
            data-testid="rail-new-project-btn"
            title="New project"
            className="shrink-0 text-ink-muted hover:text-ink"
          >
            <Plus className="size-3" aria-hidden="true" />
          </Button>
        </div>

        {expanded && (
          <div className="px-2 pb-2 pt-1 border-t border-hairline space-y-1.5">
            {error && (
              <p role="alert" className="text-[11px] text-signal-error leading-snug">
                {error}
              </p>
            )}

            {showNewProjectForm && (
              <form
                onSubmit={handleCreateProject}
                data-testid="rail-create-project-form"
                className="space-y-1.5 p-1.5 rounded-md bg-surface border border-hairline"
              >
                <Input
                  value={newProjectTitle}
                  onChange={(e) => setNewProjectTitle(e.target.value)}
                  placeholder="Project title…"
                  data-testid="rail-project-title-input"
                  aria-label="New project title"
                  size="sm"
                  autoFocus
                />
                <div className="flex items-center gap-1">
                  <select
                    value={newProjectKind}
                    onChange={(e) => setNewProjectKind(e.target.value as ProjectKind)}
                    aria-label="Project kind"
                    data-testid="rail-project-kind-select"
                    className="flex-1 h-6 rounded border border-hairline bg-desk px-1.5 text-[11px] text-ink focus:outline-none focus:ring-1 focus:ring-accent"
                  >
                    {PROJECT_KINDS.map((k) => (
                      <option key={k.value} value={k.value}>
                        {k.label}
                      </option>
                    ))}
                  </select>
                  <Button
                    type="submit"
                    variant="default"
                    size="xs"
                    disabled={!newProjectTitle.trim() || busy}
                    data-testid="rail-create-project-submit"
                    className="h-6 px-2 text-[11px]"
                  >
                    {busy ? '…' : 'Create'}
                  </Button>
                </div>
              </form>
            )}

            {isLoading ? (
              <div className="py-2 flex items-center justify-center gap-1.5 text-[11px] text-ink-muted">
                <Spinner size="xs" />
                <span>Loading…</span>
              </div>
            ) : projects.length === 0 ? (
              <p className="text-[11px] text-ink-muted py-0.5">
                No projects yet. Click + to group chapters.
              </p>
            ) : (
              <>
                {projects.length > 1 && (
                  <select
                    value={activeProject?.id ?? ''}
                    onChange={(e) => setSelectedProjectId(e.target.value)}
                    aria-label="Select project"
                    data-testid="rail-project-select"
                    className="w-full h-6 rounded border border-hairline bg-surface px-1.5 text-[11px] font-medium text-ink focus:outline-none focus:ring-1 focus:ring-accent"
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))}
                  </select>
                )}

                {activeProject && (
                  <div className="space-y-0.5 max-h-36 overflow-y-auto">
                    {activeProject.chapters.map((ch, idx) => {
                      const isCurrent = ch.sessionId === activeSessionId;
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          onClick={() => onSelectSession?.(ch.sessionId)}
                          data-testid={`rail-chapter-item-${ch.id}`}
                          className={cn(
                            'w-full h-6.5 px-1.5 rounded flex items-center justify-between gap-1.5 text-[11.5px] text-left transition-colors',
                            isCurrent
                              ? 'bg-sidebar-row-active text-ink font-medium'
                              : 'text-ink-muted hover:text-ink hover:bg-sidebar-row-active/60',
                          )}
                        >
                          <span className="flex items-center gap-1.5 min-w-0">
                            <ArticleDraftIcon className="size-3 shrink-0 opacity-75" aria-hidden="true" />
                            <span className="font-mono text-[10px] opacity-70">{idx + 1}.</span>
                            <span className="truncate">{ch.title}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {showAddChapterForm && activeProject && (
                  <form
                    onSubmit={handleAddChapter}
                    data-testid="rail-add-chapter-form"
                    className="flex items-center gap-1 pt-0.5"
                  >
                    <Input
                      value={newChapterTitle}
                      onChange={(e) => setNewChapterTitle(e.target.value)}
                      placeholder="Chapter title…"
                      data-testid="rail-chapter-title-input"
                      aria-label="Chapter title"
                      size="sm"
                      autoFocus
                    />
                    <Button
                      type="submit"
                      variant="default"
                      size="xs"
                      disabled={!newChapterTitle.trim() || busy}
                      data-testid="rail-add-chapter-submit"
                      className="h-7 px-2 text-[11px] shrink-0"
                    >
                      Add
                    </Button>
                  </form>
                )}

                {activeProject && (
                  <div className="flex items-center justify-between gap-1 pt-0.5 border-t border-hairline">
                    <button
                      type="button"
                      onClick={() => {
                        setShowAddChapterForm((v) => !v);
                        setShowNewProjectForm(false);
                      }}
                      data-testid="rail-add-chapter-btn"
                      className="inline-flex items-center gap-1 text-[11px] text-ink-muted hover:text-ink transition-colors"
                    >
                      <Plus className="size-3" aria-hidden="true" />
                      <span>Add chapter</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleOpenManager}
                      data-testid="rail-manage-chapters-btn"
                      className="text-[11px] text-accent hover:underline"
                    >
                      Manage
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
});
