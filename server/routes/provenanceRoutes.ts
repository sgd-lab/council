import express from 'express';
import { z } from 'zod';
import {
  deleteClaimReview,
  hasCouncilSessionInDb,
  listClaimReviews,
  loadCouncilSessionFromDb,
  upsertClaimReview,
} from '../chatsDb';
import { getCouncilSession } from '../councilEngine';
import { buildSentenceProvenance, getClaimContradictions } from '../engine/claimProvenance';
import type { CouncilSession } from '../../src/council/types';

const ClaimReviewPutSchema = z.object({
  sentenceHash: z.string().trim().min(1).max(128),
  sentenceText: z.string().trim().min(1).max(4000),
  decision: z.enum(['approved', 'rejected', 'needs_revision']),
  note: z.string().max(2000).optional().nullable(),
  reviewer: z.string().trim().min(1).max(120).optional(),
  evidenceIds: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
});

function resolveSession(id: string): CouncilSession | null {
  const cleanId = id.trim();
  if (!cleanId) return null;
  if (hasCouncilSessionInDb(cleanId)) {
    const dbSession = loadCouncilSessionFromDb(cleanId);
    if (dbSession) {
      const mem = getCouncilSession(cleanId);
      if (mem && (mem.report?.revision ?? 0) >= (dbSession.report?.revision ?? 0)) {
        return mem;
      }
      return dbSession;
    }
  }
  return getCouncilSession(cleanId) ?? null;
}

export function createProvenanceRouter(options?: {
  sessionResolver?: (id: string) => CouncilSession | null;
}): express.Router {
  const router = express.Router();
  const getSession = options?.sessionResolver ?? resolveSession;

  router.get('/api/councils/:id/provenance', (req, res) => {
    const session = getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const includeNonFactual =
      req.query.includeNonFactual === '1' || req.query.includeNonFactual === 'true';
    try {
      const provenance = buildSentenceProvenance(session, { includeNonFactual });
      res.json(provenance);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to compute claim provenance.',
      });
    }
  });

  router.get('/api/councils/:id/claims/:claimId/contradictions', (req, res) => {
    const session = getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const claimId = String(req.params.claimId ?? '').trim();
    if (!claimId) {
      res.status(400).json({ error: 'claimId is required.' });
      return;
    }
    try {
      const contradictions = getClaimContradictions(session, claimId);
      if (!contradictions) {
        res.status(404).json({ error: `Claim "${claimId}" not found in current report.` });
        return;
      }
      res.json(contradictions);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to inspect contradicting evidence.',
      });
    }
  });

  router.get('/api/councils/:id/claim-reviews', (req, res) => {
    const session = getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const decisionParam = typeof req.query.decision === 'string' ? req.query.decision.trim() : '';
      const validDecision =
        decisionParam === 'approved' ||
        decisionParam === 'rejected' ||
        decisionParam === 'needs_revision'
          ? decisionParam
          : undefined;
      const allReviews = hasCouncilSessionInDb(session.id) ? listClaimReviews(session.id) : [];
      const filtered = validDecision
        ? allReviews.filter((r) => r.decision === validDecision)
        : allReviews;
      res.json({
        councilId: session.id,
        reviews: filtered,
        counts: {
          approved: allReviews.filter((r) => r.decision === 'approved').length,
          rejected: allReviews.filter((r) => r.decision === 'rejected').length,
          needsRevision: allReviews.filter((r) => r.decision === 'needs_revision').length,
          total: allReviews.length,
        },
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load claim reviews.',
      });
    }
  });

  router.put('/api/councils/:id/claim-reviews/:claimId', (req, res) => {
    const councilId = String(req.params.id ?? '').trim();
    const claimId = String(req.params.claimId ?? '').trim();
    const session = getSession(councilId);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    if (!claimId) {
      res.status(400).json({ error: 'claimId is required.' });
      return;
    }
    const parsed = ClaimReviewPutSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid claim review payload.',
        issues: parsed.error.issues,
      });
      return;
    }
    if (!hasCouncilSessionInDb(councilId)) {
      res.status(409).json({
        error: 'Council session is not yet persisted in chats.db; cannot save claim review.',
      });
      return;
    }
    try {
      const review = upsertClaimReview({
        councilId,
        claimId,
        sentenceHash: parsed.data.sentenceHash,
        sentenceText: parsed.data.sentenceText,
        decision: parsed.data.decision,
        note: parsed.data.note ?? null,
        reviewer: parsed.data.reviewer ?? 'local-user',
        evidenceIds: parsed.data.evidenceIds ?? [],
      });
      const provenance = buildSentenceProvenance(session);
      res.json({
        review,
        summary: provenance.summary,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to save claim review.',
      });
    }
  });

  router.delete('/api/councils/:id/claim-reviews/:claimId', (req, res) => {
    const councilId = String(req.params.id ?? '').trim();
    const claimId = String(req.params.claimId ?? '').trim();
    const session = getSession(councilId);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const deleted = hasCouncilSessionInDb(councilId)
        ? deleteClaimReview(councilId, claimId)
        : false;
      const provenance = buildSentenceProvenance(session);
      res.json({
        ok: true,
        deleted,
        summary: provenance.summary,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete claim review.',
      });
    }
  });

  return router;
}
