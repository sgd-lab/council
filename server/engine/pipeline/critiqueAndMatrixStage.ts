import { Type } from '../../genaiTypes';
import type {
  EvidenceRecord,
  StormDagNodeTrace,
  StormStateTransition,
} from '../../../src/council/types';
import { saveCouncilSession } from '../../workspaceStore';
import {
  executeParallelResearchBatch,
  type ParallelBatchTask,
} from '../../researchMesh';
import { buildFallbackExtractionMatrix } from '../../../src/council/scholarlyExport';
import {
  extractEvidenceMatrixWithLLM,
  runStormPeerReviewWithLLM,
} from '../../scholarlyPipeline';
import { BudgetExceededError } from '../../costLedger';
import { getCachedModelCatalog } from '../../modelCatalog';
import { resolveTaskModel } from '../costQualityRouter';
import { extractHostname } from '../engineUtils';
import {
  callGeminiWithThinkingFallback,
  parseJsonObjectSafely,
} from '../modelGateway';
import {
  runDeepReadPool,
  type GapFillCheckOutput,
} from '../scoutExecution';
import {
  appendConversation,
  postBoardInternal,
} from '../narratorAndActivity';
import {
  completeSubagentSafe,
  emitSubagentWorkSafe,
  registerPipelineSubagent,
  rootThreadIdForCouncil,
} from '../../orchestration/subagentBridge';
import type {
  PipelineContext,
  PlanningStageResult,
  ScoutStageResult,
} from './types';

export async function runCritiqueAndMatrixStage(
  ctx: PipelineContext,
  planned: PlanningStageResult,
  scouted: ScoutStageResult,
): Promise<boolean> {
  const {
    session,
    model,
    researchMode,
    modeProfile,
    signal,
    coordinator,
    fastHelperModel,
    metrics,
    logMonitor,
    setStage,
    handleStopped,
  } = ctx;

  const {
    plan,
    planRes,
    polishedTitle,
    topicBranches,
    allocationPlan,
  } = planned;

  const { scoutBriefSections, safeIngestOutcomes } = scouted;

  let stormFollowUpQueries: string[] = [];
  if (modeProfile.runGapFillPass && !signal.aborted && ctx.isRunOwner() && session.evidence.length >= 3) {
    if (coordinator) coordinator.state = 'working';
    setStage(
      'researching',
      `Convening 3-expert STORM peer-review roundtable to interrogate ${session.evidence.length} sources for blind spots...`,
    );
    try {
      const personaModelPool = Array.from(
        new Set(
          [
            ...allocationPlan.availablePool.map((m) => m.id),
            fastHelperModel,
            planRes.usedModel,
          ].filter(Boolean),
        ),
      );
      const liveCatForStorm = getCachedModelCatalog();
      const stormSynthRoute = resolveTaskModel({
        task: 'synthesis',
        requestedModel:
          allocationPlan.availablePool.find((m) => m.tier === 'deep')?.id ||
          planRes.usedModel ||
          model,
        session,
        catalog: liveCatForStorm.models,
        isExplicitOverride: Boolean(ctx.explicitPinnedModel),
      });
      const stormSmallRoute = resolveTaskModel({
        task: 'scouting',
        requestedModel: fastHelperModel,
        session,
        catalog: liveCatForStorm.models,
        isExplicitOverride: Boolean(ctx.explicitPinnedModel),
      });
      const frontierSynthesisModel = stormSynthRoute.model;
      const liveTransitions: StormStateTransition[] = [];
      const liveNodeMap = new Map<string, StormDagNodeTrace>();
      const publishLiveStormProgress = (statusText?: string) => {
        if (signal.aborted || !ctx.isRunOwner()) return;
        const latestState = liveTransitions[liveTransitions.length - 1]?.to ?? 'INIT';
        session.stormRoundtable = {
          ...(session.stormRoundtable ?? {
            generatedAt: new Date().toISOString(),
            personas: [],
            consensusPoints: [],
            unresolvedTensions: [],
            blindSpots: [],
            targetedFollowUpQueries: [],
          }),
          stateMachineState: latestState,
          transitions: [...liveTransitions],
          dagNodes: Array.from(liveNodeMap.values()),
        };
        if (statusText) {
          setStage('researching', statusText);
        } else {
          ctx.deps.broadcastSession(session);
        }
      };

      const stormResult = await runStormPeerReviewWithLLM({
        topic: polishedTitle,
        mainThesis: plan.mainThesis,
        branches: topicBranches,
        scoutBriefsSummary: scoutBriefSections.join('\n\n'),
        evidence: session.evidence,
        personaModels: personaModelPool,
        synthesisModel: frontierSynthesisModel,
        smallModel: stormSmallRoute.model,
        frontierModel: frontierSynthesisModel,
        catalog: allocationPlan.availablePool,
        councilId: session.id,
        parentThreadId: rootThreadIdForCouncil(session.id),
        wavePhase: 'Critique',
        signal,
        callModel: (p) => callGeminiWithThinkingFallback(p),
        onStateTransition: (transition) => {
          liveTransitions.push(transition);
          publishLiveStormProgress(`STORM peer-review [${transition.to}]: ${transition.reason}`);
        },
        onNodeTransition: (trace) => {
          liveNodeMap.set(trace.id, trace);
          publishLiveStormProgress();
        },
      });

      if (!signal.aborted && ctx.isRunOwner() && stormResult.personas.length > 0) {
        session.stormRoundtable = stormResult;
        stormFollowUpQueries = stormResult.targetedFollowUpQueries.slice(0, 2);
        if (coordinator) {
          appendConversation(coordinator, {
            role: 'assistant',
            kind: 'thinking',
            title: `STORM Peer-Review Roundtable (${stormResult.personas.length} critics · ${stormResult.blindSpots.length} blind spots)`,
            model: coordinator.model,
            thinkingText: stormResult.personas
              .map((p) => `${p.personaName} (${p.disciplineLens}): ${p.coreThesisChallenge}`)
              .join('\n\n'),
            text: `Convened ${stormResult.personas.map((p) => p.personaName).join(', ')}: surfaced ${stormResult.blindSpots.length} blind spot(s) and ${stormResult.unresolvedTensions.length} unresolved literature tension(s).`,
          });
        }
        postBoardInternal(
          session,
          'coordinator',
          `Completed STORM multi-perspective peer-review roundtable (${stormResult.personas.length} expert critics → ${stormResult.blindSpots.length} blind spots, ${stormResult.unresolvedTensions.length} literature tensions).`,
          'verification',
          { skipWake: true },
        );
        saveCouncilSession(session);
      } else if (!signal.aborted && ctx.isRunOwner()) {
        session.stormRoundtable = {
          ...(session.stormRoundtable ?? stormResult),
          generatedAt: new Date().toISOString(),
          stateMachineState: 'FAILED',
        };
        saveCouncilSession(session);
      }
    } catch (err) {
      if (err instanceof BudgetExceededError) throw err;
      const errMsg = err instanceof Error ? err.message : String(err);
      console.warn(`[critique] STORM roundtable failed: ${errMsg}`);
      if (!signal.aborted && ctx.isRunOwner()) {
        session.stormRoundtable = {
          ...(session.stormRoundtable ?? {
            generatedAt: new Date().toISOString(),
            personas: [],
            consensusPoints: [],
            unresolvedTensions: [],
            blindSpots: [],
            targetedFollowUpQueries: [],
          }),
          generatedAt: new Date().toISOString(),
          stateMachineState: 'FAILED',
        };
        saveCouncilSession(session);
      }
      postBoardInternal(
        session,
        'coordinator',
        `STORM peer-review roundtable failed (${errMsg}). Continuing with indexed evidence; retry STORM after checking provider health.`,
        'verification',
        { skipWake: true },
      );
    } finally {
      if (coordinator) coordinator.state = 'waiting';
    }
  }

  if (modeProfile.runGapFillPass && !signal.aborted && ctx.isRunOwner()) {
    if (coordinator) coordinator.state = 'working';
    setStage(
      'researching',
      `Indexed ${session.evidence.length} sources (${metrics.totalDeepPagesRead} pages deep-read). Coordinator verifying coverage & closing peer-review blind spots...`,
    );

    try {
      const compactCoverage = session.evidence
        .filter((e) => !e.isRetracted && !e.tierBlocked)
        .slice(-22)
        .map((e) => `[${e.id}] ${e.title}: ${e.rawSnippet.slice(0, 170)}`)
        .join('\n');

      const gapRes = await callGeminiWithThinkingFallback({
        model: fastHelperModel,
        thinkingLevel: 'LOW',
        signal,
        systemInstruction:
          'You are the Council Chair auditing evidence completeness mid-run BEFORE final report synthesis. Check whether the indexed sources contain enough concrete numbers, regional/comparative figures, and counter-evidence to substantiate the thesis and build an accurate quantitative chart. If any critical fact, benchmark number, or counter-argument is missing or unverified, output 1 to 3 laser-focused verification search queries; otherwise set needsGapFill=false.',
        contents: `Thesis: ${plan.mainThesis}\nTracks: ${topicBranches.map((b) => `${b.topic} (${b.subtopics.join(', ')})`).join(' | ')}\n${stormFollowUpQueries.length > 0 ? `STORM Peer-Review Blind-Spot Queries: ${stormFollowUpQueries.join(' | ')}\n` : ''}\nIndexed Evidence (${session.evidence.length} total):\n${compactCoverage}\n\nReturn JSON.`,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            needsGapFill: { type: Type.BOOLEAN },
            gapSummary: { type: Type.STRING },
            verificationQueries: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: ['needsGapFill', 'gapSummary', 'verificationQueries'],
        },
      });

      const gapChildTid = await registerPipelineSubagent({
        councilId: session.id,
        parentThreadId: rootThreadIdForCouncil(session.id),
        parentTitle: polishedTitle || session.title,
        agentKey: 'gap-check-critique',
        title: 'Mid-run Coverage & Gap Critique',
        role: 'verifier',
        wavePhase: 'Critique',
        source: researchMode === 'deep' ? 'deep_research' : 'fast_research',
        model: gapRes.usedModel || fastHelperModel,
        prompt: `Audit completeness across ${session.evidence.length} indexed sources against thesis: ${plan.mainThesis}`,
        objective: 'Verify coverage, identify missing quantitative evidence, and propose gap-fill searches.',
        interactive: true,
        budgetCapUsd: session.budgetCapUsd ?? null,
        status: 'running',
      });
      if (gapChildTid) {
        emitSubagentWorkSafe(gapChildTid, {
          type: 'reasoning',
          title: 'Coverage & gap evaluation',
          text: gapRes.thinkingText || gapRes.text.slice(0, 600),
          streaming: false,
        });
        completeSubagentSafe(gapChildTid, {
          status: 'completed',
          result: `Audited ${session.evidence.length} sources.`,
        });
      }

      if (!signal.aborted && ctx.isRunOwner()) {
        const gapParsed =
          parseJsonObjectSafely<GapFillCheckOutput>(gapRes.text) ?? {
            needsGapFill: false,
            gapSummary: 'Coverage check completed with fallback defaults.',
            verificationQueries: [],
          };
        const rawGapQueries = (Array.isArray(gapParsed.verificationQueries) ? gapParsed.verificationQueries : [])
          .map((q) => String(q).trim())
          .filter((q) => q.length > 6);
        const mergedGapSet = new Set<string>();
        const gapQueries: string[] = [];
        for (const q of [...stormFollowUpQueries, ...rawGapQueries]) {
          const k = q.toLowerCase();
          if (mergedGapSet.has(k)) continue;
          mergedGapSet.add(k);
          gapQueries.push(q);
          if (gapQueries.length >= 4) break;
        }

        if (coordinator) {
          appendConversation(coordinator, {
            role: 'assistant',
            kind: 'thinking',
            title: 'Mid-run evidence coverage check',
            model: gapRes.usedModel,
            durationMs: gapRes.durationMs,
            thinkingText: gapRes.thinkingText || gapParsed.gapSummary,
            text:
              (gapParsed.needsGapFill || stormFollowUpQueries.length > 0) && gapQueries.length > 0
                ? `Detected coverage gap: ${gapParsed.gapSummary}. Launching ${gapQueries.length} targeted verification search${gapQueries.length === 1 ? '' : 'es'} (including ${stormFollowUpQueries.length} STORM blind-spot query${stormFollowUpQueries.length === 1 ? '' : 's'}).`
                : `Coverage check passed across ${session.evidence.length} sources: ${gapParsed.gapSummary}`,
          });
        }

        if ((gapParsed.needsGapFill || stormFollowUpQueries.length > 0) && gapQueries.length > 0) {
          metrics.gapFillRuns = gapQueries.length;
          logMonitor(`Phase 2.5 gap-fill triggered (${gapQueries.length} targeted queries): ${gapParsed.gapSummary}`);
          setStage(
            'researching',
            `Running ${gapQueries.length} mid-run verification searches to close data & peer-review gaps...`,
          );

          const gapStartIdx = session.evidence.length;
          const gapTasks: ParallelBatchTask[] = gapQueries.map((q, i) => ({
            id: `gap-${i + 1}`,
            query: q,
            assignedScout: 'coordinator',
            maxResults: 4,
          }));

          const gapOutcomes = await executeParallelResearchBatch({
            tasks: gapTasks,
            policy: session.providerPolicy,
            preferredGroundingModel: model,
            signal,
            onRateWait: ({ reason }) => {
              logMonitor(`Rate scheduler (gap-fill): ${reason}`);
              setStage('researching', `${reason} — completing verification wave...`);
            },
          });

          if (!signal.aborted && ctx.isRunOwner()) {
            safeIngestOutcomes(gapOutcomes);
            const gapAdded = session.evidence.slice(gapStartIdx);
            const gapPagesRead: EvidenceRecord[] = [];
            const gapDeep = await runDeepReadPool(
              gapAdded,
              signal,
              6,
              4,
              (ev) => {
                gapPagesRead.push(ev);
              },
              6_500,
            );
            if (!signal.aborted && ctx.isRunOwner()) {
            metrics.totalDeepPagesRead += gapDeep.pagesRead;
            metrics.totalImagesFound += gapDeep.imagesFound;

            if (session.stormRoundtable && stormFollowUpQueries.length > 0) {
              const ranLower = new Set(gapQueries.map((q) => q.toLowerCase()));
              for (const bs of session.stormRoundtable.blindSpots) {
                if (bs.suggestedQuery && ranLower.has(bs.suggestedQuery.toLowerCase())) {
                  bs.addressedInGapFill = true;
                }
              }
            }

            if (coordinator && gapPagesRead.length > 0) {
              appendConversation(coordinator, {
                role: 'tool',
                kind: 'page_read',
                title: `Deep-read ${gapPagesRead.length} gap-fill page${gapPagesRead.length === 1 ? '' : 's'}`,
                model: coordinator.model,
                toolName: 'deep_read_pages',
                pagesRead: gapPagesRead.map((p) => ({
                  title: p.title,
                  url: p.url,
                  domain: extractHostname(p.url),
                  wordCount: p.pageWordCount,
                  excerpt: (p.fullTextExcerpt || p.rawSnippet).slice(0, 320),
                  hasImage: Boolean(p.imageUrl),
                  evidenceId: p.id,
                })),
                text: `Deep-read ${gapPagesRead.length} verification source${gapPagesRead.length === 1 ? '' : 's'} before synthesis.`,
              });
            }

            postBoardInternal(
              session,
              'coordinator',
              `Completed mid-run verification wave (${gapQueries.length} gap-fill queries → +${gapAdded.length} verified sources; ${session.evidence.length} total).`,
              'sources',
              { skipWake: true },
            );
            }
          }
        }
      }
    } catch (err) {
      if (err instanceof BudgetExceededError) throw err;
      const errMsg = err instanceof Error ? err.message : String(err);
      console.warn(`[critique] Mid-run gap-fill verification failed: ${errMsg}`);
      postBoardInternal(
        session,
        'coordinator',
        `Mid-run verification gap-fill wave failed (${errMsg}). Proceeding to synthesis with ${session.evidence.length} existing sources.`,
        'sources',
        { skipWake: true },
      );
    } finally {
      if (coordinator) coordinator.state = 'waiting';
    }
  }

  if (!signal.aborted && ctx.isRunOwner() && session.evidence.length > 0) {
    if (researchMode === 'deep') {
      setStage(
        'researching',
        `Extracting structured Evidence Matrix across ${Math.min(18, session.evidence.length)} verified sources...`,
      );
      try {
        const matrixRoute = resolveTaskModel({
          task: 'extraction',
          requestedModel: fastHelperModel,
          session,
          catalog: getCachedModelCatalog().models,
          isExplicitOverride: Boolean(ctx.explicitPinnedModel),
        });
        const extractedMatrix = await extractEvidenceMatrixWithLLM({
          topic: polishedTitle,
          mainThesis: plan.mainThesis,
          evidence: session.evidence,
          model: matrixRoute.model,
          signal,
          callModel: (p) => callGeminiWithThinkingFallback(p),
        });
        if (signal.aborted || !ctx.isRunOwner()) {
          if (ctx.isRunOwner()) handleStopped();
          return false;
        }
        session.extractionMatrix = extractedMatrix;
        if (coordinator) {
          appendConversation(coordinator, {
            role: 'assistant',
            kind: 'processing',
            title: `Built Evidence Extraction Matrix (${session.extractionMatrix.rows.length} rows × ${session.extractionMatrix.columns.length} cols)`,
            model: session.extractionMatrix.model || fastHelperModel,
            text: `Extracted structured empirical columns (${session.extractionMatrix.columns.map((c) => c.label).join(', ')}) with verbatim quotes across ${session.extractionMatrix.rows.length} sources.`,
          });
        }
        saveCouncilSession(session);
      } catch (err) {
        if (err instanceof BudgetExceededError) throw err;
        if (signal.aborted || !ctx.isRunOwner()) {
          if (ctx.isRunOwner()) handleStopped();
          return false;
        }
        session.extractionMatrix = buildFallbackExtractionMatrix(session.evidence);
      }
    } else {
      session.extractionMatrix = buildFallbackExtractionMatrix(session.evidence);
    }
  }

  if (signal.aborted || !ctx.isRunOwner()) {
    handleStopped();
    return false;
  }

  logMonitor(
    `Phase 2 + 2.5 complete in ${Math.round((Date.now() - metrics.runStartMs) / 1000)}s: ${session.evidence.length} total sources, ${metrics.totalDeepPagesRead} pages deep-read, ${metrics.totalImagesFound} source image(s), ${metrics.gapFillRuns} gap-fill query(s).`,
  );
  return true;
}
