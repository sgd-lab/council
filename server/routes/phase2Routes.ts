import express from 'express';
import type {
  CopilotAssistRequest,
  CustomStormPersona,
  EvidenceRecord,
  ExtractionMatrixCell,
  ExtractionMatrixColumn,
  PrismaDecision,
} from '../../src/council/types';
import { DEFAULT_MATRIX_COLUMNS } from '../../src/council/scholarlyExport';
import {
  callCouncilStructuredModel,
  enrichSessionEpistemicMetadata,
  getCouncilSession,
  getSessionStreamSeq,
  persistAndBroadcastSession,
  runSessionFullNliAudit,
  updateReportMarkdown,
  withSessionLock,
} from '../councilEngine';
import {
  classifyEpistemicTier,
  filterEvidenceByEpistemicPolicy,
} from '../epistemicEngine';
import {
  deleteMatrixColumn,
  editMatrixCell,
  extractColumnsForSinglePaper,
  overridePrismaDecision,
  proposeStormCritiquePatchWithLLM,
  reextractMatrixSliceWithLLM,
  reorderMatrixColumns,
  runPrismaScreeningWithLLM,
  updateStormBlindSpotStatus,
} from '../scholarlyPipeline';
import {
  getExtractionQueueStore,
  type ExtractionQueueCellStatus,
  type PaperColumnExtractionOutput,
} from '../extractionQueue';
import {
  computePrisma2020Counts,
  createInitialPrisma2020State,
  deduplicatePrismaRecords,
  detectPrismaConflicts,
  isValidExclusionReasonCode,
  recordPrismaStageDecision,
  type Prisma2020State,
  type PrismaExclusionReasonCode,
  type PrismaStage,
} from '../prismaEngine';
import {
  rankActiveLearningCandidates,
  type ActiveLearningLabel,
} from '../activeLearningScreener';
import {
  evaluateRiskOfBias,
  isValidRiskOfBiasTool,
  listRiskOfBiasTemplates,
  summarizeRiskOfBias,
  type RiskOfBiasAssessment,
  type RiskOfBiasDomainInput,
  type RiskOfBiasTool,
} from '../riskOfBias';
import {
  getReportRevisionById,
  listReportRevisionMeta,
  listReportRevisions,
  resolveRevisionSnapshot,
  saveReportRevisionSnapshot,
} from '../revisionsDb';
import {
  allocateSessionEvidenceId,
  loadPrisma2020State,
  loadRobAssessments,
  savePrisma2020State,
  saveRobAssessments,
} from '../chatsDb';
import { runInlineCopilotAssist } from '../copilotService';
import { executeResearchSearch } from '../researchMesh';

export function createPhase2Router(): express.Router {
  const router = express.Router();

  function wantsFullSession(req: express.Request): boolean {
    return (
      req.query.includeSession === '1' ||
      req.query.includeSession === 'true' ||
      req.query.full === '1'
    );
  }

  function wantsCompactResponse(req: express.Request): boolean {
    return req.query.compact === '1' || req.query.compact === 'true';
  }

  function attachStreamSeq(res: express.Response, councilId: string): number {
    const seq = getSessionStreamSeq(councilId);
    res.setHeader('X-Council-Stream-Seq', String(seq));
    return seq;
  }

  function getOrInitPrisma2020State(session: NonNullable<ReturnType<typeof getCouncilSession>>): Prisma2020State {
    const existing = loadPrisma2020State<Prisma2020State>(session.id);
    if (existing && existing.deduplication.identifiedCount === session.evidence.length) {
      return existing;
    }
    const fresh = createInitialPrisma2020State(session.evidence, session.prismaScreening);
    savePrisma2020State(session.id, fresh);
    return fresh;
  }

  function launchBackgroundExtractionJob(
    session: NonNullable<ReturnType<typeof getCouncilSession>>,
    jobId: string,
    concurrency?: number,
  ): void {
    const store = getExtractionQueueStore();
    void store
      .runJob({
        jobId,
        evidence: session.evidence,
        concurrency,
        extractor: async ({ evidence, columns, model, signal }) => {
          const out = await extractColumnsForSinglePaper({
            topic: session.title,
            evidence,
            columns,
            model,
            signal,
            callModel: (p) => callCouncilStructuredModel(session, p, 'extractor', 'matrix_queue'),
            maxRetries: 0,
            throwOnError: true,
          });
          return out as Record<string, PaperColumnExtractionOutput>;
        },
      })
      .then(() =>
        withSessionLock(session.id, () => {
          const fresh = getCouncilSession(session.id);
          if (!fresh) return;
          const built = store.buildMatrixFromJob(
            jobId,
            fresh.evidence.map((e) => e.id),
          );
          if (built) {
            const existing = fresh.extractionMatrix;
            if (!existing) {
              fresh.extractionMatrix = built;
            } else {
              const existingColIds = new Set(existing.columns.map((c) => c.id));
              const mergedColumns = [
                ...existing.columns,
                ...built.columns.filter((c) => !existingColIds.has(c.id)),
              ];
              const rowMap = new Map<string, Record<string, ExtractionMatrixCell>>();
              for (const row of existing.rows) {
                rowMap.set(row.evidenceId, { ...row.cells });
              }
              for (const row of built.rows) {
                const target = rowMap.get(row.evidenceId) ?? {};
                for (const [colId, cell] of Object.entries(row.cells)) {
                  if (target[colId]?.humanVerified) continue;
                  target[colId] = cell;
                }
                rowMap.set(row.evidenceId, target);
              }
              const evidenceOrder = fresh.evidence.map((e) => e.id);
              const orderedIds = [
                ...evidenceOrder.filter((id) => rowMap.has(id)),
                ...Array.from(rowMap.keys()).filter((id) => !evidenceOrder.includes(id)),
              ];
              fresh.extractionMatrix = {
                generatedAt: built.generatedAt,
                model: built.model ?? existing.model,
                columns: mergedColumns,
                rows: orderedIds.map((evidenceId) => ({
                  evidenceId,
                  cells: rowMap.get(evidenceId) ?? {},
                })),
              };
            }
            persistAndBroadcastSession(fresh, true);
          }
        }),
      )
      .catch((err) => {
        console.warn('[phase2Routes] background extraction job failed:', err instanceof Error ? err.message : String(err));
      });
  }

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
    const streamSeq = attachStreamSeq(res, session.id);
    if (wantsCompactResponse(req)) {
      res.json({
        ok: true,
        blockTier4Sources,
        tierBreakdown: filtered.tierBreakdown,
        streamSeq,
      });
      return;
    }
    res.json({ session, tierBreakdown: filtered.tierBreakdown, streamSeq });
  });

  router.post('/api/councils/:id/epistemic/enrich', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const reqAbort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) reqAbort.abort();
    };
    res.on('close', onClose);
    try {
      const result = await enrichSessionEpistemicMetadata(
        session,
        {
          checkRetractions: req.body?.checkRetractions !== false,
          classifyStance: req.body?.classifyStance !== false,
        },
        reqAbort.signal,
      );
      if (!res.writableEnded) res.json(result);
    } catch (err) {
      if (!res.writableEnded) {
        const isAbort = reqAbort.signal.aborted || (err instanceof Error && err.name === 'AbortError');
        res.status(isAbort ? 499 : 500).json({
          error: err instanceof Error ? err.message : 'Epistemic enrichment failed.',
        });
      }
    } finally {
      res.off('close', onClose);
    }
  });

  router.post('/api/councils/:id/epistemic/audit', async (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const reqAbort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) reqAbort.abort();
    };
    res.on('close', onClose);
    try {
      const model = req.body?.model ? String(req.body.model).trim() : undefined;
      const result = await runSessionFullNliAudit(session, model, reqAbort.signal);
      if (!res.writableEnded) res.json(result);
    } catch (err) {
      if (!res.writableEnded) {
        const isAbort = reqAbort.signal.aborted || (err instanceof Error && err.name === 'AbortError');
        res.status(isAbort ? 499 : 400).json({
          error: err instanceof Error ? err.message : 'Full-manuscript NLI audit failed.',
        });
      }
    } finally {
      res.off('close', onClose);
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
    const queueStore = getExtractionQueueStore();
    for (const job of queueStore.listJobsForCouncil(session.id)) {
      queueStore.setCellHumanVerified({
        jobId: job.id,
        evidenceId,
        columnId,
        value,
        quote,
        confidence,
        humanVerified,
      });
    }
    persistAndBroadcastSession(session, true);
    const streamSeq = attachStreamSeq(res, session.id);
    const updatedRow = session.extractionMatrix.rows.find((r) => r.evidenceId === evidenceId);
    const cell = updatedRow?.cells[columnId] ?? null;
    res.json({
      ok: true,
      evidenceId,
      columnId,
      cell,
      generatedAt: session.extractionMatrix.generatedAt,
      streamSeq,
      ...(wantsFullSession(req) ? { session, matrix: session.extractionMatrix } : {}),
    });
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

      const updatedMatrix = await reextractMatrixSliceWithLLM({
        existingMatrix: session.extractionMatrix,
        topic: session.title,
        evidence: session.evidence,
        evidenceId,
        columnId,
        model,
        callModel: (p) => callCouncilStructuredModel(session, p, 'extractor', 'matrix_reextract'),
      });
      let persistedMatrix = updatedMatrix;
      await withSessionLock(session.id, async () => {
        const latest = getCouncilSession(session.id);
        if (!latest) return;
        const existing = latest.extractionMatrix;
        if (!existing) {
          latest.extractionMatrix = updatedMatrix;
        } else {
          const existingColIds = new Set(existing.columns.map((c) => c.id));
          const rowMap = new Map<string, Record<string, ExtractionMatrixCell>>();
          for (const row of existing.rows) {
            rowMap.set(row.evidenceId, { ...row.cells });
          }
          const isExplicitCellTarget = Boolean(evidenceId && columnId);
          for (const row of updatedMatrix.rows) {
            if (evidenceId && row.evidenceId !== evidenceId) continue;
            const target = rowMap.get(row.evidenceId) ?? {};
            for (const [colId, cell] of Object.entries(row.cells)) {
              if (columnId && colId !== columnId) continue;
              if (!existingColIds.has(colId)) continue;
              if (!isExplicitCellTarget && target[colId]?.humanVerified) continue;
              target[colId] = cell;
            }
            rowMap.set(row.evidenceId, target);
          }
          const evidenceOrder = latest.evidence.map((e) => e.id);
          const orderedIds = [
            ...evidenceOrder.filter((id) => rowMap.has(id)),
            ...Array.from(rowMap.keys()).filter((id) => !evidenceOrder.includes(id)),
          ];
          latest.extractionMatrix = {
            generatedAt: updatedMatrix.generatedAt,
            model: updatedMatrix.model ?? existing.model,
            columns: existing.columns,
            rows: orderedIds.map((evId) => ({
              evidenceId: evId,
              cells: rowMap.get(evId) ?? {},
            })),
          };
        }
        persistedMatrix = latest.extractionMatrix;
        persistAndBroadcastSession(latest, true);
      });
      res.json({ session: getCouncilSession(session.id) ?? session, matrix: persistedMatrix });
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
    const streamSeq = attachStreamSeq(res, session.id);
    res.json({
      ok: true,
      deletedColumnId: columnId,
      columns: session.extractionMatrix.columns,
      generatedAt: session.extractionMatrix.generatedAt,
      streamSeq,
      ...(wantsFullSession(req) ? { session, matrix: session.extractionMatrix } : {}),
    });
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
    const streamSeq = attachStreamSeq(res, session.id);
    res.json({
      ok: true,
      columns: session.extractionMatrix.columns,
      generatedAt: session.extractionMatrix.generatedAt,
      streamSeq,
      ...(wantsFullSession(req) ? { session, matrix: session.extractionMatrix } : {}),
    });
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

      const updatedScreening = await runPrismaScreeningWithLLM({
        topic: session.title,
        evidence: session.evidence,
        inclusionCriteria,
        exclusionCriteria,
        existingState: session.prismaScreening,
        model,
        callModel: (p) => callCouncilStructuredModel(session, p, 'prisma-screener', 'prisma_screen'),
      });
      await withSessionLock(session.id, async () => {
        const latest = getCouncilSession(session.id);
        if (!latest) return;
        latest.prismaScreening = updatedScreening;
        persistAndBroadcastSession(latest, true);
      });
      res.json({ session: getCouncilSession(session.id) ?? session, prismaScreening: updatedScreening });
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
    const streamSeq = attachStreamSeq(res, session.id);
    const record =
      session.prismaScreening.records.find((r) => r.evidenceId === evidenceId) ?? null;
    res.json({
      ok: true,
      evidenceId,
      record,
      counts: session.prismaScreening.counts,
      updatedAt: session.prismaScreening.updatedAt,
      inclusionCriteria: session.prismaScreening.inclusionCriteria,
      exclusionCriteria: session.prismaScreening.exclusionCriteria,
      streamSeq,
      ...(wantsFullSession(req)
        ? { session, prismaScreening: session.prismaScreening }
        : {}),
    });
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
    const streamSeq = attachStreamSeq(res, session.id);
    res.json({
      ok: true,
      customStormPersonas: personas,
      streamSeq,
      ...(wantsFullSession(req) ? { session } : {}),
    });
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

      const newEvidence: EvidenceRecord[] = [];
      const newEvidenceIds: string[] = [];
      let updatedBlindSpot = blindSpot ?? null;
      const now = new Date().toISOString();

      await withSessionLock(session.id, async () => {
        const latest = getCouncilSession(session.id);
        if (!latest) return;
        const existingUrls = new Set(latest.evidence.map((e) => e.url.trim().toLowerCase()));
        for (const item of searchRes.results) {
          const cleanUrl = (item.url || '').trim();
          if (!cleanUrl || existingUrls.has(cleanUrl.toLowerCase())) continue;

          const evId = allocateSessionEvidenceId(latest);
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
          candidate.tierBlocked = Boolean(latest.blockTier4Sources && tierCls.tier === 4);

          existingUrls.add(cleanUrl.toLowerCase());
          latest.evidence.push(candidate);
          newEvidence.push(candidate);
          newEvidenceIds.push(evId);
        }

        const latestBlindSpot = latest.stormRoundtable?.blindSpots.find((b) => b.id === blindSpotId);
        if (latestBlindSpot) {
          const existingDispatched = new Set(latestBlindSpot.dispatchedEvidenceIds ?? []);
          for (const id of newEvidenceIds) existingDispatched.add(id);
          latestBlindSpot.dispatchedEvidenceIds = Array.from(existingDispatched);
          latestBlindSpot.addressedInGapFill = true;
          updatedBlindSpot = latestBlindSpot;
        }

        persistAndBroadcastSession(latest, true);
      });
      res.json({ session: getCouncilSession(session.id) ?? session, blindSpot: updatedBlindSpot, newEvidenceIds, newEvidence });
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
    const streamSeq = attachStreamSeq(res, session.id);
    res.json({
      ok: true,
      blindSpot,
      streamSeq,
      ...(wantsFullSession(req) ? { session } : {}),
    });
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
    const rawLimit = Number(req.query.limit);
    const limit =
      Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(500, Math.floor(rawLimit)) : 100;
    const rawIncludeMarkdown =
      typeof req.query.includeMarkdown === 'string'
        ? req.query.includeMarkdown.trim().toLowerCase()
        : '';
    const includeMarkdown = rawIncludeMarkdown !== 'false' && rawIncludeMarkdown !== '0';
    const revisions = includeMarkdown
      ? listReportRevisions(session.id, limit)
      : listReportRevisionMeta(session.id, limit);
    res.json({ revisions });
  });

  router.get('/api/councils/:id/revisions/:revId', (req, res, next) => {
    // Allow literal `/revisions/compare` route mounted in collabRoutes to handle comparison requests.
    if (req.params.revId === 'compare') {
      next();
      return;
    }
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const snapshot = resolveRevisionSnapshot(session.id, req.params.revId);
    if (!snapshot) {
      res.status(404).json({ error: 'Revision snapshot not found.' });
      return;
    }
    res.json({ snapshot });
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

    // Update report markdown without creating a duplicate "Manual Edit" snapshot
    updateReportMarkdown(session, target.markdown, undefined, { skipRevisionSnapshot: true });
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

  router.post('/api/councils/:id/extraction-jobs', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const rawCols = Array.isArray(req.body?.columns)
      ? (req.body.columns as ExtractionMatrixColumn[])
      : session.extractionMatrix?.columns ?? [...DEFAULT_MATRIX_COLUMNS];
    const evidenceIds = Array.isArray(req.body?.evidenceIds)
      ? new Set(req.body.evidenceIds.map((x: unknown) => String(x).trim()).filter(Boolean))
      : null;
    const activeEvidence = session.evidence.filter(
      (e) => !e.isRetracted && !e.tierBlocked && (!evidenceIds || evidenceIds.has(e.id)),
    );
    if (activeEvidence.length === 0) {
      res.status(400).json({ error: 'No eligible evidence records to extract.' });
      return;
    }
    const model = req.body?.model ? String(req.body.model).trim() : session.defaultModel;
    const concurrency =
      typeof req.body?.concurrency === 'number' ? req.body.concurrency : undefined;
    const maxRetries = typeof req.body?.maxRetries === 'number' ? req.body.maxRetries : undefined;
    const store = getExtractionQueueStore();
    const job = store.createJob({
      councilId: session.id,
      evidence: activeEvidence,
      columns: rawCols,
      existingMatrix: session.extractionMatrix,
      model,
      concurrency,
      maxRetries,
    });
    if (req.body?.autoStart !== false) {
      launchBackgroundExtractionJob(session, job.id, concurrency);
    }
    res.status(201).json({ job: store.getJobStatus(job.id) ?? job });
  });

  router.get('/api/councils/:id/extraction-jobs', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const jobs = getExtractionQueueStore().listJobsForCouncil(session.id);
    res.json({ jobs });
  });

  router.get('/api/councils/:id/extraction-jobs/:jobId', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const store = getExtractionQueueStore();
    const job = store.getJobStatus(req.params.jobId);
    if (!job || job.councilId !== session.id) {
      res.status(404).json({ error: 'Extraction job not found.' });
      return;
    }
    const includeCells = req.query.includeCells === 'true';
    const rawStatus = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const statusFilter =
      rawStatus === 'pending' ||
      rawStatus === 'running' ||
      rawStatus === 'completed' ||
      rawStatus === 'extraction_failed'
        ? (rawStatus as ExtractionQueueCellStatus)
        : undefined;
    const cells = includeCells ? store.getJobCells(job.id, statusFilter) : undefined;
    const matrix =
      req.query.includeMatrix === 'true'
        ? store.buildMatrixFromJob(
            job.id,
            session.evidence.map((e) => e.id),
          ) ?? undefined
        : undefined;
    res.json({ job, ...(cells ? { cells } : {}), ...(matrix ? { matrix } : {}) });
  });

  router.post('/api/councils/:id/extraction-jobs/:jobId/pause', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const store = getExtractionQueueStore();
    const existing = store.getJobStatus(req.params.jobId);
    if (!existing || existing.councilId !== session.id) {
      res.status(404).json({ error: 'Extraction job not found.' });
      return;
    }
    const job = store.pauseJob(req.params.jobId);
    res.json({ job });
  });

  router.post('/api/councils/:id/extraction-jobs/:jobId/resume', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const store = getExtractionQueueStore();
    const existing = store.getJobStatus(req.params.jobId);
    if (!existing || existing.councilId !== session.id) {
      res.status(404).json({ error: 'Extraction job not found.' });
      return;
    }
    if (existing.status === 'cancelled' || existing.status === 'completed') {
      res.status(409).json({ error: `Cannot resume extraction job in status "${existing.status}".` });
      return;
    }
    if (existing.status === 'running') {
      res.json({ job: existing });
      return;
    }
    const concurrency =
      typeof req.body?.concurrency === 'number' ? req.body.concurrency : undefined;
    store.recoverStaleRunningCells(existing.id);
    store.setJobState(existing.id, 'queued', null);
    launchBackgroundExtractionJob(session, existing.id, concurrency);
    res.json({ job: store.getJobStatus(existing.id) ?? existing });
  });

  router.post('/api/councils/:id/extraction-jobs/:jobId/cancel', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const store = getExtractionQueueStore();
    const existing = store.getJobStatus(req.params.jobId);
    if (!existing || existing.councilId !== session.id) {
      res.status(404).json({ error: 'Extraction job not found.' });
      return;
    }
    const job = store.cancelJob(req.params.jobId);
    res.json({ job });
  });

  router.post('/api/councils/:id/extraction-jobs/:jobId/retry-failed', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const store = getExtractionQueueStore();
    const existing = store.getJobStatus(req.params.jobId);
    if (!existing || existing.councilId !== session.id) {
      res.status(404).json({ error: 'Extraction job not found.' });
      return;
    }
    if (existing.status === 'running' || existing.status === 'cancelled') {
      res.status(409).json({
        error: `Cannot retry failed cells while extraction job is ${existing.status}.`,
        job: existing,
      });
      return;
    }
    const evidenceId = req.body?.evidenceId ? String(req.body.evidenceId).trim() : undefined;
    const columnId = req.body?.columnId ? String(req.body.columnId).trim() : undefined;
    const retriedCount = store.resetFailedCellsForRetry(existing.id, { evidenceId, columnId });
    const concurrency =
      typeof req.body?.concurrency === 'number' ? req.body.concurrency : undefined;
    if (retriedCount > 0 && req.body?.autoStart !== false) {
      launchBackgroundExtractionJob(session, existing.id, concurrency);
    }
    res.json({ job: store.getJobStatus(existing.id) ?? existing, retriedCount });
  });

  router.post('/api/councils/:id/prisma/deduplicate', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const deduplication = deduplicatePrismaRecords(session.evidence);
    const prev = loadPrisma2020State<Prisma2020State>(session.id);
    const nextState: Prisma2020State = prev
      ? {
          ...prev,
          deduplication,
          counts: computePrisma2020Counts(deduplication, prev.records),
          updatedAt: new Date().toISOString(),
        }
      : createInitialPrisma2020State(session.evidence, session.prismaScreening);
    savePrisma2020State(session.id, nextState);
    res.json({ deduplication: nextState.deduplication, counts: nextState.counts });
  });

  router.post('/api/councils/:id/prisma/stage-decision', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const evidenceId = String(req.body?.evidenceId ?? '').trim();
    const rawStage = String(req.body?.stage ?? 'title_abstract').trim().toLowerCase();
    const rawDecision = String(req.body?.decision ?? '').trim().toLowerCase();
    if (!evidenceId || (rawStage !== 'title_abstract' && rawStage !== 'full_text')) {
      res.status(400).json({ error: 'evidenceId and stage (title_abstract | full_text) are required.' });
      return;
    }
    if (
      rawDecision !== 'include' &&
      rawDecision !== 'exclude' &&
      rawDecision !== 'maybe' &&
      rawDecision !== 'unscreened'
    ) {
      res.status(400).json({ error: 'decision must be include | exclude | maybe | unscreened.' });
      return;
    }
    const reviewerId = req.body?.reviewerId ? String(req.body.reviewerId).trim() : 'human';
    const rawCode = req.body?.exclusionReasonCode
      ? String(req.body.exclusionReasonCode).trim()
      : undefined;
    const exclusionReasonCode: PrismaExclusionReasonCode | undefined =
      rawCode && isValidExclusionReasonCode(rawCode) ? rawCode : undefined;
    const reason = req.body?.reason !== undefined ? String(req.body.reason) : undefined;

    const current = getOrInitPrisma2020State(session);
    const updated = recordPrismaStageDecision(current, {
      evidenceId,
      stage: rawStage as PrismaStage,
      decision: rawDecision as PrismaDecision,
      reviewerId,
      exclusionReasonCode,
      reason,
    });
    savePrisma2020State(session.id, updated);

    if (reviewerId === 'human') {
      session.prismaScreening = overridePrismaDecision(session.prismaScreening, session.evidence, {
        evidenceId,
        decision: rawDecision as PrismaDecision,
        reason,
      });
      persistAndBroadcastSession(session, true);
    }

    const conflicts = detectPrismaConflicts(updated, {
      stage: rawStage as PrismaStage,
      reviewerA: 'human',
      reviewerB: 'model',
    });
    res.json({ state: updated, counts: updated.counts, conflicts });
  });

  router.get('/api/councils/:id/prisma/conflicts', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const state = getOrInitPrisma2020State(session);
    const stageRaw = String(req.query.stage ?? 'title_abstract').trim().toLowerCase();
    const stage: PrismaStage = stageRaw === 'full_text' ? 'full_text' : 'title_abstract';
    const reviewerA = String(req.query.reviewerA ?? 'human').trim() || 'human';
    const reviewerB = String(req.query.reviewerB ?? 'model').trim() || 'model';
    const conflicts = detectPrismaConflicts(state, { stage, reviewerA, reviewerB });
    res.json({ conflicts });
  });

  router.get('/api/councils/:id/prisma/counts', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const state = getOrInitPrisma2020State(session);
    res.json({ counts: state.counts, deduplication: state.deduplication, state });
  });

  router.post('/api/councils/:id/prisma/active-learning/rank', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    let labels: ActiveLearningLabel[] = [];
    if (Array.isArray(req.body?.labels)) {
      labels = req.body.labels
        .filter(
          (item: Record<string, unknown>) =>
            typeof item?.evidenceId === 'string' &&
            (item?.label === 'include' || item?.label === 'exclude'),
        )
        .map((item: Record<string, unknown>) => ({
          evidenceId: String(item.evidenceId),
          label: item.label as 'include' | 'exclude',
          labeledAt: typeof item.labeledAt === 'string' ? item.labeledAt : undefined,
        }));
    } else {
      const state = getOrInitPrisma2020State(session);
      for (const id of state.deduplication.canonicalIds) {
        const rec = state.records[id];
        if (!rec) continue;
        if (rec.titleAbstract.decision === 'include' || rec.titleAbstract.decision === 'exclude') {
          labels.push({
            evidenceId: id,
            label: rec.titleAbstract.decision,
            labeledAt: rec.titleAbstract.updatedAt,
          });
        }
      }
    }

    const embeddings =
      req.body?.embeddings && typeof req.body.embeddings === 'object'
        ? (req.body.embeddings as Record<string, number[]>)
        : undefined;
    const targetRecall =
      typeof req.body?.targetRecall === 'number' ? req.body.targetRecall : undefined;
    const consecutiveIrrelevantThreshold =
      typeof req.body?.consecutiveIrrelevantThreshold === 'number'
        ? req.body.consecutiveIrrelevantThreshold
        : undefined;

    const ranking = rankActiveLearningCandidates({
      evidence: session.evidence,
      labels,
      embeddings,
      targetRecall,
      consecutiveIrrelevantThreshold,
    });
    res.json({ ranking });
  });

  router.get('/api/councils/:id/rob/templates', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    res.json({ templates: listRiskOfBiasTemplates() });
  });

  router.get('/api/councils/:id/rob', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const rawTool = String(req.query.tool ?? 'rob2').trim();
    const tool: RiskOfBiasTool = isValidRiskOfBiasTool(rawTool) ? rawTool : 'rob2';
    const store = loadRobAssessments<RiskOfBiasAssessment>(session.id);
    const assessments = Array.from(store.values()).filter((a) => a.tool === tool);
    const summary = summarizeRiskOfBias(assessments, tool);
    res.json({ assessments, summary });
  });

  router.put('/api/councils/:id/rob/:evidenceId', (req, res) => {
    const session = getCouncilSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const rawTool = String(req.body?.tool ?? 'rob2').trim();
    if (!isValidRiskOfBiasTool(rawTool)) {
      res.status(400).json({ error: 'tool must be rob2 | robins_i | nos_cohort | nos_case_control.' });
      return;
    }
    const domains =
      req.body?.domains && typeof req.body.domains === 'object'
        ? (req.body.domains as Record<string, RiskOfBiasDomainInput>)
        : {};
    const assessment = evaluateRiskOfBias({
      evidenceId: req.params.evidenceId,
      tool: rawTool,
      domains,
      notes: req.body?.notes !== undefined ? String(req.body.notes) : undefined,
      assessor: req.body?.assessor !== undefined ? String(req.body.assessor) : undefined,
    });
    const store = loadRobAssessments<RiskOfBiasAssessment>(session.id);
    store.set(`${rawTool}::${assessment.evidenceId}`, assessment);
    saveRobAssessments(session.id, Array.from(store.entries()));
    const allForTool = Array.from(store.values()).filter((a) => a.tool === rawTool);
    const summary = summarizeRiskOfBias(allForTool, rawTool);
    res.json({ assessment, summary });
  });

  return router;
}
