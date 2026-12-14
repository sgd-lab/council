import type {
  CouncilSession,
  ResearchMode,
  ResearchProviderId,
  ThinkingLevelOption,
} from '../../src/council/types';
import { isMonitorName } from '../../src/council/protocol';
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
  FAST_MODEL,
  hydrateSessionUsage,
} from './engineUtils';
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
} from './pipeline/types';
import { runPlanningStage } from './pipeline/planningStage';
import { runScoutStage } from './pipeline/scoutStage';
import { runCritiqueAndMatrixStage } from './pipeline/critiqueAndMatrixStage';
import { runSynthesisStage } from './pipeline/synthesisStage';
import { runAuditAndFinalizeStage } from './pipeline/auditAndFinalizeStage';

export type { ChatResearchPipelineOptions } from './pipeline/types';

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
  const modeProfile = getResearchModeProfile(researchMode);
  const assistantMsg = session.chat.find((m) => m.id === assistantMsgId);
  const coordinator = session.members.find((m) => m.name === 'coordinator');
  const monitor = session.members.find((m) => isMonitorName(m.name));

  const logMonitor = (text: string) => {
    if (!monitor) return;
    appendConversation(monitor, { role: 'system', text });
  };

  const resetWorkingPieces = () => {
    for (const m of session.members) {
      if (m.state === 'working') m.state = 'waiting';
    }
  };

  const setStage = (
    stage: CouncilSession['orchestrationStage'],
    statusText?: string,
    immediateSave = false,
  ) => {
    session.orchestrationStage = stage;
    if (assistantMsg) {
      assistantMsg.stage = stage === 'idle' ? 'planning' : stage;
      if (statusText) assistantMsg.text = statusText;
    }
    rebuildNarratorView(session);
    const isTerminal = stage === 'done' || stage === 'stopped' || stage === 'error';
    deps.broadcastSession(session, { immediate: immediateSave || isTerminal });
  };

  const handleStopped = () => {
    resetWorkingPieces();
    logMonitor('Pipeline paused by user stop signal; all workers returned to waiting.');
    setStage(
      'stopped',
      'Research run stopped. You can edit your message above and resend, or click Retry to resume.',
      true,
    );
  };

  if (signal.aborted) {
    handleStopped();
    return;
  }

  const effectiveModel = options?.pinnedModel?.trim() || model;
  const selectedProvider = getProviderFromModelId(effectiveModel);
  const hasModelCredentials = isLlmProviderConfigured(selectedProvider);
  if (!hasModelCredentials) {
    session.lastFailedPrompt = userPrompt;
    setStage(
      'error',
      selectedProvider === 'custom'
        ? 'Custom LLM endpoint base URL is not configured yet. Add it in Settings > Providers to run live research.'
        : `${selectedProvider.toUpperCase()} credentials are not configured on the server yet. Add them in Settings > Providers to run live multi-agent research and report synthesis.`,
      true,
    );
    return;
  }

  const fastHelperModel =
    isNonGeminiModelId(effectiveModel) && !isLlmProviderConfigured('gemini')
      ? effectiveModel
      : FAST_MODEL;

  const ctx: PipelineContext = {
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
      totalDeepPagesRead: 0,
      totalImagesFound: 0,
      gapFillRuns: 0,
      scoutBriefsCount: 0,
      academicPapersIndexed: 0,
      citationGraphExpanded: 0,
      scoutRoundsCompleted: 0,
      chaptersDrafted: 0,
      remediationApplied: false,
    },
    deps,
    logMonitor,
    resetWorkingPieces,
    setStage,
    handleStopped,
  };

  try {
    const planned = await runPlanningStage(ctx);
    if (!planned) return;

    const scouted = await runScoutStage(ctx, planned);
    if (!scouted) return;

    const readyForSynthesis = await runCritiqueAndMatrixStage(ctx, planned, scouted);
    if (!readyForSynthesis) return;

    const synthesized = await runSynthesisStage(ctx, planned, scouted);
    if (!synthesized) return;

    await runAuditAndFinalizeStage(ctx, planned, synthesized);
  } catch (err) {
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
    recordLiveActivity(session, {
      agentName: 'coordinator',
      role: 'coordinator',
      model,
      kind: 'error',
      status: 'error',
      title: 'Research pipeline interrupted',
      detail: friendly,
    });
    setStage('error', friendly, true);
  } finally {
    if (deps.activeRunControllers.get(session.id) === controller) {
      deps.activeRunControllers.delete(session.id);
    }
  }
}
