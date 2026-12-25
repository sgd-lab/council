import express from 'express';
import {
  ExtractTermRequestSchema,
  ScanDraftRequestSchema,
  UpdateCanonicalTermRequestSchema,
} from '../../src/council/termDriftTypes';
import { suggestConstructTermsFromMarkdown } from '../../src/council/termDriftScanner';
import { getCouncilSession } from '../councilEngine';
import { isAbortError } from '../engine/featureRuntime';
import {
  extractTermDefinitions,
  timedScanSessionDraftForDrift,
  updateCanonicalDefinitionAndReclassify,
  type TermDriftEngineDependencies,
} from '../engine/termDriftEngine';
import {
  deleteTrackedTerm,
  getTrackedTermById,
  listTrackedTermsBySession,
} from '../termDriftDb';

export interface TermDriftRouterOptions {
  engineDeps?: TermDriftEngineDependencies;
}

export function createTermDriftRouter(options: TermDriftRouterOptions = {}): express.Router {
  const router = express.Router();

  // POST /api/terms/extract — extract source definitions & measures for a construct term
  router.post('/extract', async (req, res) => {
    const parsed = ExtractTermRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid term extraction request.',
        issues: parsed.error.issues,
      });
      return;
    }

    const abortController = new AbortController();
    const handleDisconnect = () => {
      if (res.writableEnded) return;
      if (!abortController.signal.aborted) {
        abortController.abort(new Error('Client disconnected during term extraction.'));
      }
    };
    req.on('aborted', handleDisconnect);
    res.on('close', handleDisconnect);

    try {
      const session = getCouncilSession(parsed.data.sessionId) ?? null;
      const result = await extractTermDefinitions(
        {
          sessionId: parsed.data.sessionId,
          session,
          term: parsed.data.term,
          canonicalDefinition: parsed.data.canonicalDefinition,
          canonicalMeasure: parsed.data.canonicalMeasure,
          modelId: parsed.data.modelId,
          offlineOnly: parsed.data.offlineOnly,
          bypassCache: parsed.data.bypassCache,
          signal: abortController.signal,
        },
        options.engineDeps,
      );

      if (res.writableEnded || res.destroyed) return;
      res.json({
        ok: true,
        term: result.term,
        warnings: result.warnings,
        retrievedPassageCount: result.retrievedPassageCount,
        cacheHit: result.cacheHit,
      });
    } catch (err) {
      if (isAbortError(err) || res.writableEnded || res.destroyed) {
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to extract term definitions.',
      });
    } finally {
      req.off('aborted', handleDisconnect);
      res.off('close', handleDisconnect);
    }
  });

  // GET /api/terms/:sessionId — list tracked terms, source definitions, live drift warnings & suggestions
  router.get('/:sessionId', (req, res) => {
    const sessionId = String(req.params.sessionId ?? '').trim();
    if (!sessionId || sessionId.length > 160) {
      res.status(400).json({ error: 'Invalid sessionId parameter.' });
      return;
    }
    try {
      const session = getCouncilSession(sessionId) ?? null;
      const terms = listTrackedTermsBySession(sessionId);
      const draftMarkdown = session?.report.markdown ?? '';
      const { warnings } = timedScanSessionDraftForDrift(draftMarkdown, terms, {
        evidence: session?.evidence,
      });
      const suggestedTerms = suggestConstructTermsFromMarkdown(
        draftMarkdown,
        terms.map((t) => t.term),
        6,
      );
      res.json({
        ok: true,
        sessionId,
        terms,
        warnings,
        suggestedTerms,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to list tracked terms.',
      });
    }
  });

  // PUT /api/terms/:termId/canonical — lock canonical definition & measure and reclassify sources
  router.put('/:termId/canonical', async (req, res) => {
    const termId = String(req.params.termId ?? '').trim();
    if (!termId || termId.length > 160) {
      res.status(400).json({ error: 'Invalid termId parameter.' });
      return;
    }

    const parsed = UpdateCanonicalTermRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid canonical definition payload.',
        issues: parsed.error.issues,
      });
      return;
    }

    const existing = getTrackedTermById(termId);
    if (!existing) {
      res.status(404).json({ error: `Tracked term not found: ${termId}` });
      return;
    }

    const abortController = new AbortController();
    const handleDisconnect = () => {
      if (res.writableEnded) return;
      if (!abortController.signal.aborted) {
        abortController.abort(new Error('Client disconnected during compatibility reclassification.'));
      }
    };
    req.on('aborted', handleDisconnect);
    res.on('close', handleDisconnect);

    try {
      const session = getCouncilSession(existing.sessionId) ?? null;
      const result = await updateCanonicalDefinitionAndReclassify(
        {
          termId,
          canonicalDefinition: parsed.data.canonicalDefinition,
          canonicalMeasure: parsed.data.canonicalMeasure,
          lockedSourceDocId: parsed.data.lockedSourceDocId,
          session,
          modelId: parsed.data.modelId,
          offlineOnly: parsed.data.offlineOnly,
          bypassCache: parsed.data.bypassCache,
          signal: abortController.signal,
        },
        options.engineDeps,
      );

      if (!result) {
        res.status(404).json({ error: `Tracked term not found: ${termId}` });
        return;
      }
      if (res.writableEnded || res.destroyed) return;
      res.json({
        ok: true,
        term: result.term,
        warnings: result.warnings,
        reclassifiedCount: result.reclassifiedCount,
        cacheHits: result.cacheHits,
      });
    } catch (err) {
      if (isAbortError(err) || res.writableEnded || res.destroyed) {
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update canonical definition.',
      });
    } finally {
      req.off('aborted', handleDisconnect);
      res.off('close', handleDisconnect);
    }
  });

  // POST /api/terms/:sessionId/scan-draft — 100% deterministic, zero-LLM draft drift scanner
  router.post('/:sessionId/scan-draft', (req, res) => {
    const sessionId = String(req.params.sessionId ?? '').trim();
    if (!sessionId || sessionId.length > 160) {
      res.status(400).json({ error: 'Invalid sessionId parameter.' });
      return;
    }

    const parsed = ScanDraftRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid draft scan request.',
        issues: parsed.error.issues,
      });
      return;
    }

    try {
      const session = getCouncilSession(sessionId) ?? null;
      const terms = listTrackedTermsBySession(sessionId);
      const { warnings, scanDurationMs } = timedScanSessionDraftForDrift(
        parsed.data.draftMarkdown,
        terms,
        {
          evidence: session?.evidence,
          termIds: parsed.data.termIds,
          ignoredSentenceKeys: parsed.data.ignoredSentenceKeys,
        },
      );

      res.json({
        ok: true,
        sessionId,
        scannedAt: Date.now(),
        scanDurationMs,
        trackedTermCount: terms.length,
        warningCount: warnings.length,
        warnings,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to scan draft for term drift.',
      });
    }
  });

  // DELETE /api/terms/:termId — remove a tracked term and cascade-delete its source definitions
  router.delete('/:termId', (req, res) => {
    const termId = String(req.params.termId ?? '').trim();
    if (!termId || termId.length > 160) {
      res.status(400).json({ error: 'Invalid termId parameter.' });
      return;
    }
    try {
      const deleted = deleteTrackedTerm(termId);
      if (!deleted) {
        res.status(404).json({ error: `Tracked term not found: ${termId}` });
        return;
      }
      res.json({ ok: true, deleted: true, id: termId });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete tracked term.',
      });
    }
  });

  return router;
}
