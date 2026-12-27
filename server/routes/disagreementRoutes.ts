import express from 'express';
import {
  DisagreementAnalyzeRequestSchema,
  DisagreementInsertDiscussionRequestSchema,
  DisagreementStudyPatchRequestSchema,
  type DisagreementAnalysis,
  type DisagreementErrorEvent,
  type DisagreementProgressEvent,
} from '../../src/council/disagreementTypes';
import {
  getCouncilSession,
  persistAndBroadcastSession,
  updateReportMarkdown,
  withSessionLock,
} from '../councilEngine';
import {
  deleteDisagreementAnalysis,
  getDisagreementAnalysisById,
  listDisagreementAnalysesBySession,
  updateDisagreementAnalysisPayload,
} from '../disagreementDb';
import {
  analyzeStudyDisagreement,
  detectSessionConflictClaims,
  formatDisagreementDiscussionMarkdown,
  recomputeDisagreementOnStudyEdit,
  type AnalyzeStudyDisagreementParams,
  type DisagreementEngineDependencies,
} from '../engine/disagreementEngine';
import { isAbortError } from '../engine/featureRuntime';

export interface DisagreementRouterOptions {
  analyzeFn?: (
    params: AnalyzeStudyDisagreementParams,
    onProgress?: (event: DisagreementProgressEvent) => void,
    deps?: DisagreementEngineDependencies,
  ) => Promise<DisagreementAnalysis>;
  engineDeps?: DisagreementEngineDependencies;
}

function writeSseEvent(
  res: express.Response,
  eventName: 'progress' | 'done' | 'error',
  payload: DisagreementProgressEvent | DisagreementErrorEvent,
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

export function createDisagreementRouter(
  options: DisagreementRouterOptions = {},
): express.Router {
  const router = express.Router();
  const runAnalyze = options.analyzeFn ?? analyzeStudyDisagreement;

  // POST /api/disagreement/analyze — SSE stream with AbortSignal on disconnect
  router.post('/analyze', async (req, res) => {
    const parsed = DisagreementAnalyzeRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid disagreement analysis request.',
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
      if (res.writableEnded) return;
      clientClosed = true;
      if (!abortController.signal.aborted) {
        abortController.abort(new Error('Client disconnected from disagreement SSE stream.'));
      }
    };

    // Node 22: listen to req 'aborted', res 'close' (when !res.writableEnded), and res 'error'.
    req.on('aborted', handleDisconnect);
    res.on('close', handleDisconnect);
    res.on('error', handleDisconnect);

    const heartbeat = setInterval(() => {
      if (clientClosed || res.writableEnded || res.destroyed) return;
      try {
        res.write(': keep-alive\n\n');
      } catch {
        handleDisconnect();
      }
    }, 15_000);
    heartbeat.unref?.();

    try {
      let doneEmitted = false;
      const session = getCouncilSession(parsed.data.sessionId) ?? null;
      const analysis = await runAnalyze(
        {
          session,
          sessionId: parsed.data.sessionId,
          claimText: parsed.data.claimText,
          evidenceIds: parsed.data.evidenceIds,
          studiesOverride: parsed.data.studiesOverride,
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
          message: `Completed disagreement analysis across ${analysis.studies.length} studies.`,
          studyCount: analysis.studies.length,
          hypothesisCount: analysis.hypotheses.length,
          analysis,
        });
      }
    } catch (err) {
      if (!clientClosed && !res.writableEnded && !res.destroyed) {
        const aborted = isAbortError(err) || abortController.signal.aborted;
        const message = aborted
          ? 'Disagreement analysis was cancelled.'
          : err instanceof Error
            ? err.message
            : 'Disagreement analysis failed unexpectedly.';
        writeSseEvent(res, 'error', {
          error: message,
          code: aborted ? 'ABORTED' : 'DISAGREEMENT_ANALYSIS_ERROR',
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

  // GET /api/disagreement/:sessionId — saved analyses + auto-detected candidate conflict claims
  router.get('/:sessionId', (req, res) => {
    const sessionId = String(req.params.sessionId ?? '').trim();
    if (!sessionId) {
      res.status(400).json({ error: 'sessionId is required.' });
      return;
    }

    const rawLimit = Number(req.query.limit ?? 25);
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 25;

    try {
      const analyses = listDisagreementAnalysesBySession(sessionId, limit);
      const session = getCouncilSession(sessionId) ?? null;
      const suggestedClaims = detectSessionConflictClaims(session);
      res.json({
        ok: true,
        sessionId,
        analyses,
        suggestedClaims,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load disagreement analyses.',
      });
    }
  });

  // PATCH /api/disagreement/:id/study — inline study attribute edit with instant zero-LLM recompute
  router.patch('/:id/study', (req, res) => {
    const analysisId = String(req.params.id ?? '').trim();
    if (!analysisId) {
      res.status(400).json({ error: 'Disagreement analysis id is required.' });
      return;
    }

    const parsed = DisagreementStudyPatchRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid study attribute edit payload.',
        issues: parsed.error.issues,
      });
      return;
    }

    const existing = getDisagreementAnalysisById(analysisId);
    if (!existing) {
      res.status(404).json({ error: `Disagreement analysis "${analysisId}" not found.` });
      return;
    }

    try {
      const { analysis: updated, recomputeMs } = recomputeDisagreementOnStudyEdit(
        existing.analysis,
        parsed.data,
      );
      const saved = updateDisagreementAnalysisPayload(analysisId, updated, existing.claimHash);
      if (!saved) {
        res.status(500).json({ error: 'Failed to persist updated disagreement analysis.' });
        return;
      }

      res.json({
        ok: true,
        analysis: saved.analysis,
        recomputeMs,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update study attribute.';
      const status = message.includes('was not found') ? 404 : 400;
      res.status(status).json({ error: message });
    }
  });

  // POST /api/disagreement/:id/insert-discussion — append moderator hypotheses to active report Discussion
  router.post('/:id/insert-discussion', async (req, res) => {
    const analysisId = String(req.params.id ?? '').trim();
    if (!analysisId) {
      res.status(400).json({ error: 'Disagreement analysis id is required.' });
      return;
    }

    const parsed = DisagreementInsertDiscussionRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid insert-discussion request.',
        issues: parsed.error.issues,
      });
      return;
    }

    try {
      const record = getDisagreementAnalysisById(analysisId);
      if (!record) {
        res.status(404).json({ error: `Disagreement analysis "${analysisId}" not found.` });
        return;
      }

      const targetSessionId = parsed.data.sessionId?.trim() || record.sessionId;
      const insertedMarkdown = formatDisagreementDiscussionMarkdown({
        analysis: record.analysis,
        hypothesisIds: parsed.data.hypothesisIds,
        sectionHeading: parsed.data.sectionHeading,
        includeStudyTable: parsed.data.includeStudyTable,
      });

      const updated = await withSessionLock(targetSessionId, () => {
        const session = getCouncilSession(targetSessionId);
        if (!session) return null;
        const currentMarkdown = (session.report?.markdown ?? '').trimEnd();
        const nextMarkdown = currentMarkdown
          ? `${currentMarkdown}${insertedMarkdown}`
          : insertedMarkdown.trimStart();
        const nextSession = updateReportMarkdown(session, nextMarkdown);
        persistAndBroadcastSession(nextSession, true);
        return nextSession;
      });

      if (!updated) {
        res.status(404).json({ error: `Session "${targetSessionId}" not found.` });
        return;
      }

      res.json({
        ok: true,
        analysisId: record.id,
        sessionId: updated.id,
        insertedMarkdown: insertedMarkdown.trim(),
        session: updated,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to insert discussion into report.',
      });
    }
  });

  // DELETE /api/disagreement/:id — remove a saved disagreement analysis
  router.delete('/:id', (req, res) => {
    const analysisId = String(req.params.id ?? '').trim();
    if (!analysisId) {
      res.status(400).json({ error: 'Disagreement analysis id is required.' });
      return;
    }
    const deleted = deleteDisagreementAnalysis(analysisId);
    if (!deleted) {
      res.status(404).json({ error: `Disagreement analysis "${analysisId}" not found.` });
      return;
    }
    res.json({ ok: true, deleted: true, id: analysisId });
  });

  return router;
}
