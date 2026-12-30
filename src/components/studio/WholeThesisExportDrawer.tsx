import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckSquare,
  Download,
  FileText,
  Square,
} from 'lucide-react';
import { councilClient } from '../../council/client';
import { isCslStyleId, registerCustomCslStyles } from '../../council/cslFormatter';
import { triggerBlobDownload } from '../../council/downloadHelper';
import type {
  CouncilSummary,
  CslStyleId,
  ProjectWithChaptersRecord,
  ThesisExportFormat,
  ThesisFrontmatter,
  ThesisPreflightSummary,
} from '../../council/types';
import {
  Button,
  DisclosurePanel,
  EmptyState,
  FormField,
  Input,
  OptionSelect,
  ResponsiveDrawer,
  SegmentedControl,
  Skeleton,
  Spinner,
  StatusBanner,
} from '../ui';
import { BooksMethodIcon } from '../icons';
import { CitationStyleSelect } from './CitationStyleSelect';
import { notifyProjectsChanged } from './featurePanelRegistry';

export interface WholeThesisExportDrawerProps {
  open: boolean;
  onClose: () => void;
  activeSessionId?: string | null;
  initialProjectId?: string | null;
  summaries: ReadonlyArray<CouncilSummary>;
  onNotice?: (message: string) => void;
}

interface EditableChapterEntry {
  id: string;
  sessionId: string;
  title: string;
  wordCount: number;
  included: boolean;
}

const FORMAT_OPTIONS: ReadonlyArray<{
  value: ThesisExportFormat;
  label: string;
  ext: string;
}> = [
  { value: 'docx', label: 'Word .docx', ext: '.docx' },
  { value: 'tex', label: 'LaTeX .tex', ext: '.tex' },
  { value: 'typ', label: 'Typst .typ', ext: '.typ' },
  { value: 'md', label: 'Markdown .md', ext: '.md' },
];

function extractFrontmatterFromProject(
  project: ProjectWithChaptersRecord | null,
  fallbackTitle: string,
): ThesisFrontmatter {
  const saved = (project?.metadata?.thesisFrontmatter ?? {}) as Partial<ThesisFrontmatter>;
  const today = new Date().toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });
  return {
    title:
      typeof saved.title === 'string' && saved.title.trim()
        ? saved.title
        : project?.title || fallbackTitle,
    subtitle: typeof saved.subtitle === 'string' ? saved.subtitle : '',
    author: typeof saved.author === 'string' ? saved.author : '',
    institution: typeof saved.institution === 'string' ? saved.institution : '',
    department: typeof saved.department === 'string' ? saved.department : '',
    degree: typeof saved.degree === 'string' ? saved.degree : '',
    date: typeof saved.date === 'string' && saved.date.trim() ? saved.date : today,
    abstract: typeof saved.abstract === 'string' ? saved.abstract : '',
    dedication: typeof saved.dedication === 'string' ? saved.dedication : '',
  };
}

export function WholeThesisExportDrawer({
  open,
  onClose,
  activeSessionId,
  initialProjectId,
  summaries,
  onNotice,
}: WholeThesisExportDrawerProps) {
  const [projects, setProjects] = useState<ProjectWithChaptersRecord[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [sourceMode, setSourceMode] = useState<'project' | 'sessions'>('project');
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [chapters, setChapters] = useState<EditableChapterEntry[]>([]);

  const [frontmatter, setFrontmatter] = useState<ThesisFrontmatter>(() =>
    extractFrontmatterFromProject(null, 'Untitled Thesis'),
  );
  const [titleTouched, setTitleTouched] = useState(false);

  const [format, setFormat] = useState<ThesisExportFormat>('docx');
  const [cslStyle, setCslStyle] = useState<CslStyleId>('apa');
  const [customStylesTick, setCustomStylesTick] = useState(0);

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    void councilClient
      .listCustomCslStyles(ctrl.signal)
      .then((res) => {
        if (ctrl.signal.aborted) return;
        registerCustomCslStyles(res.styles);
        setCustomStylesTick((t) => t + 1);
      })
      .catch(() => {
        // Non-blocking: built-in 7 styles remain available
      });
    return () => ctrl.abort();
  }, [open]);
  const [includeTitlePage, setIncludeTitlePage] = useState(true);
  const [includeTableOfContents, setIncludeTableOfContents] = useState(true);
  const [numberChapters, setNumberChapters] = useState(true);
  const [numberSections, setNumberSections] = useState(true);
  const [includeBibliography, setIncludeBibliography] = useState(true);
  const [pageBreakBetweenChapters, setPageBreakBetweenChapters] = useState(true);

  const [preflight, setPreflight] = useState<ThesisPreflightSummary | null>(null);
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [preflightError, setPreflightError] = useState<string | null>(null);

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportedSummary, setExportedSummary] = useState<string | null>(null);

  const hydratedProjectIdRef = useRef<string | null>(null);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  );

  // Load projects when drawer opens
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let active = true;
    setLoadingProjects(true);
    setLoadError(null);
    setExportError(null);
    setExportedSummary(null);
    setTitleTouched(false);
    hydratedProjectIdRef.current = null;

    void councilClient
      .listProjects({ limit: 100 }, controller.signal)
      .then((res) => {
        if (!active) return;
        const list = res.projects ?? [];
        setProjects(list);
        if (list.length > 0) {
          const preferred =
            (initialProjectId ? list.find((p) => p.id === initialProjectId) : undefined) ??
            (activeSessionId
              ? list.find((p) => p.chapters.some((c) => c.sessionId === activeSessionId))
              : undefined) ??
            list[0]!;
          setSourceMode('project');
          setSelectedProjectId(preferred.id);
        } else {
          setSourceMode('sessions');
          setSelectedProjectId('');
        }
      })
      .catch((err) => {
        if (!active || controller.signal.aborted) return;
        setLoadError(err instanceof Error ? err.message : 'Unable to load multi-chapter projects.');
      })
      .finally(() => {
        if (active) setLoadingProjects(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [open, initialProjectId, activeSessionId]);

  // Hydrate chapters + saved frontmatter when source mode or selected project changes
  useEffect(() => {
    if (!open) return;
    if (sourceMode === 'project' && activeProject) {
      if (hydratedProjectIdRef.current === activeProject.id) return;
      hydratedProjectIdRef.current = activeProject.id;
      setChapters(
        activeProject.chapters.map((ch) => ({
          id: ch.id,
          sessionId: ch.sessionId,
          title: ch.title,
          wordCount: ch.wordCount,
          included: true,
        })),
      );
      setFrontmatter(extractFrontmatterFromProject(activeProject, activeProject.title));
      const savedStyle = activeProject.metadata?.cslStyle;
      if (isCslStyleId(savedStyle)) {
        setCslStyle(savedStyle);
      }
      return;
    }

    if (sourceMode === 'sessions') {
      hydratedProjectIdRef.current = '__sessions__';
      const defaultSelectedIds = new Set<string>(
        activeSessionId ? [activeSessionId] : summaries.slice(0, 3).map((s) => s.id),
      );
      setChapters(
        summaries.map((s) => ({
          id: s.id,
          sessionId: s.id,
          title: s.title,
          wordCount: s.wordCount,
          included: defaultSelectedIds.has(s.id),
        })),
      );
      const firstTitle =
        summaries.find((s) => s.id === activeSessionId)?.title ||
        summaries[0]?.title ||
        'Untitled Thesis';
      setFrontmatter((prev) =>
        prev.title.trim() ? prev : extractFrontmatterFromProject(null, firstTitle),
      );
    }
  }, [open, sourceMode, activeProject, summaries, activeSessionId]);

  const includedChapters = useMemo(
    () => chapters.filter((ch) => ch.included),
    [chapters],
  );

  // Live debounced preflight calculation
  useEffect(() => {
    if (!open) return;
    if (includedChapters.length === 0) {
      setPreflight(null);
      setPreflightError(null);
      setPreflightLoading(false);
      return;
    }

    const controller = new AbortController();
    let active = true;
    const timer = window.setTimeout(() => {
      setPreflightLoading(true);
      setPreflightError(null);
      void councilClient
        .previewWholeThesisExport(
          {
            projectId: sourceMode === 'project' && activeProject ? activeProject.id : undefined,
            chapters: includedChapters.map((ch) => ({
              sessionId: ch.sessionId,
              title: ch.title,
            })),
            frontmatter: {
              ...frontmatter,
              title: frontmatter.title.trim() || 'Untitled Thesis',
            },
            format,
            cslStyle,
            includeTitlePage,
            includeTableOfContents,
            numberChapters,
            numberSections,
            includeBibliography,
            pageBreakBetweenChapters,
          },
          controller.signal,
        )
        .then((res) => {
          if (!active) return;
          setPreflight(res.summary);
        })
        .catch((err) => {
          if (!active || controller.signal.aborted) return;
          setPreflightError(
            err instanceof Error ? err.message : 'Unable to compute preflight summary.',
          );
        })
        .finally(() => {
          if (active) setPreflightLoading(false);
        });
    }, 220);

    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    open,
    sourceMode,
    activeProject,
    includedChapters,
    format,
    frontmatter.title,
    frontmatter.subtitle,
    frontmatter.author,
    frontmatter.institution,
    frontmatter.department,
    frontmatter.degree,
    frontmatter.date,
    frontmatter.abstract,
    frontmatter.dedication,
    cslStyle,
    includeTitlePage,
    includeTableOfContents,
    numberChapters,
    numberSections,
    includeBibliography,
    pageBreakBetweenChapters,
  ]);

  const updateFrontmatterField = useCallback(
    <K extends keyof ThesisFrontmatter>(key: K, value: ThesisFrontmatter[K]) => {
      setFrontmatter((prev) => ({ ...prev, [key]: value }));
      setExportedSummary(null);
    },
    [],
  );

  const toggleChapterIncluded = useCallback((id: string) => {
    setChapters((prev) =>
      prev.map((ch) => (ch.id === id ? { ...ch, included: !ch.included } : ch)),
    );
    setExportedSummary(null);
  }, []);

  const moveChapter = useCallback((index: number, delta: -1 | 1) => {
    setChapters((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
    setExportedSummary(null);
  }, []);

  const titleError =
    titleTouched && !frontmatter.title.trim() ? 'Thesis title is required.' : undefined;
  const canExport =
    !exporting &&
    !loadingProjects &&
    includedChapters.length > 0 &&
    frontmatter.title.trim().length > 0;

  const handleExport = async () => {
    setTitleTouched(true);
    if (!frontmatter.title.trim() || includedChapters.length === 0 || exporting) return;
    setExporting(true);
    setExportError(null);
    setExportedSummary(null);
    try {
      const result = await councilClient.exportWholeThesis({
        projectId: sourceMode === 'project' && activeProject ? activeProject.id : undefined,
        chapters: includedChapters.map((ch) => ({
          sessionId: ch.sessionId,
          title: ch.title,
        })),
        frontmatter: {
          title: frontmatter.title.trim(),
          subtitle: frontmatter.subtitle?.trim() || undefined,
          author: frontmatter.author?.trim() || undefined,
          institution: frontmatter.institution?.trim() || undefined,
          department: frontmatter.department?.trim() || undefined,
          degree: frontmatter.degree?.trim() || undefined,
          date: frontmatter.date?.trim() || undefined,
          abstract: frontmatter.abstract?.trim() || undefined,
          dedication: frontmatter.dedication?.trim() || undefined,
        },
        format,
        cslStyle,
        includeTitlePage,
        includeTableOfContents,
        numberChapters,
        numberSections,
        includeBibliography,
        pageBreakBetweenChapters,
        saveFrontmatter: Boolean(sourceMode === 'project' && activeProject),
      });

      triggerBlobDownload(result.blob, result.filename);
      if (sourceMode === 'project' && activeProject) {
        notifyProjectsChanged(activeProject.id);
      }
      const chCount = preflight?.chapterCount ?? includedChapters.length;
      const wordCount =
        preflight?.totalWordCount ??
        includedChapters.reduce((sum, ch) => sum + ch.wordCount, 0);
      const refCount = preflight?.uniqueCitationCount ?? 0;
      const msg = `Exported "${result.filename}" (${chCount} chapter${
        chCount === 1 ? '' : 's'
      }, ${wordCount.toLocaleString()} words, ${refCount} unique ref${
        refCount === 1 ? '' : 's'
      }).`;
      setExportedSummary(msg);
      onNotice?.(msg);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Unable to compile whole thesis.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <ResponsiveDrawer
      open={open}
      onClose={onClose}
      title="Export Whole Thesis"
      subtitle="Compile ordered chapters with Title Page, Table of Contents, sequential numbering, and a unified bibliography."
      icon={<BooksMethodIcon className="size-4 text-accent" aria-hidden="true" />}
      size="lg"
      data-testid="whole-thesis-export-drawer"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3 w-full">
          <div className="text-[11.5px] font-mono text-ink-muted tabular-nums">
            {preflightLoading ? (
              <span className="inline-flex items-center gap-1.5">
                <Spinner size="xs" />
                <span>Calculating preflight…</span>
              </span>
            ) : preflight ? (
              <span data-testid="thesis-preflight-inline">
                {preflight.chapterCount} ch · {preflight.totalWordCount.toLocaleString()} words ·{' '}
                {preflight.uniqueCitationCount} refs
                {preflight.deduplicatedCount > 0
                  ? ` (${preflight.deduplicatedCount} merged)`
                  : ''}
              </span>
            ) : (
              <span>Select at least one chapter</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="default"
              size="sm"
              disabled={!canExport}
              onClick={() => void handleExport()}
              data-testid="whole-thesis-export-submit-btn"
              className="gap-1.5"
            >
              {exporting ? (
                <Spinner size="xs" />
              ) : (
                <Download className="size-3.5" aria-hidden="true" />
              )}
              <span>
                {exporting
                  ? 'Compiling…'
                  : `Export ${FORMAT_OPTIONS.find((f) => f.value === format)?.label ?? format.toUpperCase()}`}
              </span>
            </Button>
          </div>
        </div>
      }
    >
      <div className="px-5 py-4 space-y-6">
        {loadError && (
          <StatusBanner
            tone="error"
            title="Could not load projects"
            description={loadError}
          />
        )}

        {exportError && (
          <StatusBanner
            tone="error"
            title="Thesis compilation failed"
            description={exportError}
          />
        )}

        {exportedSummary && (
          <StatusBanner
            tone="success"
            title="Thesis compiled and downloaded"
            description={exportedSummary}
            data-testid="thesis-export-success-banner"
          />
        )}

        {/* Section 1: Source & Chapter Order */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[11px] font-mono uppercase tracking-[0.06em] text-ink-muted">
              Chapters &amp; Order
            </h3>
            {projects.length > 0 && (
              <SegmentedControl<'project' | 'sessions'>
                value={sourceMode}
                onChange={(next) => {
                  hydratedProjectIdRef.current = null;
                  setSourceMode(next);
                }}
                ariaLabel="Chapter source"
                layoutId="thesis-source-mode"
                size="xs"
                options={[
                  { value: 'project', label: `Project (${projects.length})` },
                  { value: 'sessions', label: 'Pick Sessions' },
                ]}
              />
            )}
          </div>

          {loadingProjects ? (
            <div className="space-y-2">
              <Skeleton className="h-9 w-full rounded-lg" />
              <Skeleton className="h-14 w-full rounded-lg" />
              <Skeleton className="h-14 w-full rounded-lg" />
            </div>
          ) : (
            <>
              {sourceMode === 'project' && projects.length > 0 && (
                <FormField label="Multi-chapter project" htmlFor="thesis-project-select">
                  {(binding) => (
                    <OptionSelect
                      id={binding.id}
                      testId="thesis-project-select"
                      ariaLabel="Multi-chapter project"
                      value={selectedProjectId}
                      onChange={(nextId) => {
                        hydratedProjectIdRef.current = null;
                        setSelectedProjectId(nextId);
                      }}
                      options={projects.map((p) => ({
                        value: p.id,
                        label: p.title,
                        meta: `${p.chapters.length} ch.`,
                      }))}
                      size="md"
                      fullWidth
                      minMenuWidth="w-[320px]"
                      className="bg-desk"
                    />
                  )}
                </FormField>
              )}

              {chapters.length === 0 ? (
                <EmptyState
                  icon={<BooksMethodIcon className="size-5" />}
                  title="No chapters available yet"
                  description="Create a manuscript or link chapters in the Project & Chapters drawer before compiling a whole thesis."
                />
              ) : (
                <ol
                  data-testid="thesis-chapters-list"
                  className="rounded-xl border border-hairline divide-y divide-hairline overflow-hidden bg-surface"
                >
                  {chapters.map((ch, idx) => {
                    const preflightChapter = preflight?.chapters.find(
                      (c) => c.sessionId === ch.sessionId,
                    );
                    const words = preflightChapter?.wordCount ?? ch.wordCount;
                    return (
                      <li
                        key={ch.id}
                        data-testid={`thesis-chapter-item-${ch.sessionId}`}
                        className={`flex items-center gap-2.5 px-3 py-2 transition-colors ${
                          ch.included ? 'bg-surface' : 'bg-desk/40 opacity-60'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleChapterIncluded(ch.id)}
                          aria-label={`${ch.included ? 'Exclude' : 'Include'} ${ch.title}`}
                          className="text-ink-muted hover:text-accent shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
                        >
                          {ch.included ? (
                            <CheckSquare className="size-4 text-accent" aria-hidden="true" />
                          ) : (
                            <Square className="size-4" aria-hidden="true" />
                          )}
                        </button>
                        <span className="font-mono text-[11px] tabular-nums text-ink-muted w-5 shrink-0">
                          {idx + 1}.
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-medium text-ink truncate">
                            {ch.title}
                          </div>
                          <div className="text-[11px] font-mono text-ink-muted tabular-nums flex items-center gap-2">
                            <span>{words.toLocaleString()} words</span>
                            {preflightChapter && preflightChapter.sectionCount > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>
                                  {preflightChapter.sectionCount}{' '}
                                  {preflightChapter.sectionCount === 1 ? 'section' : 'sections'}
                                </span>
                              </>
                            )}
                            {preflightChapter && preflightChapter.citedCount > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{preflightChapter.citedCount} cited</span>
                              </>
                            )}
                            {words === 0 && (
                              <span className="text-signal-warn font-sans">Empty draft</span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <Button
                            variant="ghost"
                            size="icon-tiny"
                            disabled={idx === 0}
                            onClick={() => moveChapter(idx, -1)}
                            aria-label={`Move ${ch.title} up`}
                          >
                            <ArrowUp className="size-3" aria-hidden="true" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-tiny"
                            disabled={idx === chapters.length - 1}
                            onClick={() => moveChapter(idx, 1)}
                            aria-label={`Move ${ch.title} down`}
                          >
                            <ArrowDown className="size-3" aria-hidden="true" />
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </>
          )}
        </section>

        {/* Section 2: Title Page Metadata */}
        <section className="space-y-3 pt-4 border-t border-hairline">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[11px] font-mono uppercase tracking-[0.06em] text-ink-muted">
              Title Page Details
            </h3>
            {sourceMode === 'project' && activeProject && (
              <span className="text-[11px] text-ink-muted">
                Saved to project on export
              </span>
            )}
          </div>

          <FormField
            label="Thesis Title"
            htmlFor="thesis-title-input"
            required
            error={titleError}
          >
            {(binding) => (
              <Input
                {...binding}
                data-testid="thesis-title-input"
                value={frontmatter.title}
                onChange={(e) => updateFrontmatterField('title', e.target.value)}
                onBlur={() => setTitleTouched(true)}
                placeholder="e.g. Governing Decarbonization Across Municipal Energy Grids"
              />
            )}
          </FormField>

          <FormField label="Subtitle" htmlFor="thesis-subtitle-input">
            {(binding) => (
              <Input
                {...binding}
                data-testid="thesis-subtitle-input"
                value={frontmatter.subtitle ?? ''}
                onChange={(e) => updateFrontmatterField('subtitle', e.target.value)}
                placeholder="Optional subtitle"
              />
            )}
          </FormField>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <FormField label="Author" htmlFor="thesis-author-input">
              {(binding) => (
                <Input
                  {...binding}
                  data-testid="thesis-author-input"
                  value={frontmatter.author ?? ''}
                  onChange={(e) => updateFrontmatterField('author', e.target.value)}
                  placeholder="Your full name"
                />
              )}
            </FormField>
            <FormField label="Date" htmlFor="thesis-date-input">
              {(binding) => (
                <Input
                  {...binding}
                  data-testid="thesis-date-input"
                  value={frontmatter.date ?? ''}
                  onChange={(e) => updateFrontmatterField('date', e.target.value)}
                  placeholder="e.g. May 2026"
                />
              )}
            </FormField>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <FormField label="Institution" htmlFor="thesis-institution-input">
              {(binding) => (
                <Input
                  {...binding}
                  data-testid="thesis-institution-input"
                  value={frontmatter.institution ?? ''}
                  onChange={(e) => updateFrontmatterField('institution', e.target.value)}
                  placeholder="University or Institute"
                />
              )}
            </FormField>
            <FormField label="Department" htmlFor="thesis-department-input">
              {(binding) => (
                <Input
                  {...binding}
                  data-testid="thesis-department-input"
                  value={frontmatter.department ?? ''}
                  onChange={(e) => updateFrontmatterField('department', e.target.value)}
                  placeholder="Department or Faculty"
                />
              )}
            </FormField>
          </div>

          <FormField label="Degree / Submission Note" htmlFor="thesis-degree-input">
            {(binding) => (
              <Input
                {...binding}
                data-testid="thesis-degree-input"
                value={frontmatter.degree ?? ''}
                onChange={(e) => updateFrontmatterField('degree', e.target.value)}
                placeholder="e.g. Submitted in partial fulfillment of the degree of Doctor of Philosophy"
              />
            )}
          </FormField>

          <DisclosurePanel
            title="Abstract & Dedication"
            subtitle={
              frontmatter.abstract?.trim() || frontmatter.dedication?.trim()
                ? 'Added'
                : 'Optional front matter'
            }
          >
            <div className="space-y-3">
              <FormField label="Abstract" htmlFor="thesis-abstract-input">
                {(binding) => (
                  <textarea
                    {...binding}
                    data-testid="thesis-abstract-input"
                    rows={4}
                    value={frontmatter.abstract ?? ''}
                    onChange={(e) => updateFrontmatterField('abstract', e.target.value)}
                    placeholder="Concise thesis abstract placed after the title page…"
                    className="w-full rounded-lg border border-hairline bg-desk px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-accent resize-y"
                  />
                )}
              </FormField>
              <FormField label="Dedication" htmlFor="thesis-dedication-input">
                {(binding) => (
                  <Input
                    {...binding}
                    value={frontmatter.dedication ?? ''}
                    onChange={(e) => updateFrontmatterField('dedication', e.target.value)}
                    placeholder="Optional dedication line"
                  />
                )}
              </FormField>
            </div>
          </DisclosurePanel>
        </section>

        {/* Section 3: Format, Citation Style & Compilation Options */}
        <section className="space-y-3 pt-4 border-t border-hairline">
          <h3 className="text-[11px] font-mono uppercase tracking-[0.06em] text-ink-muted">
            Format &amp; Compilation
          </h3>

          <div className="space-y-1.5">
            <span className="text-xs font-medium text-ink">Output format</span>
            <SegmentedControl<ThesisExportFormat>
              value={format}
              onChange={setFormat}
              ariaLabel="Thesis export format"
              layoutId="thesis-export-format"
              size="sm"
              className="w-full"
              options={FORMAT_OPTIONS.map((opt) => ({
                value: opt.value,
                label: opt.label,
                testId: `thesis-format-${opt.value}`,
              }))}
            />
          </div>

          <FormField
            label="Unified bibliography style (CSL)"
            htmlFor="thesis-csl-style-select"
            hint="Citations across all chapters are remapped to a single deduplicated bibliography."
          >
            {(binding) => (
              <CitationStyleSelect
                id={binding.id}
                testId="thesis-csl-style-select"
                ariaLabel="Unified bibliography style"
                value={cslStyle}
                onChange={setCslStyle}
                cslStylesVersion={customStylesTick}
                align="left"
                size="md"
                fullWidth
                minMenuWidth="w-[320px]"
                className="bg-desk"
              />
            )}
          </FormField>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
            {[
              {
                id: 'title-page',
                label: 'Include Title Page',
                checked: includeTitlePage,
                toggle: () => setIncludeTitlePage((v) => !v),
              },
              {
                id: 'toc',
                label: 'Table of Contents',
                checked: includeTableOfContents,
                toggle: () => setIncludeTableOfContents((v) => !v),
              },
              {
                id: 'num-chapters',
                label: 'Number Chapters (Chapter 1…)',
                checked: numberChapters,
                toggle: () => setNumberChapters((v) => !v),
              },
              {
                id: 'num-sections',
                label: 'Number Sections (1.1, 1.2…)',
                checked: numberSections,
                toggle: () => setNumberSections((v) => !v),
              },
              {
                id: 'unified-bib',
                label: 'Unified Bibliography',
                checked: includeBibliography,
                toggle: () => setIncludeBibliography((v) => !v),
              },
              {
                id: 'page-breaks',
                label: 'Page Break per Chapter',
                checked: pageBreakBetweenChapters,
                toggle: () => setPageBreakBetweenChapters((v) => !v),
              },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                role="checkbox"
                aria-checked={item.checked}
                data-testid={`thesis-option-${item.id}`}
                onClick={item.toggle}
                className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-left text-xs font-medium transition-colors ${
                  item.checked
                    ? 'border-accent/40 bg-accent-tint/35 text-ink'
                    : 'border-hairline bg-desk/50 text-ink-muted hover:text-ink'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`size-4 rounded border flex items-center justify-center shrink-0 ${
                    item.checked
                      ? 'bg-accent border-accent text-paper'
                      : 'border-hairline-strong bg-surface'
                  }`}
                >
                  {item.checked && <Check className="size-3" />}
                </span>
                <span className="truncate">{item.label}</span>
              </button>
            ))}
          </div>
        </section>

        {/* Section 4: Preflight Summary & Warnings */}
        <section
          aria-label="Compilation preflight"
          data-testid="thesis-preflight-card"
          className="rounded-xl border border-hairline bg-desk/60 p-3.5 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-ink">
              <FileText className="size-3.5 text-accent" aria-hidden="true" />
              <span>Preflight Summary</span>
            </div>
            {preflightLoading && <Spinner size="xs" />}
          </div>

          {preflightError ? (
            <p className="text-xs text-signal-error">{preflightError}</p>
          ) : preflight ? (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="rounded-lg bg-surface border border-hairline px-2.5 py-2">
                  <div className="text-[10.5px] text-ink-muted">Chapters</div>
                  <div className="font-mono text-sm font-semibold text-ink tabular-nums">
                    {preflight.chapterCount}
                  </div>
                </div>
                <div className="rounded-lg bg-surface border border-hairline px-2.5 py-2">
                  <div className="text-[10.5px] text-ink-muted">Total Words</div>
                  <div className="font-mono text-sm font-semibold text-ink tabular-nums">
                    {preflight.totalWordCount.toLocaleString()}
                  </div>
                </div>
                <div className="rounded-lg bg-surface border border-hairline px-2.5 py-2">
                  <div className="text-[10.5px] text-ink-muted">Unique Refs</div>
                  <div className="font-mono text-sm font-semibold text-ink tabular-nums">
                    {preflight.uniqueCitationCount}
                  </div>
                </div>
                <div className="rounded-lg bg-surface border border-hairline px-2.5 py-2">
                  <div className="text-[10.5px] text-ink-muted">Duplicates Merged</div>
                  <div className="font-mono text-sm font-semibold text-accent tabular-nums">
                    {preflight.deduplicatedCount}
                  </div>
                </div>
              </div>

              {preflight.warnings.length > 0 && (
                <StatusBanner
                  tone="warn"
                  title="Preflight notes"
                  description={preflight.warnings.join(' ')}
                />
              )}
            </>
          ) : (
            <p className="text-xs text-ink-muted">
              Select at least one chapter above to preview word counts and deduplicated references.
            </p>
          )}
        </section>
      </div>
    </ResponsiveDrawer>
  );
}
