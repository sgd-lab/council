import express from 'express';
import {
  CoherenceAnalyzeRequestSchema,
  CoherenceIssueUpdateRequestSchema,
  type CoherenceErrorEvent,
  type CoherenceProgressEvent,
  type CoherenceRunRecord,
} from '../../src/council/coherenceTypes';
import {
  getLatestCoherenceRunByProject,
  updateCoherenceIssueStatus,
} from '../coherenceDb';
import { getCouncilSession } from '../councilEngine';
import {
  analyzeProjectCoherence,
  computeProjectChaptersHash,
  type AnalyzeProjectCoherenceParams,
  type CoherenceEngineDependencies,
} from '../engine/coherenceEngine';
import { isAbortError } from '../engine/featureRuntime';
import { computeContentSha256, getProjectWithChapters } from '../projectsDb';

export interface CoherenceRouterOptions {
  analyzeFn?: (
    params: AnalyzeProjectCoherenceParams,
    onProgress?: (event: CoherenceProgressEvent) => void,
    deps?: CoherenceEngineDependencies,
  ) => Promise<CoherenceRunRecord>;
  engineDeps?: CoherenceEngineDependencies;
}

function writeSseEvent(
  res: express.Response,
  eventName: 'progress' | 'done' | 'error',
  payload: CoherenceProgressEvent | CoherenceErrorEvent,
): boolean {
  if (res.writableEnded || res.destroyed) return false;
  try {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    const flushable = res as express.Response & { flush?: () => void };
    if (typeof flushable.flush === 'function') {
      flushable.flush();
    }
    return true;
  } catch {
    return false;
  }
}

export function createCoherenceRouter(options: CoherenceRouterOptions = {}): express.Router {
  const router = express.Router();
  const runAnalyze = options.analyzeFn ?? analyzeProjectCoherence;
  const loadProject = options.engineDeps?.loadProject ?? getProjectWithChapters;
  const loadMarkdown =
    options.engineDeps?.loadChapterMarkdown ??
    ((sessionId: string) => getCouncilSession(sessionId)?.report?.markdown ?? '');

  // POST /api/coherence/:projectId/analyze — SSE stream (or JSON when ?stream=0) with cooperative AbortController
  router.post('/:projectId/analyze', async (req, res) => {
    const projectId = String(req.params.projectId ?? '').trim();
    if (!projectId) {
      res.status(400).json({ error: 'projectId is required.' });
      return;
    }

    const parsed = CoherenceAnalyzeRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid coherence analysis request.',
        issues: parsed.error.issues,
      });
      return;
    }

    const project = loadProject(projectId);
    if (!project) {
      res.status(404).json({ error: `Project "${projectId}" not found.` });
      return;
    }
    if (project.chapters.length === 0) {
      res.status(400).json({
        error: 'Project has no chapters to analyze. Add at least one chapter first.',
      });
      return;
    }

    const wantJson =
      req.query.stream === '0' ||
      (typeof req.headers.accept === 'string' &&
        req.headers.accept.includes('application/json') &&
        !req.headers.accept.includes('text/event-stream'));

    const abortController = new AbortController();
    let clientClosed = false;

    const handleDisconnect = () => {
      if (res.writableEnded) return;
      clientClosed = true;
      if (!abortController.signal.aborted) {
        abortController.abort(new Error('Client disconnected from coherence stream.'));
      }
    };

    req.on('aborted', handleDisconnect);
    res.on('close', handleDisconnect);
    res.on('error', handleDisconnect);

    if (wantJson) {
      try {
        const run = await runAnalyze(
          {
            projectId,
            modelId: parsed.data.modelId,
            bypassCache: parsed.data.bypassCache,
            offlineOnly: parsed.data.offlineOnly,
            signal: abortController.signal,
          },
          undefined,
          options.engineDeps,
        );
        if (!res.writableEnded) {
          res.status(200).json({ ok: true, run });
        }
      } catch (err) {
        if (!res.writableEnded) {
          const aborted = isAbortError(err) || abortController.signal.aborted;
          res.status(aborted ? 499 : 500).json({
            error:
              err instanceof Error ? err.message : 'Unable to complete coherence analysis.',
            aborted,
          });
        }
      } finally {
        req.off('aborted', handleDisconnect);
        res.off('close', handleDisconnect);
        res.off('error', handleDisconnect);
      }
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    const heartbeat = setInterval(() => {
      if (clientClosed || res.writableEnded || res.destroyed) return;
      try {
        res.write(': keep-alive\n\n');
      } catch {
        handleDisconnect();
      }
    }, 15_000);
    heartbeat.unref?.();

    let doneEmitted = false;
    try {
      const run = await runAnalyze(
        {
          projectId,
          modelId: parsed.data.modelId,
          bypassCache: parsed.data.bypassCache,
          offlineOnly: parsed.data.offlineOnly,
          signal: abortController.signal,
        },
        (progressEvent) => {
          if (clientClosed || abortController.signal.aborted) return;
          const eventName = progressEvent.stage === 'done' ? 'done' : 'progress';
          if (eventName === 'done') doneEmitted = true;
          writeSseEvent(res, eventName, progressEvent);
        },
        options.engineDeps,
      );

      if (!doneEmitted && !clientClosed && !abortController.signal.aborted && !res.writableEnded) {
        writeSseEvent(res, 'done', {
          stage: 'done',
          percent: 100,
          message: 'Coherence analysis complete.',
          run,
        });
      }
    } catch (err) {
      if (!clientClosed && !res.writableEnded && !res.destroyed) {
        const aborted = isAbortError(err) || abortController.signal.aborted;
        writeSseEvent(res, 'error', {
          error: err instanceof Error ? err.message : 'Coherence analysis failed.',
          aborted,
        });
      }
    } finally {
      clearInterval(heartbeat);
      req.off('aborted', handleDisconnect);
      res.off('close', handleDisconnect);
      res.off('error', handleDisconnect);
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    }
  });

  // GET /api/coherence/:projectId/latest — Fetch latest saved run + staleness flag
  router.get('/:projectId/latest', (req, res) => {
    const projectId = String(req.params.projectId ?? '').trim();
    if (!projectId) {
      res.status(400).json({ error: 'projectId is required.' });
      return;
    }

    const project = loadProject(projectId);
    if (!project) {
      res.status(404).json({ error: `Project "${projectId}" not found.` });
      return;
    }

    try {
      const run = getLatestCoherenceRunByProject(projectId);
      let stale = false;
      if (run && project.chapters.length > 0) {
        const ordered = [...project.chapters].sort((a, b) => a.orderIndex - b.orderIndex);
        const liveHash = computeProjectChaptersHash(
          ordered.map((ch) => ({
            chapterId: ch.id,
            orderIndex: ch.orderIndex,
            contentHash: computeContentSha256(loadMarkdown(ch.sessionId) ?? ''),
          })),
        );
        stale = liveHash !== run.chaptersHash;
      }

      res.json({
        ok: true,
        project: {
          id: project.id,
          title: project.title,
          kind: project.kind,
          chapterCount: project.chapters.length,
        },
        run,
        stale,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load latest coherence run.',
      });
    }
  });

  // PATCH /api/coherence/:runId/issue/:issueId — Mark issue resolved / ignored / open
  router.patch('/:runId/issue/:issueId', (req, res) => {
    const runId = String(req.params.runId ?? '').trim();
    const issueId = String(req.params.issueId ?? '').trim();
    if (!runId || !issueId) {
      res.status(400).json({ error: 'runId and issueId are required.' });
      return;
    }

    const parsed = CoherenceIssueUpdateRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid issue update payload.',
        issues: parsed.error.issues,
      });
      return;
    }

    try {
      const updated = updateCoherenceIssueStatus(runId, issueId, parsed.data);
      if (!updated) {
        res.status(404).json({ error: 'Coherence run or issue not found.' });
        return;
      }
      res.json({
        ok: true,
        run: updated.run,
        issue: updated.issue,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to update coherence issue.',
      });
    }
  });

  return router;
}
