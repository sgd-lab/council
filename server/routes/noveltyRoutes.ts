import express from 'express';
import {
  NoveltyAnalyzeRequestSchema,
  NoveltyInsertWordingRequestSchema,
  type NoveltyErrorEvent,
  type NoveltyProgressEvent,
  type NoveltyReport,
} from '../../src/council/noveltyTypes';
import {
  getCouncilSession,
  persistAndBroadcastSession,
  updateReportMarkdown,
  withSessionLock,
} from '../councilEngine';
import { isAbortError } from '../engine/featureRuntime';
import {
  analyzeIdeaNovelty,
  type AnalyzeIdeaNoveltyParams,
  type NoveltyEngineDependencies,
} from '../engine/noveltyEngine';
import {
  deleteNoveltyAnalysis,
  getNoveltyAnalysisById,
  listNoveltyAnalysesBySession,
} from '../noveltyDb';

export interface NoveltyRouterOptions {
  analyzeFn?: (
    params: AnalyzeIdeaNoveltyParams,
    onProgress?: (event: NoveltyProgressEvent) => void,
    deps?: NoveltyEngineDependencies,
  ) => Promise<NoveltyReport>;
  engineDeps?: NoveltyEngineDependencies;
}

function writeSseEvent(
  res: express.Response,
  eventName: 'progress' | 'done' | 'error',
  payload: NoveltyProgressEvent | NoveltyErrorEvent,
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

export function formatContributionWordingSection(
  wording: string,
  heading = 'Contribution & Novelty Positioning',
): string {
  const cleanHeading = heading.trim().replace(/^#+\s*/, '') || 'Contribution & Novelty Positioning';
  const cleanWording = wording.trim();
  return `\n\n## ${cleanHeading}\n\n${cleanWording}\n`;
}

export function createNoveltyRouter(options: NoveltyRouterOptions = {}): express.Router {
  const router = express.Router();
  const runAnalyze = options.analyzeFn ?? analyzeIdeaNovelty;

  // POST /api/novelty/analyze — SSE stream with cooperative AbortController on client disconnect
  router.post('/analyze', async (req, res) => {
    const parsed = NoveltyAnalyzeRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid novelty analysis request.',
        issues: parsed.error.issues,
      });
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

    const abortController = new AbortController();
    let clientClosed = false;

    const handleDisconnect = () => {
      // Only abort if the response hasn't finished cleanly
      if (res.writableEnded) return;
      clientClosed = true;
      if (!abortController.signal.aborted) {
        abortController.abort(new Error('Client disconnected from novelty SSE stream.'));
      }
    };

    // Note: In Node.js >= 16, req 'close' fires once the POST body finishes reading.
    // Listen to res 'close' (when !res.writableEnded), req 'aborted', and stream 'error' for actual client disconnect.
    req.on('aborted', handleDisconnect);
    res.on('close', handleDisconnect);
    res.on('error', handleDisconnect);

    // Keep-alive comment heartbeat every 15s for long LLM/citation-graph runs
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
      const report = await runAnalyze(
        {
          sessionId: parsed.data.sessionId,
          rawIdea: parsed.data.rawIdea,
          overrideFacets: parsed.data.overrideFacets,
          modelId: parsed.data.modelId,
          maxCandidates: parsed.data.maxCandidates,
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
        // Guarantee a final `done` frame even if custom analyzeFn didn't emit one
        writeSseEvent(res, 'done', {
          stage: 'done',
          percent: 100,
          message: `Completed novelty audit across ${report.candidates.length} closest papers.`,
          decomposedFacets: report.decomposedFacets,
          searchQueries: report.searchQueries,
          report,
        });
      }
    } catch (err) {
      if (!clientClosed && !res.writableEnded && !res.destroyed) {
        const aborted = isAbortError(err) || abortController.signal.aborted;
        const message = aborted
          ? 'Novelty analysis was cancelled.'
          : err instanceof Error
            ? err.message
            : 'Novelty analysis failed unexpectedly.';
        writeSseEvent(res, 'error', {
          error: message,
          code: aborted ? 'ABORTED' : 'ANALYSIS_ERROR',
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

  // GET /api/novelty/:sessionId — load saved novelty analyses for a session
  router.get('/:sessionId', (req, res) => {
    const sessionId = String(req.params.sessionId ?? '').trim();
    if (!sessionId) {
      res.status(400).json({ error: 'sessionId is required.' });
      return;
    }
    const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 25;
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(100, Math.floor(rawLimit)) : 25;

    try {
      const analyses = listNoveltyAnalysesBySession(sessionId, limit);
      res.json({
        ok: true,
        sessionId,
        analyses,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load novelty analyses.',
      });
    }
  });

  // POST /api/novelty/:id/insert-wording — append contribution statement into active draft
  router.post('/:id/insert-wording', async (req, res) => {
    const analysisId = String(req.params.id ?? '').trim();
    if (!analysisId) {
      res.status(400).json({ error: 'Novelty analysis id is required.' });
      return;
    }

    const parsed = NoveltyInsertWordingRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid insert-wording payload.',
        issues: parsed.error.issues,
      });
      return;
    }

    try {
      const analysis = getNoveltyAnalysisById(analysisId);
      if (!analysis) {
        res.status(404).json({ error: 'Novelty analysis not found.' });
        return;
      }

      const wording = parsed.data.customWording ?? analysis.report.suggestedContributionWording;
      if (!wording.trim()) {
        res.status(400).json({ error: 'No contribution wording available to insert.' });
        return;
      }

      if (parsed.data.sessionId && parsed.data.sessionId !== analysis.sessionId) {
        res.status(403).json({
          error: 'Target session does not match the novelty analysis session.',
        });
        return;
      }
      const targetSessionId = analysis.sessionId;
      const block = formatContributionWordingSection(wording, parsed.data.sectionHeading);

      const updated = await withSessionLock(targetSessionId, () => {
        const session = getCouncilSession(targetSessionId);
        if (!session) return null;
        const currentMarkdown = (session.report?.markdown ?? '').trimEnd();
        const nextMarkdown = currentMarkdown ? `${currentMarkdown}${block}` : block.trimStart();
        const nextSession = updateReportMarkdown(session, nextMarkdown);
        persistAndBroadcastSession(nextSession, true);
        return nextSession;
      });

      if (!updated) {
        res.status(404).json({
          error: `Active report session "${targetSessionId}" was not found.`,
        });
        return;
      }

      res.json({
        ok: true,
        analysisId,
        sessionId: updated.id,
        insertedMarkdown: block.trim(),
        session: updated,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to insert contribution wording into report.',
      });
    }
  });

  // DELETE /api/novelty/:id — remove a saved novelty analysis
  router.delete('/:id', (req, res) => {
    const analysisId = String(req.params.id ?? '').trim();
    if (!analysisId) {
      res.status(400).json({ error: 'Novelty analysis id is required.' });
      return;
    }
    try {
      const deleted = deleteNoveltyAnalysis(analysisId);
      if (!deleted) {
        res.status(404).json({ error: 'Novelty analysis not found.' });
        return;
      }
      res.json({ ok: true, deleted: true, id: analysisId });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete novelty analysis.',
      });
    }
  });

  return router;
}
