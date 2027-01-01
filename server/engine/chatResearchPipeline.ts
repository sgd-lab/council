import crypto from 'node:crypto';
import type {
  CouncilMember,
  CouncilSession,
  ResearchMode,
  ResearchProviderId,
  ThinkingLevelOption,
} from '../../src/council/types';
import { isMonitorName } from '../../src/council/protocol';
import { sanitizeVisualBlocksInMarkdown } from '../../src/council/visualIntelligence';
import { getActiveParallelPool } from '../researchMesh';
import {
  getProviderFromModelId,
  isNonGeminiModelId,
} from '../../src/council/modelCapabilities';
import { getResearchModeProfile } from '../../src/council/researchMode';
import { selectAcademicEnginesForQuery } from '../../src/council/academicGraph';
import { isLlmProviderConfigured } from '../llmProviderClient';
import { BudgetExceededError } from '../costLedger';
import {
  hasCouncilSessionInDb,
  promoteResearchLedgerToPinnedMemory,
  upsertRunCheckpoint,
  type RunCheckpointRecord,
} from '../chatsDb';
import {
  FAST_MODEL,
  hydrateSessionUsage,
  runWithTelemetryContext,
} from './engineUtils';
import { extractCitedEvidenceIds } from './auditAndPolish';
import { structuredLogger } from '../structuredLogger';
import {
  appendConversation,
  postBoardInternal,
  rebuildNarratorView,
  recordLiveActivity,
} from './narratorAndActivity';
import type {
  ChatResearchPipelineOptions,
  PipelineContext,
  PipelineDeps,
  PlanningStageResult,
  ScoutStageResult,
  SerializedPlanningCheckpoint,
  SerializedScoutCheckpoint,
} from './pipeline/types';
import { runPlanningStage } from './pipeline/planningStage';
import { runScoutStage, createGapFillIngestHandler } from './pipeline/scoutStage';
import { runCritiqueAndMatrixStage } from './pipeline/critiqueAndMatrixStage';
import { runSynthesisStage } from './pipeline/synthesisStage';
import { runAuditAndFinalizeStage } from './pipeline/auditAndFinalizeStage';
import { allocateSubAgentModels } from '../../src/council/subAgentAllocator';
import { getCachedModelCatalog } from '../modelCatalog';
import {
  buildSessionRoutingAllocationParams,
  resolveTaskModel,
} from './costQualityRouter';

export type { ChatResearchPipelineOptions } from './pipeline/types';

function hydratePlanningFromCheckpoint(
  session: CouncilSession,
  saved: SerializedPlanningCheckpoint,
  model: string,
): PlanningStageResult {
  const liveCatalog = getCachedModelCatalog();
  const scoutByBranchId = new Map<string, CouncilMember>();
  for (const [branchId, scoutName] of saved.scoutMemberNamesByBranchId ?? []) {
    const member = session.members.find((m) => m.name === scoutName);
    if (member) scoutByBranchId.set(branchId, member);
  }
  const allocationPlan = allocateSubAgentModels({
    catalog: liveCatalog.models,
    ...buildSessionRoutingAllocationParams(liveCatalog, session),
    preferredCoordinatorModel: model,
    exhaustedModelIds: [],
    modelPolicy: session.modelPolicy,
    subAgents: session.members
      .filter((m) => m.state !== 'killed')
      .map((m) => ({ name: m.name, role: m.role, title: m.title })),
  });
  return {
    plan: saved.plan,
    planRes: saved.planRes,
    validBranches: saved.validBranches,
    polishedTitle: saved.polishedTitle,
    topicBranches: saved.topicBranches,
    allocationPlan,
    assignmentByAgent: new Map(allocationPlan.assignmentList.map((a) => [a.agentName, a])),
    modelNameById: new Map(liveCatalog.models.map((m) => [m.id, m.shortLabel || m.label])),
    plannedAuthorName: saved.plannedAuthorName,
    plannedAuditorName: saved.plannedAuditorName,
    useChapterAuthors: saved.useChapterAuthors,
    chapterAuthorSpecList: saved.chapterAuthorSpecList,
    vaultInjectedCount: saved.vaultInjectedCount,
    scoutByBranchId,
    ...(saved.scoutThreadIdEntries ? { scoutThreadIds: new Map(saved.scoutThreadIdEntries) } : {}),
    branchCollectedIds: new Map(saved.branchCollectedEntries ?? []),
    referencedWorkIdsByEvId: new Map<string, string[]>(saved.referencedWorkIdsEntries ?? []),
    round1Tasks: saved.round1Tasks ?? [],
  };
}

function serializePlanningForCheckpoint(planned: PlanningStageResult): SerializedPlanningCheckpoint {
  return {
    plan: planned.plan,
    planRes: planned.planRes,
    validBranches: planned.validBranches,
    polishedTitle: planned.polishedTitle,
    topicBranches: planned.topicBranches,
    plannedAuthorName: planned.plannedAuthorName,
    plannedAuditorName: planned.plannedAuditorName,
    useChapterAuthors: planned.useChapterAuthors,
    chapterAuthorSpecList: planned.chapterAuthorSpecList,
    vaultInjectedCount: planned.vaultInjectedCount,
    branchCollectedEntries: Array.from(planned.branchCollectedIds.entries()),
    referencedWorkIdsEntries: Array.from(planned.referencedWorkIdsByEvId.entries()),
    round1Tasks: planned.round1Tasks,
    scoutMemberNamesByBranchId: Array.from(planned.scoutByBranchId.entries()).map(([b, m]) => [b, m.name]),
    ...(planned.scoutThreadIds ? { scoutThreadIdEntries: Array.from(planned.scoutThreadIds.entries()) } : {}),
  };
}

function serializeScoutForCheckpoint(
  scouted: ScoutStageResult,
  roundsCompleted: number,
): SerializedScoutCheckpoint {
  return {
    scoutBriefSections: scouted.scoutBriefSections,
    scoutBriefEntries: Array.from(scouted.scoutBriefByBranchId.entries()),
    roundsCompleted,
  };
}

export async function executeChatResearchPipeline(
  session: CouncilSession,
  userPrompt: string,
  assistantMsgId: string,
  model: string,
  thinkingLevel: ThinkingLevelOption,
  researchMode: ResearchMode,
  isFollowUp: boolean,
  controller: AbortController,
  deps: PipelineDeps,
  scopedDocIds?: string[],
  options?: ChatResearchPipelineOptions,
): Promise<void> {
  const { signal } = controller;
  const runId =
    options?.runId ||
    options?.resumeCheckpoint?.runId ||
    `run-${crypto.randomBytes(6).toString('hex')}`;
  const isRunOwner = (): boolean => {
    if (deps.isActiveRun) {
      return deps.isActiveRun(session.id, runId);
    }
    const current = deps.activeRunControllers.get(session.id);
    return current === controller;
  };

  const modeProfile = getResearchModeProfile(researchMode);
  const assistantMsg = session.chat.find((m) => m.id === assistantMsgId);
  if (assistantMsg && !assistantMsg.runId) {
    assistantMsg.runId = runId;
  }
  const coordinator = session.members.find((m) => m.name === 'coordinator');
  const monitor = session.members.find((m) => isMonitorName(m.name));

  const resumeCp = options?.resumeCheckpoint ?? null;
  const completedStages = new Set<string>(resumeCp?.completedStages ?? []);
  const checkpointData: Record<string, unknown> = { ...(resumeCp?.checkpoint ?? {}) };
  const startedAt = resumeCp?.startedAt ?? new Date().toISOString();
  const attempts = resumeCp ? resumeCp.attempts + 1 : 1;

  const saveCheckpoint: PipelineContext['saveCheckpoint'] = (stage, patch) => {
    if (!hasCouncilSessionInDb(session.id)) return;
    if (patch?.markCompletedStage) {
      completedStages.add(patch.markCompletedStage);
    }
    if (patch?.data) {
      Object.assign(checkpointData, patch.data);
    }
    try {
      const now = new Date().toISOString();
      upsertRunCheckpoint({
        runId,
        councilId: session.id,
        branchId: session.activeBranchId ?? 'main',
        assistantMsgId,
        kind: options?.targetedResearchMode ? 'targeted_research_append' : 'full_deep_research',
        status: patch?.status ?? 'running',
        currentStage: stage,
        completedStages: Array.from(completedStages),
        checkpoint: {
          ...checkpointData,
          userPrompt,
          model,
          thinkingLevel,
          researchMode,
          isFollowUp,
          targetedResearchMode: Boolean(options?.targetedResearchMode),
        },
        model,
        errorMessage: patch?.errorMessage ?? null,
        attempts,
        startedAt,
        heartbeatAt: now,
        completedAt: patch?.completedAt ?? null,
      });
    } catch (err) {
      console.error(`[checkpoint] Failed saving checkpoint for ${session.id}/${runId}@${stage}:`, err);
    }
  };

  const logMonitor = (text: string) => {
    if (!monitor || !isRunOwner()) return;
    appendConversation(monitor, { role: 'system', text });
  };

  const resetWorkingPieces = () => {
    if (!isRunOwner()) return;
    for (const m of session.members) {
      if (m.state === 'working') m.state = 'waiting';
    }
  };

  const setStage = (
    stage: CouncilSession['orchestrationStage'],
    statusText?: string,
    immediateSave = false,
  ) => {
    // Strict run-ownership guard (C-01): superseded runs MUST NOT mutate session state.
    if (!isRunOwner()) return;
    session.orchestrationStage = stage;
    if (assistantMsg) {
      assistantMsg.stage = stage === 'idle' ? 'planning' : stage;
      assistantMsg.runId = runId;
      if (statusText) assistantMsg.text = statusText;
      if (stage === 'done') assistantMsg.status = 'complete';
      else if (stage === 'stopped') assistantMsg.status = assistantMsg.partialText ? 'partial' : 'stopped';
      else if (stage === 'error') assistantMsg.status = assistantMsg.partialText ? 'partial' : 'error';
      else assistantMsg.status = 'streaming';
    }
    rebuildNarratorView(session);
    const isTerminal = stage === 'done' || stage === 'stopped' || stage === 'error';
    deps.broadcastSession(session, { immediate: immediateSave || isTerminal });
  };

  const handleStopped = () => {
    if (!isRunOwner()) return;
    resetWorkingPieces();
    saveCheckpoint(session.orchestrationStage || 'stopped', {
      status: 'interrupted',
      errorMessage: 'Run paused by stop signal.',
    });
    logMonitor('Pipeline paused by user stop signal; all workers returned to waiting.');
    structuredLogger.warn('pipeline', `Pipeline stopped: ${session.orchestrationStage || 'stopped'}`, {
      runId,
      councilId: session.id,
      stage: session.orchestrationStage || 'stopped',
      agent: 'coordinator',
    });
    setStage(
      'stopped',
      'Research run stopped. You can edit your message above and resend, or click Resume Run to continue from the last completed checkpoint.',
      true,
    );
  };

  if (signal.aborted || !isRunOwner()) {
    handleStopped();
    return;
  }

  const effectiveModel = options?.pinnedModel?.trim() || model;
  const selectedProvider = getProviderFromModelId(effectiveModel);
  const hasModelCredentials = isLlmProviderConfigured(selectedProvider);
  if (!hasModelCredentials) {
    session.lastFailedPrompt = userPrompt;
    saveCheckpoint('planning', {
      status: 'failed',
      errorMessage: `${selectedProvider.toUpperCase()} credentials are not configured.`,
      completedAt: new Date().toISOString(),
    });
    setStage(
      'error',
      selectedProvider === 'custom'
        ? 'Custom LLM endpoint base URL is not configured yet. Add it in Settings > Providers to run live research.'
        : `${selectedProvider.toUpperCase()} credentials are not configured on the server yet. Add them in Settings > Providers to run live multi-agent research and report synthesis.`,
      true,
    );
    return;
  }

  const cachedCatalogForRouting = getCachedModelCatalog();
  const routedFastHelper = resolveTaskModel({
    task: 'extraction',
    requestedModel:
      isNonGeminiModelId(effectiveModel) && !isLlmProviderConfigured('gemini')
        ? effectiveModel
        : FAST_MODEL,
    session,
    catalog: cachedCatalogForRouting.models,
    isExplicitOverride: Boolean(options?.pinnedModel?.trim()),
  });
  const fastHelperModel = routedFastHelper.model;

  const ctx: PipelineContext = {
    runId,
    isRunOwner,
    completedStages,
    checkpointData,
    saveCheckpoint,
    session,
    userPrompt,
    assistantMsg,
    model: effectiveModel,
    thinkingLevel,
    researchMode,
    modeProfile,
    isFollowUp,
    targetedResearchMode: Boolean(options?.targetedResearchMode),
    explicitSubAgentCount: options?.subAgentCount,
    explicitPinnedModel: options?.pinnedModel?.trim() || undefined,
    controller,
    signal,
    scopedDocIds,
    coordinator,
    monitor,
    fastHelperModel,
    activePool: getActiveParallelPool(session.providerPolicy),
    academicEngines: selectAcademicEnginesForQuery(userPrompt, researchMode),
    providersUsedSet: new Set<ResearchProviderId>(),
    metrics: {
      runStartMs: Date.now(),
      totalDeepPagesRead: Number(checkpointData.totalDeepPagesRead ?? 0),
      totalImagesFound: Number(checkpointData.totalImagesFound ?? 0),
      gapFillRuns: Number(checkpointData.gapFillRuns ?? 0),
      scoutBriefsCount: Number(checkpointData.scoutBriefsCount ?? 0),
      academicPapersIndexed: Number(checkpointData.academicPapersIndexed ?? 0),
      citationGraphExpanded: Number(checkpointData.citationGraphExpanded ?? 0),
      scoutRoundsCompleted: Number(checkpointData.scoutRoundsCompleted ?? 0),
      chaptersDrafted: Number(checkpointData.chaptersDrafted ?? 0),
      remediationApplied: Boolean(checkpointData.remediationApplied),
    },
    deps,
    logMonitor,
    resetWorkingPieces,
    setStage,
    handleStopped,
  };

  saveCheckpoint(resumeCp?.currentStage || 'planning', { status: 'running' });
  structuredLogger.info('pipeline', `Pipeline ${resumeCp ? 'resumed' : 'started'} (${researchMode}, model=${effectiveModel})`, {
    runId,
    councilId: session.id,
    stage: resumeCp?.currentStage || 'planning',
    agent: 'coordinator',
    meta: { attempts, resumedStages: Array.from(completedStages) },
  });

  try {
    // Stage 1: Planning (skip if already completed in resume checkpoint)
    let planned: PlanningStageResult | null = null;
    if (completedStages.has('planning') && checkpointData.planning) {
      planned = hydratePlanningFromCheckpoint(
        session,
        checkpointData.planning as SerializedPlanningCheckpoint,
        effectiveModel,
      );
      logMonitor(`Resumed run ${runId}: skipped completed stage "planning".`);
    } else {
      planned = await runWithTelemetryContext(
        { session, runId, agentName: 'coordinator', stage: 'planning' },
        () => runPlanningStage(ctx),
      );
      if (!planned || !isRunOwner()) return;
      saveCheckpoint('scout_r1', {
        markCompletedStage: 'planning',
        data: { planning: serializePlanningForCheckpoint(planned) },
      });
      if (hasCouncilSessionInDb(session.id) && planned.plan.mainThesis) {
        try {
          promoteResearchLedgerToPinnedMemory(session.id, [
            {
              title: `Thesis: ${planned.polishedTitle}`.slice(0, 120),
              content: planned.plan.mainThesis,
              priority: 150,
              sourceMessageId: assistantMsgId,
            },
          ]);
        } catch {}
      }
    }

    // Stage 2: Scouts (skip if already completed in resume checkpoint)
    let scouted: ScoutStageResult | null = null;
    if (completedStages.has('scout') && checkpointData.scout) {
      const savedScout = checkpointData.scout as SerializedScoutCheckpoint;
      scouted = {
        scoutBriefSections: savedScout.scoutBriefSections ?? [],
        scoutBriefByBranchId: new Map(savedScout.scoutBriefEntries ?? []),
        safeIngestOutcomes: createGapFillIngestHandler(ctx, planned!),
      };
      ctx.metrics.scoutRoundsCompleted = savedScout.roundsCompleted ?? ctx.metrics.scoutRoundsCompleted;
      logMonitor(`Resumed run ${runId}: skipped completed stage "scout".`);
    } else {
      scouted = await runWithTelemetryContext(
        { session, runId, agentName: 'scout', stage: 'scout' },
        () => runScoutStage(ctx, planned!),
      );
      if (!scouted || !isRunOwner()) return;
      saveCheckpoint('critique_matrix', {
        markCompletedStage: 'scout',
        data: {
          scout: serializeScoutForCheckpoint(scouted, ctx.metrics.scoutRoundsCompleted),
          totalDeepPagesRead: ctx.metrics.totalDeepPagesRead,
          totalImagesFound: ctx.metrics.totalImagesFound,
          scoutBriefsCount: ctx.metrics.scoutBriefsCount,
          academicPapersIndexed: ctx.metrics.academicPapersIndexed,
          citationGraphExpanded: ctx.metrics.citationGraphExpanded,
          scoutRoundsCompleted: ctx.metrics.scoutRoundsCompleted,
        },
      });
    }

    // Stage 3: Critique & Matrix (skip if already completed in resume checkpoint)
    if (completedStages.has('critique_matrix')) {
      logMonitor(`Resumed run ${runId}: skipped completed stage "critique_matrix".`);
    } else {
      const readyForSynthesis = await runWithTelemetryContext(
        { session, runId, agentName: 'extractor', stage: 'critique_matrix' },
        () => runCritiqueAndMatrixStage(ctx, planned!, scouted!),
      );
      if (!readyForSynthesis || !isRunOwner()) return;
      saveCheckpoint('synthesis', {
        markCompletedStage: 'critique_matrix',
        data: {
          gapFillRuns: ctx.metrics.gapFillRuns,
          totalDeepPagesRead: ctx.metrics.totalDeepPagesRead,
          totalImagesFound: ctx.metrics.totalImagesFound,
        },
      });
    }

    // Stage 4: Synthesis (skip if already completed and manuscript exists, e.g. rerun-from audit)
    let synthesized;
    if (completedStages.has('synthesis') && session.report?.markdown?.trim().length > 0) {
      const leadAuthor =
        session.members.find((m) => m.name === planned.plannedAuthorName) ||
        session.members.find((m) => m.role === 'author' && m.state !== 'killed') ||
        session.members.find((m) => m.name === 'coordinator') ||
        session.members[0];
      const auditorPiece =
        session.members.find((m) => m.name === planned.plannedAuditorName) ||
        session.members.find((m) => m.role === 'auditor' && m.state !== 'killed') ||
        session.members.find((m) => m.name === 'coordinator') ||
        session.members[0];
      const cleanedReport = session.report.markdown;
      const activeEvidence = session.evidence.filter((e) => !e.isRetracted && !e.tierBlocked);
      const validEvidenceIds = new Set(activeEvidence.map((e) => e.id));
      const citedIds = extractCitedEvidenceIds(cleanedReport).filter((id) =>
        validEvidenceIds.has(id),
      );
      const allowedImageUrls = new Set(
        activeEvidence.map((e) => e.imageUrl).filter((u): u is string => Boolean(u)),
      );
      const resumedSanitized = sanitizeVisualBlocksInMarkdown(
        cleanedReport,
        validEvidenceIds,
        allowedImageUrls,
      );
      synthesized = {
        leadAuthor,
        auditorPiece,
        finalTitle: session.report.title || planned.polishedTitle || session.title,
        cleanedReport,
        citedIds,
        reportRes: {
          text: cleanedReport,
          usedModel: leadAuthor?.model || effectiveModel,
          durationMs: 0,
          continuationsUsed: 0,
          truncated: Boolean(session.report.truncated),
        },
        sanitized: resumedSanitized,
        totalInteractiveVisuals:
          resumedSanitized.keptVisuals +
          resumedSanitized.keptCharts +
          resumedSanitized.keptDiagrams,
        reportTruncated: Boolean(session.report.truncated),
        validEvidenceIds,
        allowedImageUrls,
        buildTruncationWarning: () => session.report.truncationWarning || '',
      };
      logMonitor(`Resumed run ${runId}: skipped completed stage "synthesis".`);
    } else {
      synthesized = await runWithTelemetryContext(
        { session, runId, agentName: planned.plannedAuthorName || 'author', stage: 'synthesis' },
        () => runSynthesisStage(ctx, planned!, scouted!),
      );
      if (!synthesized || !isRunOwner()) return;
      saveCheckpoint('audit', {
        markCompletedStage: 'synthesis',
        data: {
          chaptersDrafted: ctx.metrics.chaptersDrafted,
          reportRevision: session.report.revision,
        },
      });
    }

    // Stage 5: Audit & Remediation
    await runWithTelemetryContext(
      { session, runId, agentName: planned.plannedAuditorName || 'auditor', stage: 'audit' },
      () => runAuditAndFinalizeStage(ctx, planned!, synthesized!),
    );
    if (!isRunOwner()) return;
    saveCheckpoint('done', {
      status: 'completed',
      markCompletedStage: 'audit',
      completedAt: new Date().toISOString(),
      data: {
        remediationApplied: ctx.metrics.remediationApplied,
      },
    });
    structuredLogger.info('pipeline', `Pipeline completed cleanly`, {
      runId,
      councilId: session.id,
      stage: 'done',
      agent: 'coordinator',
      meta: { durationMs: Date.now() - ctx.metrics.runStartMs },
    });
  } catch (err) {
    // Strict run-ownership guard (C-01): superseded runs MUST NOT overwrite active run state.
    if (!isRunOwner()) return;
    if (signal.aborted) {
      handleStopped();
      return;
    }
    if (err instanceof BudgetExceededError) {
      resetWorkingPieces();
      hydrateSessionUsage(session);
      const notice = `Budget cap of $${err.budgetCapUsd.toFixed(4)} reached (spent $${err.totalCostUsd.toFixed(4)}). Research run halted gracefully so no additional API spend occurs. Increase or clear the budget cap in Council Trace or Settings to resume.`;
      postBoardInternal(
        session,
        'monitor-watchdog',
        `@all [budget] ${notice}`,
        'main',
        { skipWake: true },
      );
      logMonitor(notice);
      recordLiveActivity(session, {
        agentName: 'coordinator',
        role: 'coordinator',
        model,
        kind: 'error',
        status: 'error',
        title: 'Budget cap reached — run halted gracefully',
        detail: notice,
      });
      saveCheckpoint(session.orchestrationStage || 'stopped', {
        status: 'paused',
        errorMessage: notice,
      });
      setStage('stopped', notice, true);
      return;
    }
    const rawMsg = err instanceof Error ? err.message : String(err);
    session.lastFailedPrompt = userPrompt;
    resetWorkingPieces();
    let friendly = `Research run stopped: ${rawMsg}`;
    if (/403|401|API_KEY_INVALID|PERMISSION_DENIED/i.test(rawMsg)) {
      friendly = `Provider API authentication failed (${rawMsg}). Please verify your API key in Settings > Providers.`;
    } else if (/429|RESOURCE_EXHAUSTED/i.test(rawMsg)) {
      friendly = `Provider API quota reached (${rawMsg}). Switch models or configure another provider in Settings > Providers.`;
    }
    logMonitor(`Pipeline error: ${rawMsg}`);
    structuredLogger.error('pipeline', `Pipeline error: ${rawMsg}`, {
      runId,
      councilId: session.id,
      stage: session.orchestrationStage || 'error',
      agent: 'coordinator',
    });
    recordLiveActivity(session, {
      agentName: 'coordinator',
      role: 'coordinator',
      model,
      kind: 'error',
      status: 'error',
      title: 'Research pipeline interrupted',
      detail: friendly,
    });
    saveCheckpoint(session.orchestrationStage || 'error', {
      status: 'interrupted',
      errorMessage: rawMsg,
    });
    setStage('error', friendly, true);
  } finally {
    if (isRunOwner() && deps.activeRunControllers.get(session.id) === controller) {
      deps.activeRunControllers.delete(session.id);
    }
  }
}
