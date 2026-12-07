import express from 'express';
import type {
  CopilotAssistRequest,
  CustomStormPersona,
  EvidenceRecord,
  ExtractionMatrixCell,
  PrismaDecision,
} from '../../src/council/types';
import {
  callCouncilStructuredModel,
  enrichSessionEpistemicMetadata,
  getCouncilSession,
  persistAndBroadcastSession,
  runSessionFullNliAudit,
  updateReportMarkdown,
} from '../councilEngine';
import {
  classifyEpistemicTier,
  filterEvidenceByEpistemicPolicy,
} from '../epistemicEngine';
import {
  deleteMatrixColumn,
  editMatrixCell,
  overridePrismaDecision,
  proposeStormCritiquePatchWithLLM,
  reextractMatrixSliceWithLLM,
  reorderMatrixColumns,
  runPrismaScreeningWithLLM,
  updateStormBlindSpotStatus,
} from '../scholarlyPipeline';
import {
  getReportRevisionById,
  listReportRevisions,
  saveReportRevisionSnapshot,
} from '../revisionsDb';
import { runInlineCopilotAssist } from '../copilotService';
import { executeResearchSearch } from '../researchMesh';

export function createPhase2Router(): express.Router {
  const router = express.Router();

  // -------------------------------------------------------------------------
  // 1. Epistemic Rigor Routes (Tiering, Retraction/Crossmark, Stance, NLI Audit)
  // -------------------------------------------------------------------------

  router.patch('/api/councils/:id/epistemic-settings', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const blockTier4Sources = Boolean(req.body?.blockTier4Sources);
    session.blockTier4Sources = blockTier4Sources;
    const filtered = filterEvidenceByEpistemicPolicy(session.evidence, blockTier4Sources);
    session.evidence = filtered.all;
    persistAndBroadcastSession(session, true);
    res.json({ session, tierBreakdown: filtered.tierBreakdown });
  });

  router.post('/api/councils/:id/epistemic/enrich', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const result = await enrichSessionEpistemicMetadata(session, {
        checkRetractions: req.body?.checkRetractions !== false,
        classifyStance: req.body?.classifyStance !== false,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Epistemic enrichment failed.',
      });
    }
  });

  router.post('/api/councils/:id/epistemic/audit', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const model = req.body?.model ? String(req.body.model).trim() : undefined;
      const result = await runSessionFullNliAudit(session, model);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Full-manuscript NLI audit failed.',
      });
    }
  });

  // -------------------------------------------------------------------------
  // 2. Interactive Full-Text Extraction Matrix & PRISMA Screening
  // -------------------------------------------------------------------------

  router.patch('/api/councils/:id/matrix/cell', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    if (!session.extractionMatrix) {
      res.status(400).json({ error: 'Extraction matrix has not been generated yet.' });
      return;
    }

    const evidenceId = String(req.body?.evidenceId ?? '').trim();
    const columnId = String(req.body?.columnId ?? '').trim();
    const value = String(req.body?.value ?? '');
    if (!evidenceId || !columnId) {
      res.status(400).json({ error: 'evidenceId and columnId are required.' });
      return;
    }

    const quote = req.body?.quote !== undefined ? String(req.body.quote) : undefined;
    const rawConf = req.body?.confidence ? String(req.body.confidence) : undefined;
    const confidence =
      rawConf === 'high' || rawConf === 'medium' || rawConf === 'low' || rawConf === 'not_reported'
        ? (rawConf as ExtractionMatrixCell['confidence'])
        : undefined;
    const humanVerified =
      req.body?.humanVerified !== undefined ? Boolean(req.body.humanVerified) : true;

    session.extractionMatrix = editMatrixCell(session.extractionMatrix, {
      evidenceId,
      columnId,
      value,
      quote,
      confidence,
      humanVerified,
    });
    persistAndBroadcastSession(session, true);
    res.json({ session, matrix: session.extractionMatrix });
  });

  router.post('/api/councils/:id/matrix/reextract', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    if (!session.extractionMatrix) {
      res.status(400).json({ error: 'Extraction matrix has not been generated yet.' });
      return;
    }
    try {
      const evidenceId = req.body?.evidenceId ? String(req.body.evidenceId).trim() : undefined;
      const columnId = req.body?.columnId ? String(req.body.columnId).trim() : undefined;
      const model = req.body?.model ? String(req.body.model).trim() : session.defaultModel;

      session.extractionMatrix = await reextractMatrixSliceWithLLM({
        existingMatrix: session.extractionMatrix,
        topic: session.title,
        evidence: session.evidence,
        evidenceId,
        columnId,
        model,
        callModel: (p) => callCouncilStructuredModel(session, p, 'extractor', 'matrix_reextract'),
      });
      persistAndBroadcastSession(session, true);
      res.json({ session, matrix: session.extractionMatrix });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Matrix re-extraction failed.',
      });
    }
  });

  router.delete('/api/councils/:id/matrix/columns/:columnId', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    if (!session.extractionMatrix) {
      res.status(400).json({ error: 'Extraction matrix has not been generated yet.' });
      return;
    }
    const columnId = String(req.params.columnId ?? '').trim();
    session.extractionMatrix = deleteMatrixColumn(session.extractionMatrix, columnId);
    persistAndBroadcastSession(session, true);
    res.json({ session, matrix: session.extractionMatrix });
  });

  router.patch('/api/councils/:id/matrix/columns/reorder', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    if (!session.extractionMatrix) {
      res.status(400).json({ error: 'Extraction matrix has not been generated yet.' });
      return;
    }
    const columnIds = Array.isArray(req.body?.columnIds)
      ? req.body.columnIds.map((id: unknown) => String(id).trim()).filter(Boolean)
      : [];
    if (columnIds.length === 0) {
      res.status(400).json({ error: 'columnIds array is required.' });
      return;
    }
    session.extractionMatrix = reorderMatrixColumns(session.extractionMatrix, columnIds);
    persistAndBroadcastSession(session, true);
    res.json({ session, matrix: session.extractionMatrix });
  });

  router.post('/api/councils/:id/prisma/screen', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const inclusionCriteria = String(req.body?.inclusionCriteria ?? '').trim();
      const exclusionCriteria = String(req.body?.exclusionCriteria ?? '').trim();
      const model = req.body?.model ? String(req.body.model).trim() : session.defaultModel;

      session.prismaScreening = await runPrismaScreeningWithLLM({
        topic: session.title,
        evidence: session.evidence,
        inclusionCriteria,
        exclusionCriteria,
        existingState: session.prismaScreening,
        model,
        callModel: (p) => callCouncilStructuredModel(session, p, 'prisma-screener', 'prisma_screen'),
      });
      persistAndBroadcastSession(session, true);
      res.json({ session, prismaScreening: session.prismaScreening });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'PRISMA screening failed.',
      });
    }
  });

  router.patch('/api/councils/:id/prisma/decision', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const evidenceId = String(req.body?.evidenceId ?? '').trim();
    const rawDecision = String(req.body?.decision ?? '').trim().toLowerCase();
    if (
      !evidenceId ||
      (rawDecision !== 'include' &&
        rawDecision !== 'exclude' &&
        rawDecision !== 'maybe' &&
        rawDecision !== 'unscreened')
    ) {
      res.status(400).json({
        error: 'Valid evidenceId and decision (include | exclude | maybe | unscreened) are required.',
      });
      return;
    }
    const reason = req.body?.reason !== undefined ? String(req.body.reason) : undefined;
    session.prismaScreening = overridePrismaDecision(session.prismaScreening, session.evidence, {
      evidenceId,
      decision: rawDecision as PrismaDecision,
      reason,
    });
    persistAndBroadcastSession(session, true);
    res.json({ session, prismaScreening: session.prismaScreening });
  });

  // -------------------------------------------------------------------------
  // 3. Closed-Loop Multi-Model STORM Routes
  // -------------------------------------------------------------------------

  router.put('/api/councils/:id/storm/personas', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const rawPersonas = Array.isArray(req.body?.personas) ? req.body.personas : [];
    const personas: CustomStormPersona[] = rawPersonas
      .slice(0, 8)
      .map((p: Record<string, unknown>, idx: number) => ({
        id: String(p?.id || `custom-persona-${idx + 1}`).trim(),
        personaName: String(p?.personaName || `Reviewer ${idx + 1}`).trim().slice(0, 80),
        disciplineLens: String(p?.disciplineLens || 'Peer Review').trim().slice(0, 80),
        mandate: String(p?.mandate || 'Audit claims and methodology rigorously.').trim().slice(0, 320),
        model: p?.model ? String(p.model).trim() : undefined,
      }));
    session.customStormPersonas = personas;
    persistAndBroadcastSession(session, true);
    res.json({ session, customStormPersonas: personas });
  });

  router.post('/api/councils/:id/storm/dispatch-scout', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const blindSpotId = String(req.body?.blindSpotId ?? '').trim();
    const blindSpot = session.stormRoundtable?.blindSpots.find((b) => b.id === blindSpotId);
    const query = String(req.body?.query ?? blindSpot?.suggestedQuery ?? '').trim();
    if (!query) {
      res.status(400).json({ error: 'A search query or valid blindSpotId with suggestedQuery is required.' });
      return;
    }

    try {
      const searchRes = await executeResearchSearch({
        query,
        policy: session.providerPolicy,
        maxResults: 6,
      });

      const existingUrls = new Set(session.evidence.map((e) => e.url.trim().toLowerCase()));
      const newEvidence: EvidenceRecord[] = [];
      const newEvidenceIds: string[] = [];
      const now = new Date().toISOString();

      for (const item of searchRes.results) {
        const cleanUrl = (item.url || '').trim();
        if (!cleanUrl || existingUrls.has(cleanUrl.toLowerCase())) continue;

        const evId = `ev-${session.evidence.length + 1}`;
        const candidate: EvidenceRecord = {
          id: evId,
          provider: searchRes.usedProvider,
          requestedProvider: searchRes.requestedProvider,
          fallbackUsed: searchRes.fallbackUsed,
          query,
          url: cleanUrl,
          title: item.title || cleanUrl,
          rawSnippet: item.snippet || '',
          extractedFacts: item.facts ?? [],
          retrievedBy: 'storm-scout',
          retrievedAt: now,
          publishedDate: item.publishedDate,
          doi: item.doi,
          authors: item.authors,
          venue: item.venue,
          publicationYear: item.publicationYear,
          citationCount: item.citationCount,
          openAlexId: item.openAlexId,
          arxivId: item.arxivId,
          pmid: item.pmid,
          isOpenAccess: item.isOpenAccess,
          isRetracted: item.isRetracted,
        };

        const tierCls = classifyEpistemicTier(candidate);
        candidate.epistemicTier = tierCls.tier;
        candidate.epistemicTierLabel = tierCls.label;
        candidate.epistemicTierReason = tierCls.reason;
        candidate.tierBlocked = Boolean(session.blockTier4Sources && tierCls.tier === 4);

        existingUrls.add(cleanUrl.toLowerCase());
        session.evidence.push(candidate);
        newEvidence.push(candidate);
        newEvidenceIds.push(evId);
      }

      if (blindSpot) {
        const existingDispatched = new Set(blindSpot.dispatchedEvidenceIds ?? []);
        for (const id of newEvidenceIds) existingDispatched.add(id);
        blindSpot.dispatchedEvidenceIds = Array.from(existingDispatched);
        blindSpot.addressedInGapFill = true;
      }

      persistAndBroadcastSession(session, true);
      res.json({ session, blindSpot: blindSpot ?? null, newEvidenceIds, newEvidence });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Blind-spot scout dispatch failed.',
      });
    }
  });

  router.post('/api/councils/:id/storm/propose-patch', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const personaName = String(req.body?.personaName ?? 'Peer Reviewer').trim();
    const critiquePoint = String(req.body?.critiquePoint ?? '').trim();
    if (!critiquePoint) {
      res.status(400).json({ error: 'critiquePoint is required.' });
      return;
    }
    const citedEvidenceIds = Array.isArray(req.body?.citedEvidenceIds)
      ? req.body.citedEvidenceIds.map((id: unknown) => String(id).trim()).filter(Boolean)
      : [];
    const model = req.body?.model ? String(req.body.model).trim() : session.defaultModel;

    try {
      const proposal = await proposeStormCritiquePatchWithLLM({
        topic: session.title,
        reportMarkdown: session.report?.markdown ?? '',
        personaName,
        critiquePoint,
        citedEvidenceIds,
        evidence: session.evidence,
        model,
        callModel: (p) => callCouncilStructuredModel(session, p, 'storm-editor', 'storm_patch'),
      });
      res.json({ proposal });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to propose critique patch.',
      });
    }
  });

  router.patch('/api/councils/:id/storm/blind-spots/:blindSpotId', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    if (!session.stormRoundtable) {
      res.status(400).json({ error: 'STORM roundtable has not been run yet.' });
      return;
    }
    const status = String(req.body?.status ?? '').trim().toLowerCase();
    if (status !== 'open' && status !== 'resolved' && status !== 'dismissed') {
      res.status(400).json({ error: 'status must be open | resolved | dismissed.' });
      return;
    }
    const { storm, blindSpot } = updateStormBlindSpotStatus(
      session.stormRoundtable,
      req.params.blindSpotId,
      status,
    );
    if (!blindSpot) {
      res.status(404).json({ error: 'Blind spot not found.' });
      return;
    }
    session.stormRoundtable = storm;
    persistAndBroadcastSession(session, true);
    res.json({ session, blindSpot });
  });

  // -------------------------------------------------------------------------
  // 4. Immutable Revisions SQLite Store Routes
  // -------------------------------------------------------------------------

  router.get('/api/councils/:id/revisions', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const revisions = listReportRevisions(session.id);
    res.json({ revisions });
  });

  router.post('/api/councils/:id/revisions', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const markdown =
      typeof req.body?.markdown === 'string' ? req.body.markdown : session.report?.markdown ?? '';
    const label = req.body?.label
      ? String(req.body.label).trim()
      : `Checkpoint (rev ${session.report?.revision ?? 1})`;
    const author = req.body?.author ? String(req.body.author).trim() : 'user';
    const summary = req.body?.summary ? String(req.body.summary).trim() : undefined;

    const snapshot = saveReportRevisionSnapshot({
      councilId: session.id,
      revision: session.report?.revision ?? 1,
      markdown,
      label,
      author,
      summary,
    });
    res.status(201).json({ snapshot });
  });

  router.post('/api/councils/:id/revisions/:revId/restore', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const target = getReportRevisionById(session.id, req.params.revId);
    if (!target) {
      res.status(404).json({ error: 'Revision snapshot not found.' });
      return;
    }

    // Update report markdown (which also persists a new immutable restore snapshot!)
    updateReportMarkdown(session, target.markdown);
    const restoreSnapshot = saveReportRevisionSnapshot({
      councilId: session.id,
      revision: session.report.revision,
      markdown: target.markdown,
      label: `Restored from "${target.label}"`,
      author: 'user',
      summary: `Restored snapshot ${target.id} (rev ${target.revision})`,
    });
    res.json({ session, snapshot: restoreSnapshot });
  });

  // -------------------------------------------------------------------------
  // 5. Grounded Inline Writing Copilot Route
  // -------------------------------------------------------------------------

  router.post('/api/councils/:id/copilot/assist', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const body = (req.body ?? {}) as Partial<CopilotAssistRequest>;
    const action = body.action;
    const selectedText = String(body.selectedText ?? '').trim();
    if (!action || !selectedText) {
      res.status(400).json({ error: 'action and selectedText are required.' });
      return;
    }

    try {
      const result = await runInlineCopilotAssist({
        councilId: session.id,
        topic: session.title,
        request: {
          action,
          selectedText,
          surroundingContext: body.surroundingContext,
          sectionHeading: body.sectionHeading,
          customInstruction: body.customInstruction,
          model: body.model,
          scopedDocIds: Array.isArray(body.scopedDocIds) ? body.scopedDocIds : undefined,
        },
        evidence: session.evidence,
        model: body.model || session.defaultModel,
        callModel: (p) => callCouncilStructuredModel(session, p, 'writing-copilot', `copilot_${action}`),
      });
      res.json({ result });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Inline copilot assist failed.',
      });
    }
  });

  return router;
}
