import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  addProjectChapter,
  ChapterHashConflictError,
  computeContentSha256,
  countTextWords,
  createProject,
  DEFAULT_FEATURE_CACHE_MAX_BYTES,
  deleteProject,
  deleteProjectChapter,
  getProjectById,
  getProjectChapterById,
  getProjectWithChapters,
  listProjectChapters,
  listProjects,
  PROJECT_KINDS,
  pruneFeatureCache,
  reorderProjectChapters,
  updateChapterContentHashAtomic,
  updateProject,
  updateProjectChapter,
  type ProjectKind,
} from '../projectsDb';
import { featureRuntime } from '../engine/featureRuntime';
import {
  createCouncilSession,
  getCouncilSession,
  removeCouncilSession,
  updateReportMarkdown,
} from '../councilEngine';
import { loadCouncilSession } from '../workspaceStore';
import {
  compileWholeThesisArtifact,
  compileWholeThesisBundle,
  toThesisPreflightSummary,
  type ThesisChapterInput,
} from '../engine/thesisCompiler';
import { isCslStyleId } from '../../src/council/cslFormatter';
import {
  findMatchesInText,
  replaceAllMatchesInText,
  type ChapterFindSummary,
} from '../../src/council/findReplaceEngine';
import {
  getSessionWritingGoal,
  hydrateCustomCslStylesIntoFormatter,
  setSessionWritingGoal,
} from '../customCslStore';
import type { CslStyleId, ThesisFrontmatter } from '../../src/council/types';

const ProjectKindSchema = z.enum(PROJECT_KINDS);

const ProjectMetadataSchema = z.record(z.string(), z.unknown());

const ListProjectsQuerySchema = z.object({
  kind: ProjectKindSchema.optional(),
  search: z.string().trim().max(200).optional(),
  sessionId: z.string().trim().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(10_000).optional(),
});

const InitialChapterInputSchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  sessionId: z.string().trim().min(1).max(200).optional(),
  createSession: z.boolean().optional(),
  title: z.string().trim().min(1).max(300),
  wordCount: z.number().int().min(0).max(10_000_000).optional(),
  content: z.string().optional(),
  contentHash: z.string().trim().max(128).optional(),
});

const CreateProjectBodySchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  title: z.string().trim().min(1).max(300),
  kind: ProjectKindSchema.optional(),
  metadata: ProjectMetadataSchema.optional(),
  chapters: z.array(InitialChapterInputSchema).max(100).optional(),
});

const UpdateProjectBodySchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  kind: ProjectKindSchema.optional(),
  metadata: ProjectMetadataSchema.optional(),
  mergeMetadata: z.boolean().optional(),
});

const AddChapterBodySchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  sessionId: z.string().trim().min(1).max(200).optional(),
  createSession: z.boolean().optional(),
  title: z.string().trim().min(1).max(300),
  orderIndex: z.number().int().min(0).max(100_000).optional(),
  wordCount: z.number().int().min(0).max(10_000_000).optional(),
  content: z.string().optional(),
  contentHash: z.string().trim().max(128).optional(),
});

const UpdateChapterBodySchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  sessionId: z.string().trim().min(1).max(200).optional(),
  wordCount: z.number().int().min(0).max(10_000_000).optional(),
  content: z.string().optional(),
  contentHash: z.string().trim().min(1).max(128).optional(),
  expectedPrevHash: z.string().trim().max(128).optional(),
});

const ReorderChaptersBodySchema = z.object({
  chapterIds: z.array(z.string().trim().min(1).max(120)).min(1).max(500),
});

const PruneCacheBodySchema = z.object({
  maxBytes: z.number().int().min(0).max(2 * 1024 * 1024 * 1024).optional(),
});

const ThesisFrontmatterSchema = z.object({
  title: z.string().trim().min(1, 'Thesis title is required.').max(240),
  subtitle: z.string().trim().max(300).optional(),
  author: z.string().trim().max(200).optional(),
  institution: z.string().trim().max(240).optional(),
  department: z.string().trim().max(240).optional(),
  degree: z.string().trim().max(200).optional(),
  date: z.string().trim().max(120).optional(),
  abstract: z.string().trim().max(12_000).optional(),
  dedication: z.string().trim().max(2000).optional(),
});

const ThesisChapterSelectionSchema = z.object({
  chapterId: z.string().trim().min(1).max(160).optional(),
  sessionId: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(300).optional(),
});

const ThesisExportRequestSchema = z.object({
  projectId: z.string().trim().min(1).max(160).optional(),
  chapters: z.array(ThesisChapterSelectionSchema).max(100).optional(),
  frontmatter: ThesisFrontmatterSchema,
  format: z.enum(['docx', 'tex', 'typ', 'md']).default('docx'),
  cslStyle: z
    .string()
    .trim()
    .max(120)
    .refine((v) => isCslStyleId(v), 'Unsupported citation style.')
    .default('apa'),
  includeTitlePage: z.boolean().default(true),
  includeTableOfContents: z.boolean().default(true),
  numberChapters: z.boolean().default(true),
  numberSections: z.boolean().default(true),
  includeBibliography: z.boolean().default(true),
  pageBreakBetweenChapters: z.boolean().default(true),
  saveFrontmatter: z.boolean().optional(),
});

const ProjectFindBodySchema = z.object({
  query: z.string().min(1, 'Search query is required.').max(240),
  caseSensitive: z.boolean().optional(),
  wholeWord: z.boolean().optional(),
  useRegex: z.boolean().optional(),
});

const ProjectReplaceBodySchema = ProjectFindBodySchema.extend({
  replacement: z.string().max(4000),
  chapterSessionIds: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
});

const ProjectReplaceUndoBodySchema = z.object({
  snapshots: z
    .array(
      z.object({
        sessionId: z.string().trim().min(1).max(200),
        previousMarkdown: z.string().max(2_000_000),
      }),
    )
    .min(1)
    .max(100),
});

const SessionWritingGoalBodySchema = z.object({
  targetWords: z.number().int().min(0).max(2_000_000),
});

function formatZodError(err: z.ZodError): string {
  const first = err.issues[0];
  if (!first) return 'Invalid request payload.';
  const path = first.path.length > 0 ? `${first.path.join('.')}: ` : '';
  return `${path}${first.message}`;
}

function sendValidationError(res: Response, err: z.ZodError): void {
  res.status(400).json({
    error: formatZodError(err),
    issues: err.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    })),
  });
}

function getParamString(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return (value[0] ?? '').trim();
  return (value ?? '').trim();
}

function resolveSessionMetrics(sessionId: string): {
  wordCount: number;
  contentHash: string;
} {
  const session = getCouncilSession(sessionId);
  if (!session) {
    return { wordCount: 0, contentHash: '' };
  }
  const markdown = session.report?.markdown ?? '';
  const wordCount =
    typeof session.report?.wordCount === 'number' && session.report.wordCount >= 0
      ? session.report.wordCount
      : countTextWords(markdown);
  const contentHash = markdown ? computeContentSha256(markdown) : '';
  return { wordCount, contentHash };
}

function ensureChapterSession(params: {
  sessionId?: string;
  createSession?: boolean;
  chapterTitle: string;
  projectTitle: string;
}): { sessionId: string; createdSessionId: string | null } {
  if (params.sessionId && !params.createSession) {
    return { sessionId: params.sessionId, createdSessionId: null };
  }
  const created = createCouncilSession({
    title: params.chapterTitle,
    researchBrief: `Chapter "${params.chapterTitle}" in project "${params.projectTitle}".`,
    autoRun: false,
    skipPresetWorkers: true,
  });
  return { sessionId: created.id, createdSessionId: created.id };
}

export function createProjectsRouter(): Router {
  const router = Router();

  // ── Cache telemetry & manual LRU pruning ───────────────────────────────────
  router.get('/cache/stats', (_req: Request, res: Response) => {
    try {
      const stats = featureRuntime.getDetailedStats();
      res.json({
        ok: true,
        stats,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to read scholarly feature cache stats.',
      });
    }
  });

  router.post('/cache/prune', (req: Request, res: Response) => {
    const parsed = PruneCacheBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    try {
      const maxBytes = parsed.data.maxBytes ?? DEFAULT_FEATURE_CACHE_MAX_BYTES;
      const pruneResult = pruneFeatureCache(maxBytes);
      const stats = featureRuntime.getDetailedStats();
      res.json({
        ok: true,
        pruneResult,
        stats,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to prune scholarly feature cache.',
      });
    }
  });

  // ── Projects CRUD ──────────────────────────────────────────────────────────
  router.get('/', (req: Request, res: Response) => {
    const parsed = ListProjectsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    try {
      const { kind, search, sessionId, limit, offset } = parsed.data;
      const projects = listProjects({
        kind: kind as ProjectKind | undefined,
        search,
        sessionId,
        limit,
        offset,
      });
      res.json({
        ok: true,
        projects,
        total: projects.length,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to list projects.',
      });
    }
  });

  router.post('/', (req: Request, res: Response) => {
    const parsed = CreateProjectBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    let createdProjectId: string | null = null;
    const createdSessionIds: string[] = [];
    try {
      const project = createProject({
        id: parsed.data.id,
        title: parsed.data.title,
        kind: parsed.data.kind ?? 'paper',
        metadata: parsed.data.metadata,
      });
      createdProjectId = project.id;

      if (parsed.data.chapters && parsed.data.chapters.length > 0) {
        for (const ch of parsed.data.chapters) {
          const { sessionId, createdSessionId } = ensureChapterSession({
            sessionId: ch.sessionId,
            createSession: ch.createSession ?? !ch.sessionId,
            chapterTitle: ch.title,
            projectTitle: project.title,
          });
          if (createdSessionId) createdSessionIds.push(createdSessionId);

          const sessionMetrics =
            ch.content === undefined && ch.contentHash === undefined && ch.wordCount === undefined
              ? resolveSessionMetrics(sessionId)
              : null;

          addProjectChapter(project.id, {
            id: ch.id,
            sessionId,
            title: ch.title,
            content: ch.content,
            wordCount: ch.wordCount ?? sessionMetrics?.wordCount,
            contentHash: ch.contentHash ?? sessionMetrics?.contentHash,
          });
        }
      }

      const full = getProjectWithChapters(project.id);
      res.status(201).json({
        ok: true,
        project: full,
        createdSessionIds,
      });
    } catch (err) {
      if (createdProjectId) {
        try {
          deleteProject(createdProjectId);
        } catch {
          // best-effort rollback
        }
      }
      for (const sid of createdSessionIds) {
        try {
          removeCouncilSession(sid);
        } catch {
          // best-effort rollback
        }
      }
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to create project.',
      });
    }
  });

  router.get('/:projectId', (req: Request, res: Response) => {
    const projectId = getParamString(req.params.projectId);
    if (!projectId) {
      res.status(400).json({ error: 'Project ID is required.' });
      return;
    }
    try {
      const project = getProjectWithChapters(projectId);
      if (!project) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      res.json({ ok: true, project });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load project.',
      });
    }
  });

  router.patch('/:projectId', (req: Request, res: Response) => {
    const projectId = getParamString(req.params.projectId);
    if (!projectId) {
      res.status(400).json({ error: 'Project ID is required.' });
      return;
    }
    const parsed = UpdateProjectBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    try {
      const updated = updateProject(projectId, {
        title: parsed.data.title,
        kind: parsed.data.kind,
        metadata: parsed.data.metadata,
        replaceMetadata: parsed.data.mergeMetadata === false,
      });
      if (!updated) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      const full = getProjectWithChapters(projectId);
      res.json({ ok: true, project: full });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to update project.',
      });
    }
  });

  router.delete('/:projectId', (req: Request, res: Response) => {
    const projectId = getParamString(req.params.projectId);
    if (!projectId) {
      res.status(400).json({ error: 'Project ID is required.' });
      return;
    }
    try {
      const deleted = deleteProject(projectId);
      if (!deleted) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      res.json({ ok: true, deleted: true, projectId });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to delete project.',
      });
    }
  });

  // ── Chapters CRUD & Reorder ────────────────────────────────────────────────
  router.get('/:projectId/chapters', (req: Request, res: Response) => {
    const projectId = getParamString(req.params.projectId);
    if (!projectId) {
      res.status(400).json({ error: 'Project ID is required.' });
      return;
    }
    try {
      const project = getProjectById(projectId);
      if (!project) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      const chapters = listProjectChapters(projectId);
      res.json({ ok: true, chapters });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to list chapters.',
      });
    }
  });

  router.post('/:projectId/chapters', (req: Request, res: Response) => {
    const projectId = getParamString(req.params.projectId);
    if (!projectId) {
      res.status(400).json({ error: 'Project ID is required.' });
      return;
    }
    const parsed = AddChapterBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    let createdSessionId: string | null = null;
    try {
      const project = getProjectById(projectId);
      if (!project) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }

      const ensured = ensureChapterSession({
        sessionId: parsed.data.sessionId,
        createSession: parsed.data.createSession ?? !parsed.data.sessionId,
        chapterTitle: parsed.data.title,
        projectTitle: project.title,
      });
      const sessionId = ensured.sessionId;
      createdSessionId = ensured.createdSessionId;

      const sessionMetrics =
        parsed.data.content === undefined &&
        parsed.data.contentHash === undefined &&
        parsed.data.wordCount === undefined
          ? resolveSessionMetrics(sessionId)
          : null;

      const chapter = addProjectChapter(projectId, {
        id: parsed.data.id,
        sessionId,
        title: parsed.data.title,
        orderIndex: parsed.data.orderIndex,
        content: parsed.data.content,
        wordCount: parsed.data.wordCount ?? sessionMetrics?.wordCount,
        contentHash: parsed.data.contentHash ?? sessionMetrics?.contentHash,
      });

      const full = getProjectWithChapters(projectId);
      res.status(201).json({
        ok: true,
        chapter,
        createdSessionId,
        project: full,
      });
    } catch (err) {
      if (createdSessionId) {
        try {
          removeCouncilSession(createdSessionId);
        } catch {
          // best-effort rollback
        }
      }
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to add chapter.',
      });
    }
  });

  router.put('/:projectId/chapters/reorder', (req: Request, res: Response) => {
    const projectId = getParamString(req.params.projectId);
    if (!projectId) {
      res.status(400).json({ error: 'Project ID is required.' });
      return;
    }
    const parsed = ReorderChaptersBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    try {
      const project = getProjectById(projectId);
      if (!project) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      const chapters = reorderProjectChapters(projectId, parsed.data.chapterIds);
      const full = getProjectWithChapters(projectId);
      res.json({
        ok: true,
        chapters,
        project: full,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to reorder chapters.',
      });
    }
  });

  router.patch('/:projectId/chapters/:chapterId', (req: Request, res: Response) => {
    const projectId = getParamString(req.params.projectId);
    const chapterId = getParamString(req.params.chapterId);
    if (!projectId || !chapterId) {
      res.status(400).json({ error: 'Project ID and Chapter ID are required.' });
      return;
    }
    const parsed = UpdateChapterBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    try {
      const existing = getProjectChapterById(chapterId);
      if (!existing || existing.projectId !== projectId) {
        res.status(404).json({ error: 'Chapter not found in this project.' });
        return;
      }

      const { title, sessionId, wordCount, content, contentHash, expectedPrevHash } = parsed.data;
      let latestChapter = existing;
      let changed = false;

      if (content !== undefined || contentHash !== undefined || expectedPrevHash !== undefined) {
        const atomic = updateChapterContentHashAtomic(chapterId, {
          projectId,
          title,
          sessionId,
          content,
          contentHash,
          wordCount,
          expectedPrevHash,
        });
        if (!atomic) {
          res.status(404).json({ error: 'Chapter not found.' });
          return;
        }
        latestChapter = atomic.chapter;
        changed = atomic.changed;
      } else if (title !== undefined || sessionId !== undefined || wordCount !== undefined) {
        const updatedMeta = updateProjectChapter(projectId, chapterId, {
          title,
          sessionId,
          wordCount,
        });
        if (updatedMeta) {
          latestChapter = updatedMeta;
          changed = true;
        }
      }

      const full = getProjectWithChapters(projectId);
      res.json({
        ok: true,
        changed,
        chapter: latestChapter,
        project: full,
      });
    } catch (err) {
      if (err instanceof ChapterHashConflictError) {
        res.status(409).json({
          error: err.message,
          expectedHash: err.expectedHash,
          actualHash: err.actualHash,
        });
        return;
      }
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to update chapter.',
      });
    }
  });

  router.delete('/:projectId/chapters/:chapterId', (req: Request, res: Response) => {
    const projectId = getParamString(req.params.projectId);
    const chapterId = getParamString(req.params.chapterId);
    if (!projectId || !chapterId) {
      res.status(400).json({ error: 'Project ID and Chapter ID are required.' });
      return;
    }

    try {
      const existing = getProjectChapterById(chapterId);
      if (!existing || existing.projectId !== projectId) {
        res.status(404).json({ error: 'Chapter not found in this project.' });
        return;
      }
      const deleted = deleteProjectChapter(projectId, chapterId);
      if (!deleted) {
        res.status(404).json({ error: 'Chapter not found.' });
        return;
      }
      const full = getProjectWithChapters(projectId);
      res.json({
        ok: true,
        deleted: true,
        chapterId,
        project: full,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to delete chapter.',
      });
    }
  });

  // ── Whole-Thesis Multi-Chapter Compilation (Preflight & Download) ──────────
  function resolveChaptersForThesis(params: {
    projectId?: string;
    chapters?: Array<{ chapterId?: string; sessionId: string; title?: string }>;
  }): ThesisChapterInput[] {
    let entries: Array<{ chapterId?: string; sessionId: string; title?: string }> = [];
    if (params.projectId) {
      const projectChapters = listProjectChapters(params.projectId);
      if (Array.isArray(params.chapters) && params.chapters.length > 0) {
        const allowedSessionIds = new Set(projectChapters.map((c) => c.sessionId));
        entries = params.chapters.filter((entry) => allowedSessionIds.has(entry.sessionId));
      } else {
        entries = projectChapters.map((c) => ({
          chapterId: c.id,
          sessionId: c.sessionId,
          title: c.title,
        }));
      }
    } else if (Array.isArray(params.chapters) && params.chapters.length > 0) {
      entries = params.chapters;
    }

    const resolved: ThesisChapterInput[] = [];
    for (const entry of entries) {
      const session = getCouncilSession(entry.sessionId) ?? loadCouncilSession(entry.sessionId);
      if (!session) continue;
      resolved.push({
        chapterId: entry.chapterId,
        sessionId: session.id,
        title: (entry.title?.trim() || session.report?.title || session.title || 'Untitled Chapter').trim(),
        markdown: session.report?.markdown ?? '',
        evidence: Array.isArray(session.evidence) ? session.evidence : [],
      });
    }
    return resolved;
  }

  router.post('/thesis-export/preview', (req: Request, res: Response) => {
    const parsed = ThesisExportRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    try {
      const data = parsed.data;
      const chapters = resolveChaptersForThesis({
        projectId: data.projectId,
        chapters: data.chapters,
      });
      if (chapters.length === 0) {
        res.status(400).json({ error: 'Select at least one chapter to preview the thesis export.' });
        return;
      }

      hydrateCustomCslStylesIntoFormatter();
      const bundle = compileWholeThesisBundle(
        data.frontmatter as ThesisFrontmatter,
        chapters,
        {
          format: data.format,
          cslStyle: data.cslStyle as CslStyleId,
          includeTitlePage: data.includeTitlePage,
          includeTableOfContents: data.includeTableOfContents,
          numberChapters: data.numberChapters,
          numberSections: data.numberSections,
          includeBibliography: data.includeBibliography,
          pageBreakBetweenChapters: data.pageBreakBetweenChapters,
        },
      );

      res.json({
        ok: true,
        summary: toThesisPreflightSummary(bundle),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to preview thesis export.',
      });
    }
  });

  router.post('/thesis-export', async (req: Request, res: Response) => {
    const parsed = ThesisExportRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    try {
      const data = parsed.data;
      const chapters = resolveChaptersForThesis({
        projectId: data.projectId,
        chapters: data.chapters,
      });
      if (chapters.length === 0) {
        res.status(400).json({ error: 'Select at least one chapter to compile your thesis.' });
        return;
      }

      // Persist title-page frontmatter on the project so it stays filled in on future exports
      if (data.projectId && data.saveFrontmatter !== false) {
        const existingProject = getProjectById(data.projectId);
        if (existingProject) {
          updateProject(data.projectId, {
            metadata: {
              ...existingProject.metadata,
              cslStyle: data.cslStyle,
              thesisFrontmatter: data.frontmatter,
            },
          });
        }
      }

      hydrateCustomCslStylesIntoFormatter();
      const artifact = await compileWholeThesisArtifact(
        data.frontmatter as ThesisFrontmatter,
        chapters,
        {
          format: data.format,
          cslStyle: data.cslStyle as CslStyleId,
          includeTitlePage: data.includeTitlePage,
          includeTableOfContents: data.includeTableOfContents,
          numberChapters: data.numberChapters,
          numberSections: data.numberSections,
          includeBibliography: data.includeBibliography,
          pageBreakBetweenChapters: data.pageBreakBetweenChapters,
        },
      );

      res.setHeader('Content-Type', artifact.contentType);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', `attachment; filename="${artifact.filename}"`);
      res.setHeader('X-Council-Thesis-Chapters', String(artifact.summary.chapterCount));
      res.setHeader('X-Council-Thesis-Words', String(artifact.summary.totalWordCount));
      res.setHeader('X-Council-Thesis-Refs', String(artifact.summary.uniqueCitationCount));
      res.send(artifact.buffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to compile whole thesis export.',
      });
    }
  });

  // ── Per-Session Word-Count Goal Persistence ────────────────────────────────
  router.get('/goals/:sessionId', (req: Request, res: Response) => {
    const sessionId = getParamString(req.params.sessionId);
    if (!sessionId) {
      res.status(400).json({ error: 'sessionId is required.' });
      return;
    }
    try {
      const goal = getSessionWritingGoal(sessionId);
      res.json({
        ok: true,
        sessionId: goal.sessionId,
        targetWords: goal.targetWords,
        updatedAt: goal.updatedAt,
        goal,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load writing goal.',
      });
    }
  });

  router.put('/goals/:sessionId', (req: Request, res: Response) => {
    const sessionId = getParamString(req.params.sessionId);
    if (!sessionId) {
      res.status(400).json({ error: 'sessionId is required.' });
      return;
    }
    const parsed = SessionWritingGoalBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    try {
      const goal = setSessionWritingGoal(sessionId, parsed.data.targetWords);
      res.json({
        ok: true,
        sessionId: goal.sessionId,
        targetWords: goal.targetWords,
        updatedAt: goal.updatedAt,
        goal,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to save writing goal.',
      });
    }
  });

  // ── Cross-Chapter Find & Replace ───────────────────────────────────────────
  router.post('/:projectId/find', (req: Request, res: Response) => {
    const projectId = getParamString(req.params.projectId);
    const project = getProjectWithChapters(projectId);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const parsed = ProjectFindBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const { query, caseSensitive, wholeWord, useRegex } = parsed.data;
    const chapterResults: Array<ChapterFindSummary & { orderIndex: number }> = [];
    let totalMatches = 0;

    for (const ch of project.chapters) {
      const session = getCouncilSession(ch.sessionId) ?? loadCouncilSession(ch.sessionId);
      const md = session?.report?.markdown ?? '';
      const found = findMatchesInText(md, query, { caseSensitive, wholeWord, useRegex }, 200);
      if (found.error) {
        res.status(400).json({ error: found.error });
        return;
      }
      totalMatches += found.matches.length;
      chapterResults.push({
        sessionId: ch.sessionId,
        chapterId: ch.id,
        title: ch.title || session?.title || 'Untitled Chapter',
        orderIndex: ch.orderIndex,
        matchCount: found.matches.length,
        matches: found.matches.slice(0, 60),
      });
    }

    res.json({
      ok: true,
      projectId,
      totalMatches,
      chapters: chapterResults,
    });
  });

  router.post('/:projectId/replace', (req: Request, res: Response) => {
    const projectId = getParamString(req.params.projectId);
    const project = getProjectWithChapters(projectId);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const parsed = ProjectReplaceBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const { query, replacement, caseSensitive, wholeWord, useRegex, chapterSessionIds } = parsed.data;
    const allowedSet = chapterSessionIds ? new Set(chapterSessionIds) : null;

    const undoSnapshots: Array<{
      chapterId: string;
      sessionId: string;
      title: string;
      previousMarkdown: string;
      replacementCount: number;
    }> = [];
    const updatedChapters: Array<{ sessionId: string; title: string; replacedCount: number; markdown: string }> = [];
    let totalReplacements = 0;

    for (const ch of project.chapters) {
      if (allowedSet && !allowedSet.has(ch.sessionId)) continue;
      const session = getCouncilSession(ch.sessionId) ?? loadCouncilSession(ch.sessionId);
      if (!session) continue;
      const currentMd = session.report?.markdown ?? '';
      const result = replaceAllMatchesInText(currentMd, query, replacement, {
        caseSensitive,
        wholeWord,
        useRegex,
      });
      if (result.error) {
        res.status(400).json({ error: result.error });
        return;
      }
      if (result.replacedCount > 0 && result.nextText !== currentMd) {
        const title = ch.title || session.title;
        undoSnapshots.push({
          chapterId: ch.id,
          sessionId: session.id,
          title,
          previousMarkdown: currentMd,
          replacementCount: result.replacedCount,
        });
        updateReportMarkdown(session, result.nextText, session.report?.title || ch.title);
        updateProjectChapter(projectId, ch.id, {
          wordCount: countTextWords(result.nextText),
          contentHash: computeContentSha256(result.nextText),
        });
        totalReplacements += result.replacedCount;
        updatedChapters.push({
          sessionId: session.id,
          title,
          replacedCount: result.replacedCount,
          markdown: result.nextText,
        });
      }
    }

    res.json({
      ok: true,
      projectId,
      totalReplacements,
      totalReplaced: totalReplacements,
      affectedChapters: updatedChapters.length,
      affectedChapterCount: updatedChapters.length,
      updatedChapters,
      undoSnapshots,
    });
  });

  router.post('/:projectId/replace/undo', (req: Request, res: Response) => {
    const projectId = getParamString(req.params.projectId);
    const project = getProjectWithChapters(projectId);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const parsed = ProjectReplaceUndoBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const projectSessionIds = new Set(project.chapters.map((c) => c.sessionId));
    const chapterBySession = new Map(project.chapters.map((c) => [c.sessionId, c]));
    let restoredCount = 0;

    for (const snap of parsed.data.snapshots) {
      if (!projectSessionIds.has(snap.sessionId)) continue;
      const session = getCouncilSession(snap.sessionId) ?? loadCouncilSession(snap.sessionId);
      if (!session) continue;
      updateReportMarkdown(session, snap.previousMarkdown, session.report?.title || session.title);
      const ch = chapterBySession.get(snap.sessionId);
      if (ch) {
        updateProjectChapter(projectId, ch.id, {
          wordCount: countTextWords(snap.previousMarkdown),
          contentHash: computeContentSha256(snap.previousMarkdown),
        });
      }
      restoredCount += 1;
    }

    res.json({ ok: true, restoredCount });
  });

  return router;
}
