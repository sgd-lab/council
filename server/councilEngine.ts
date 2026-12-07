import { AsyncLocalStorage } from 'node:async_hooks';
import type { Response } from 'express';
import { ThinkingLevel, Type, type Content } from '@google/genai';
import type {
  AgentActivityEvent,
  AgentTurnEntry,
  BoardMessage,
  ChatMessage,
  CitationCheck,
  CitationVerdict,
  CouncilMember,
  CouncilSession,
  CouncilSummary,
  EvidenceRecord,
  ManuscriptSection,
  MemberRole,
  ModelCatalogEntry,
  NarratorAttentionItem,
  NarratorThread,
  NarratorView,
  NarratorWorkstream,
  ProviderRoutingMode,
  ProviderRoutingPolicy,
  ResearchMode,
  ResearchProviderId,
  ResearchTopicBranch,
  SessionModelPolicy,
  SessionUsageSummary,
  ThinkingLevelOption,
} from '../src/council/types';
import {
  countMarkdownWords,
  deriveCleanTopicTitle,
  evaluateMonitorTick,
  extractMarkdownHeadings,
  isMonitorName,
  isNarratorName,
  isSystemObserver,
  memberSeesChannel,
  normalizeThinkingLevel,
  parseBoardAddressing,
  resolveWakeTargets,
  roleToChessPiece,
  validateNarratorView,
  validateSafeSlug,
} from '../src/council/protocol';
import {
  cancelPendingWorkspaceSave,
  deleteCouncilWorkspace,
  ensureSeedCouncil,
  listCouncilSummaries,
  loadCouncilSession,
  loadDefaultPrefs,
  saveCouncilSession,
  saveDefaultPrefs,
  scheduleCouncilSessionSave,
} from './workspaceStore';
import { retrieveVaultEvidenceForCouncil } from './ragVault';
import {
  batchFetchPagesViaTinyFetch,
  deepReadPageAndImages,
  executeParallelResearchBatch,
  executeResearchSearch,
  executeUrlExtract,
  getActiveParallelPool,
  getGeminiClient,
  isCoarenaConfigured,
  isDailyQuotaErrorMessage,
  isGeminiModelExhausted,
  isProviderConfigured,
  markGeminiModelExhausted,
  type ParallelBatchTask,
} from './researchMesh';
import {
  getProviderFromModelId,
  isNonGeminiModelId,
  isOpenAiCompatModelId,
} from '../src/council/modelCapabilities';
import {
  buildFallbackModelCandidates,
  classifyModelError,
  quarantineModel,
} from '../src/council/modelResilience';
import { allocateSubAgentModels, type SubAgentAllocationPlan } from '../src/council/subAgentAllocator';
import { stripModelDirectivesFromPrompt } from '../src/council/intentRouter';
import {
  calibrateThinkingForMode,
  getResearchModeProfile,
  normalizeResearchMode,
} from '../src/council/researchMode';
import {
  formatVisualBlueprintsForPrompt,
  recommendVisualBlueprints,
  sanitizeVisualBlocksInMarkdown,
} from '../src/council/visualIntelligence';
import { buildVisualPlannerPrompt } from '../src/features/visuals/plannerPrompt';
import {
  assembleMonographMarkdown,
  isAcademicProvider,
  selectAcademicEnginesForQuery,
  type DraftedChapterInput,
} from '../src/council/academicGraph';
import {
  expandAcademicCitationGraph,
  verifyEvidenceDoisViaCrossref,
} from './academicSearch';
import { buildAgentSystemPrompt, getToolsForRole } from './councilPrompts';
import { getCachedModelCatalog, refreshLiveModelCatalog } from './modelCatalog';
import {
  buildFallbackExtractionMatrix,
  exportEvidenceToBibTeX,
  exportExtractionMatrixToCsv,
  exportReportToLaTeX,
} from '../src/council/scholarlyExport';
import { formatStormCritiqueForSynthesis } from '../src/council/stormRoundtable';
import {
  addCustomColumnWithLLM,
  extractEvidenceMatrixWithLLM,
  runStormPeerReviewWithLLM,
  type StructuredModelCallParams,
  type StructuredModelCallResult,
} from './scholarlyPipeline';
import {
  classifyCitationStanceAcrossCorpus,
  filterEvidenceByEpistemicPolicy,
  runFullManuscriptClaimAudit,
  verifyRetractionsForEvidence,
} from './epistemicEngine';
import {
  deleteCouncilRevisions,
  saveReportRevisionSnapshot,
} from './revisionsDb';
import { getActiveModelPolicy, runWithModelPolicy } from './coarenaFetchInterceptor';
import {
  callOpenAiCompatCompletion,
  callUniversalNonGeminiCompletion,
  extractGeminiUsage,
  isLlmProviderConfigured,
  isTruncatedFinishReason,
  llmRateScheduler,
  type LlmTokenUsage,
} from './llmProviderClient';
import {
  BudgetExceededError,
  checkSessionBudgetOrThrow,
  clearSessionUsageCache,
  getSessionUsageSummary,
  recordSessionLlmUsage,
  setSessionBudgetCap,
} from './costLedger';

const DEFAULT_MODEL = 'gemini-4-hydrogen';
const FAST_MODEL = 'gemini-3.1-flash-lite';

function extractHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url.slice(0, 40) || 'source';
  }
}
const ALL_RESEARCH_PROVIDERS: ResearchProviderId[] = [
  'google_search',
  'context_dev',
  'tavily',
  'perplexity',
  'xai',
  'tinyfish',
  'brave',
  'exa',
  'firecrawl',
  'openalex',
  'arxiv',
  'pubmed',
  'crossref',
];

const sessions = new Map<string, CouncilSession>();
const sseClients = new Map<string, Set<Response>>();
const pendingBroadcastTimers = new Map<string, NodeJS.Timeout>();
const pendingBroadcastSessions = new Map<string, CouncilSession>();
const activeTurnLocks = new Set<string>();
const monitorTimers = new Map<string, NodeJS.Timeout>();
const pendingWakeQueues = new Map<string, Set<string>>();
const activeRunControllers = new Map<string, AbortController>();

interface ActiveTelemetryContext {
  session: CouncilSession;
  agentName?: string;
  stage?: string;
}

const activeTelemetryStorage = new AsyncLocalStorage<ActiveTelemetryContext>();

function runWithTelemetryContext<T>(
  ctx: ActiveTelemetryContext,
  fn: () => T,
): T {
  return activeTelemetryStorage.run(ctx, fn);
}

function hydrateSessionUsage(session: CouncilSession): CouncilSession {
  const summary = getSessionUsageSummary(session.id, session.budgetCapUsd);
  session.usageSummary = summary;
  session.budgetCapUsd = summary.budgetCapUsd;
  return session;
}

function checkActiveBudgetBeforeLlmCall(explicitSession?: CouncilSession): void {
  const session = explicitSession ?? activeTelemetryStorage.getStore()?.session;
  if (!session) return;
  checkSessionBudgetOrThrow(session.id, session.budgetCapUsd);
}

function recordActiveLlmTelemetry(params: {
  session?: CouncilSession;
  agentName?: string;
  stage?: string;
  model: string;
  usage?: LlmTokenUsage;
  promptChars?: number;
  completionChars?: number;
  truncated?: boolean;
}): void {
  const ctx = activeTelemetryStorage.getStore();
  const session = params.session ?? ctx?.session;
  if (!session) return;
  const provider = getProviderFromModelId(params.model);
  const { summary } = recordSessionLlmUsage({
    councilId: session.id,
    provider,
    model: params.model,
    agentName: params.agentName ?? ctx?.agentName ?? 'coordinator',
    stage: params.stage ?? ctx?.stage ?? session.orchestrationStage,
    usage: params.usage,
    promptChars: params.promptChars,
    completionChars: params.completionChars,
    truncated: params.truncated,
    budgetCapUsd: session.budgetCapUsd,
  });
  session.usageSummary = summary;
  session.budgetCapUsd = summary.budgetCapUsd;
  broadcastSession(session);
}

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function formatCurrentUtcDate(): string {
  const now = new Date();
  const human = now.toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return `${human} (${now.toISOString().slice(0, 10)} UTC)`;
}

function toSdkThinkingLevel(level: ThinkingLevelOption): ThinkingLevel | undefined {
  switch (String(level).toUpperCase()) {
    case 'MINIMAL':
    case 'ULTRA_FAST':
    case 'FAST':
      return ThinkingLevel.MINIMAL;
    case 'LOW':
      return ThinkingLevel.LOW;
    case 'MEDIUM':
      return ThinkingLevel.MEDIUM;
    case 'HIGH':
      return ThinkingLevel.HIGH;
    case 'XHIGH':
    case 'MAX':
      return ThinkingLevel.XHIGH;
    default:
      return undefined;
  }
}

export function getModelCatalog(): ModelCatalogEntry[] {
  return getCachedModelCatalog().models;
}

export function initCouncilEngine(): void {
  ensureSeedCouncil();
  for (const summary of listCouncilSummaries()) {
    const loaded = loadCouncilSession(summary.id);
    if (loaded) {

      let changed = false;
      for (const m of loaded.members) {
        if (m.state === 'working') {
          m.state = 'stopped';
          changed = true;
        }
      }
      if (changed) saveCouncilSession(loaded);
      hydrateSessionUsage(loaded);
      sessions.set(loaded.id, loaded);
      if (loaded.monitor.cronActive && !loaded.monitor.dormant) {
        ensureMonitorTimer(loaded.id);
      }
    }
  }
}

function flushSseBroadcast(session: CouncilSession): void {
  const clients = sseClients.get(session.id);
  if (!clients || clients.size === 0) return;
  const payload = `event: state\ndata: ${JSON.stringify(session)}\n\n`;
  for (const res of clients) {
    if (res.writableEnded || res.destroyed) {
      clients.delete(res);
      continue;
    }
    try {
      res.write(payload);
    } catch {
      clients.delete(res);
    }
  }
}

export function broadcastSession(
  session: CouncilSession,
  options?: { immediate?: boolean },
): void {
  if (!sessions.has(session.id)) {
    return;
  }
  const clients = sseClients.get(session.id);
  const hasClients = Boolean(clients && clients.size > 0);
  if (hasClients) {
    const existing = pendingBroadcastTimers.get(session.id);
    const isTerminal =
      options?.immediate ||
      session.orchestrationStage === 'done' ||
      session.orchestrationStage === 'stopped' ||
      session.orchestrationStage === 'error';
    if (isTerminal) {
      if (existing) {
        clearTimeout(existing);
        pendingBroadcastTimers.delete(session.id);
      }
      pendingBroadcastSessions.delete(session.id);
      flushSseBroadcast(session);
    } else {
      pendingBroadcastSessions.set(session.id, session);
      if (!existing) {
        const timer = setTimeout(() => {
          pendingBroadcastTimers.delete(session.id);
          const latest = pendingBroadcastSessions.get(session.id);
          pendingBroadcastSessions.delete(session.id);
          if (latest) flushSseBroadcast(latest);
        }, 120);
        pendingBroadcastTimers.set(session.id, timer);
      }
    }
  }
  scheduleCouncilSessionSave(session, options);
}

export function subscribeToCouncilStream(councilId: string, res: Response): () => void {
  let set = sseClients.get(councilId);
  if (!set) {
    set = new Set();
    sseClients.set(councilId, set);
  }
  set.add(res);
  return () => {
    set?.delete(res);
  };
}

export function getCouncilSession(councilId: string): CouncilSession | null {
  const cached = sessions.get(councilId);
  if (cached) {
    if (!cached.usageSummary) hydrateSessionUsage(cached);
    return cached;
  }
  const loaded = loadCouncilSession(councilId);
  if (loaded) {
    hydrateSessionUsage(loaded);
    sessions.set(councilId, loaded);
    return loaded;
  }
  return null;
}

export function getAllCouncilSummaries(): CouncilSummary[] {
  return listCouncilSummaries().map((s) => {
    const usage = getSessionUsageSummary(s.id);
    return {
      ...s,
      totalCostUsd: usage.totalCostUsd,
      totalTokens: usage.totalTokens,
      budgetCapUsd: usage.budgetCapUsd,
    };
  });
}

export function renameCouncilSession(
  councilId: string,
  rawTitle: string,
): { session: CouncilSession; summary: CouncilSummary } | null {
  const session = getCouncilSession(councilId);
  if (!session) return null;
  const cleaned = rawTitle.trim().replace(/\s+/g, ' ').slice(0, 160);
  if (!cleaned) {
    throw new Error('Title cannot be empty.');
  }
  const prevTitle = session.title;
  session.title = cleaned;
  if (session.report && (!session.report.title || session.report.title === prevTitle)) {
    session.report.title = cleaned;
  }
  if (session.view?.goal) {
    session.view.goal.title = cleaned;
  }
  session.updatedAt = nowIso();
  saveCouncilSession(session);
  broadcastSession(session, { immediate: true });

  const usage = getSessionUsageSummary(session.id, session.budgetCapUsd);
  const verifiedCitations = session.citations.filter((c) => c.verdict === 'verified').length;
  const summary: CouncilSummary = {
    id: session.id,
    title: session.title,
    status: session.status,
    orchestrationStage: session.orchestrationStage,
    updatedAt: session.updatedAt,
    memberCount: session.members.length,
    boardSeq: session.boardSeq,
    sectionCount: session.sections.length,
    wordCount: session.report?.wordCount ?? countMarkdownWords(session.report?.markdown ?? ''),
    verifiedCitations,
    totalCitations: session.citations.length,
    totalCostUsd: usage.totalCostUsd,
    totalTokens: usage.totalTokens,
    budgetCapUsd: usage.budgetCapUsd,
  };
  return { session, summary };
}

export function getCouncilUsage(councilId: string): SessionUsageSummary | null {
  const session = getCouncilSession(councilId);
  if (!session) return null;
  const summary = getSessionUsageSummary(session.id, session.budgetCapUsd);
  session.usageSummary = summary;
  session.budgetCapUsd = summary.budgetCapUsd;
  return summary;
}

export function updateCouncilBudgetCap(
  councilId: string,
  budgetCapUsd: number | null,
): SessionUsageSummary | null {
  const session = getCouncilSession(councilId);
  if (!session) return null;
  const summary = setSessionBudgetCap(session.id, budgetCapUsd);
  session.budgetCapUsd = summary.budgetCapUsd;
  session.usageSummary = summary;
  session.updatedAt = nowIso();
  broadcastSession(session, { immediate: true });
  return summary;
}

export function removeCouncilSession(councilId: string): boolean {
  abortActiveRun(councilId);
  stopMonitorTimer(councilId);

  const pendingTimer = pendingBroadcastTimers.get(councilId);
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingBroadcastTimers.delete(councilId);
  }
  pendingBroadcastSessions.delete(councilId);
  pendingWakeQueues.delete(councilId);

  sessions.delete(councilId);
  sessionScopedDocIdsMap.delete(councilId);
  try {
    deleteCouncilRevisions(councilId);
  } catch {
    // ignore revision DB cleanup errors
  }
  clearSessionUsageCache(councilId);
  const clients = sseClients.get(councilId);
  if (clients) {
    for (const res of clients) {
      try {
        res.end();
      } catch {

      }
    }
    sseClients.delete(councilId);
  }
  cancelPendingWorkspaceSave(councilId);
  return deleteCouncilWorkspace(councilId);
}

export function recordLiveActivity(
  session: CouncilSession,
  input: Omit<AgentActivityEvent, 'id' | 'timestamp'> & { id?: string; timestamp?: string },
): AgentActivityEvent {
  if (!Array.isArray(session.liveActivities)) {
    session.liveActivities = [];
  }
  const event: AgentActivityEvent = {
    id: input.id || uid('act'),
    timestamp: input.timestamp || nowIso(),
    agentName: input.agentName,
    role: input.role,
    model: input.model,
    kind: input.kind,
    status: input.status,
    title: input.title,
    ...(input.detail !== undefined ? { detail: input.detail } : {}),
    ...(input.thoughtText !== undefined ? { thoughtText: input.thoughtText } : {}),
    ...(input.searchQuery !== undefined ? { searchQuery: input.searchQuery } : {}),
    ...(input.provider !== undefined ? { provider: input.provider } : {}),
    ...(input.sources !== undefined ? { sources: input.sources } : {}),
    ...(input.targetAgent !== undefined ? { targetAgent: input.targetAgent } : {}),
    ...(input.sectionSlug !== undefined ? { sectionSlug: input.sectionSlug } : {}),
    ...(input.wordCount !== undefined ? { wordCount: input.wordCount } : {}),
    ...(input.citationCount !== undefined ? { citationCount: input.citationCount } : {}),
    ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
  };

  session.liveActivities.push(event);
  if (session.liveActivities.length > 80) {
    session.liveActivities = session.liveActivities.slice(-80);
  }

  const actor = session.members.find((m) => m.name === event.agentName);
  if (actor) {
    actor.currentAction = event.status === 'running' ? event.title : undefined;
    if (event.thoughtText) actor.lastThought = event.thoughtText.slice(0, 600);
    if (event.searchQuery) actor.lastSearchQuery = event.searchQuery.slice(0, 220);
    if (event.kind === 'handoff_report' && event.status === 'done') {
      actor.handoffStatus = 'submitted';
    } else if (event.status === 'running' && actor.role !== 'coordinator') {
      actor.handoffStatus = 'working';
    }
  }
  if (event.kind === 'delegation' && event.targetAgent) {
    const target = session.members.find((m) => m.name === event.targetAgent);
    if (target) {
      target.handoffStatus = 'assigned';
      target.currentAction = event.title;
    }
  }
  if (event.kind === 'synthesis' && event.status === 'done') {
    for (const m of session.members) {
      if (m.state !== 'killed' && m.role !== 'coordinator' && !isSystemObserver(m.name)) {
        m.handoffStatus = 'integrated';
        m.currentAction = undefined;
      }
    }
  }

  session.updatedAt = event.timestamp;
  broadcastSession(session, { immediate: true });
  return event;
}

export function updateLiveActivity(
  session: CouncilSession,
  activityId: string,
  patch: Partial<Omit<AgentActivityEvent, 'id'>>,
): AgentActivityEvent | null {
  const target = (session.liveActivities ?? []).find((a) => a.id === activityId);
  if (!target) return null;
  Object.assign(target, patch);

  const actor = session.members.find((m) => m.name === target.agentName);
  if (actor) {
    if (patch.status === 'done' || patch.status === 'error') {
      actor.currentAction = undefined;
    } else if (patch.title) {
      actor.currentAction = patch.title;
    }
    if (patch.thoughtText) actor.lastThought = patch.thoughtText.slice(0, 600);
    if (patch.searchQuery) actor.lastSearchQuery = patch.searchQuery.slice(0, 220);
    if (target.kind === 'handoff_report' && patch.status === 'done') {
      actor.handoffStatus = 'submitted';
    }
  }
  if (target.kind === 'synthesis' && patch.status === 'done') {
    for (const m of session.members) {
      if (m.state !== 'killed' && m.role !== 'coordinator' && !isSystemObserver(m.name)) {
        m.handoffStatus = 'integrated';
        m.currentAction = undefined;
      }
    }
  }

  session.updatedAt = nowIso();
  broadcastSession(session, { immediate: true });
  return target;
}

function appendConversation(member: CouncilMember, entry: Omit<AgentTurnEntry, 'id' | 'timestamp'>): void {
  member.conversation.push({
    id: uid('turn'),
    timestamp: nowIso(),
    ...entry,
  });
  if (member.conversation.length > 60) {
    member.conversation = member.conversation.slice(-60);
  }
}

function postBoardInternal(
  session: CouncilSession,
  author: string,
  text: string,
  channel?: string,
  options?: { skipWake?: boolean },
): BoardMessage {
  const member = session.members.find((m) => m.name === author);
  const targetChannel = channel || member?.channels[0] || 'main';
  const chObj = session.channels.find((c) => c.name === targetChannel);
  if (chObj?.archived) {
    throw new Error(`Channel #${targetChannel} is archived and cannot accept new posts.`);
  }
  if (!chObj && targetChannel !== 'main') {
    session.channels.push({
      name: targetChannel,
      topic: `Workstream channel #${targetChannel}`,
      createdBy: author,
      createdAt: nowIso(),
      archived: false,
    });
  }

  const parsed = parseBoardAddressing(text, author);
  session.boardSeq += 1;
  const msg: BoardMessage = {
    seq: session.boardSeq,
    channel: targetChannel,
    author,
    text: text.trim(),
    timestamp: nowIso(),
    ...parsed,
  };

  session.board.push(msg);
  session.updatedAt = msg.timestamp;
  session.monitor.quietTicks = 0;

  if (member) {
    member.lastPostSeq = msg.seq;
    member.lastPostTime = msg.timestamp;
    member.lastReadSeq = Math.max(member.lastReadSeq, msg.seq);

    if (member.state === 'stalled') {
      member.state = 'waiting';
    }
    session.monitor.repingedMembers = session.monitor.repingedMembers.filter((n) => n !== member.name);
  }

  if (author === 'coordinator' && msg.isDone && msg.mentions.length === 0 && !msg.isAll) {
    session.status = 'done';
    session.monitor.dormant = true;
    session.monitor.cronActive = false;
    stopMonitorTimer(session.id);
  } else if (session.status === 'stalled') {
    session.status = 'active';
  }

  if (msg.isFeedback && msg.feedbackBody) {
    const rule = msg.feedbackBody.replace(/\s+/g, ' ').trim();
    if (rule && !session.prefs.includes(rule)) {
      session.prefs.push(rule);
    }
    if (msg.isDefaultFeedback && rule) {
      const defaults = loadDefaultPrefs();
      if (!defaults.includes(rule)) {
        defaults.push(rule);
        saveDefaultPrefs(defaults);
      }
    }
    session.view.feedback_ack = {
      through_seq: msg.seq,
      text: msg.isDefaultFeedback
        ? `Applied "${rule.slice(0, 72)}" and saved to default preferences.`
        : `Applied "${rule.slice(0, 72)}" to Overview.`,
    };
  }

  if (msg.mentions.some((m) => isMonitorName(m)) && /\bresume\b/i.test(msg.text)) {
    session.monitor.dormant = false;
    session.monitor.cronActive = true;
    ensureMonitorTimer(session.id);
  }

  if (session.monitor.dormant && session.status !== 'done') {
    session.monitor.dormant = false;
    session.monitor.cronActive = true;
    ensureMonitorTimer(session.id);
  }

  rebuildNarratorView(session);
  broadcastSession(session);

  if (!options?.skipWake) {
    const targets = resolveWakeTargets(msg, session.members, session.channels);
    for (const targetName of targets) {
      if (isNarratorName(targetName) || isMonitorName(targetName)) {

        const observer = session.members.find((m) => m.name === targetName);
        if (observer) {
          observer.lastReadSeq = session.boardSeq;
          observer.waitSince = session.boardSeq;
        }
        continue;
      }
      scheduleMemberWake(session.id, targetName);
    }
  }

  return msg;
}

export function rebuildNarratorView(session: CouncilSession): void {
  const prevFeedbackAck = session.view?.feedback_ack;
  const latestSeq = session.boardSeq;
  const nonObservers = session.members.filter((m) => !isSystemObserver(m.name));
  const workers = nonObservers.filter((m) => m.name !== 'coordinator');

  const workstreams: NarratorWorkstream[] = [];
  const attention: NarratorAttentionItem[] = [];

  for (const w of workers) {
    const wsId = validateSafeSlug(`ws-${w.name}`) ?? `ws-worker`;
    const memberPosts = session.board.filter((b) => b.author === w.name);
    const lastPost = memberPosts[memberPosts.length - 1];
    const hasDone = memberPosts.some((b) => b.isDone);
    const ownedSecObjs = session.sections.filter((s) => s.owner === w.name);

    let wsState: NarratorWorkstream['state'] = 'queued';
    if (w.state === 'killed') wsState = hasDone ? 'done' : 'failed';
    else if (w.state === 'working') wsState = 'active';
    else if (w.state === 'stalled') wsState = 'blocked';
    else if (hasDone) {
      const hasPendingAudit = ownedSecObjs.some((s) => s.status === 'in_audit');
      wsState = hasPendingAudit ? 'review' : 'done';
    } else if (memberPosts.length > 0) {
      wsState = 'active';
    }

    const refs: Array<{ seq?: number; member?: string }> = [];
    if (lastPost) refs.push({ seq: lastPost.seq });
    refs.push({ member: w.name });

    const doneCount =
      w.role === 'scout' || w.role === 'extractor'
        ? session.evidence.filter((e) => e.retrievedBy === w.name).length
        : w.role === 'author'
          ? ownedSecObjs.filter((s) => s.status === 'verified' || s.status === 'in_audit').length
          : w.role === 'auditor'
            ? session.citations.filter((c) => c.verdict === 'verified').length
            : hasDone
              ? 1
              : 0;
    const totalCount =
      w.role === 'author'
        ? Math.max(w.ownedSections.length, ownedSecObjs.length, 1)
        : w.role === 'auditor'
          ? Math.max(session.citations.length, 1)
          : Math.max(doneCount, 1);

    const primaryChannel = w.channels[0] ?? 'main';
    const note = lastPost
      ? `#${primaryChannel}: ${lastPost.text.replace(/@[a-z0-9#-]+/gi, '').trim().slice(0, 90)}`
      : `#${primaryChannel}: ${w.brief.slice(0, 85)}`;

    workstreams.push({
      id: wsId,
      title: `${w.title} (${w.name})`,
      owners: [w.name],
      state: wsState,
      channel: primaryChannel,
      note,
      progress: { done: doneCount, total: totalCount },
      short: {
        title: w.title.slice(0, 34),
        line: (lastPost
          ? lastPost.text.replace(/@[a-z0-9#-]+/gi, '').replace(/\[done\]/gi, '').trim()
          : w.brief
        ).slice(0, 56),
      },
      refs,
    });
  }

  const flaggedCitations = session.citations.filter(
    (c) => c.verdict === 'unsupported' || c.verdict === 'contradicted',
  );
  for (const cit of flaggedCitations.slice(0, 4)) {
    const attId = validateSafeSlug(`att-${cit.id}`) ?? 'att-cit';
    attention.push({
      id: attId,
      kind: cit.verdict === 'contradicted' ? 'failure' : 'decision',
      severity: 'high',
      title: `Citation audit flagged on ${cit.sectionSlug}`,
      why: cit.auditorNote,
      short: {
        title: `Audit flag: ${cit.sectionSlug}`,
        line: cit.auditorNote.slice(0, 58),
      },
      refs: [
        ...(cit.boardSeq ? [{ seq: cit.boardSeq }] : []),
        { member: cit.auditor },
      ],
      actions: [
        ...(cit.boardSeq
          ? [{ type: 'board_post' as const, target: cit.boardSeq, label: `Jump to #${cit.boardSeq}` }]
          : []),
        { type: 'open_conv' as const, target: cit.auditor, label: `Open ${cit.auditor}` },
      ],
    });
  }

  for (const m of nonObservers) {
    if (m.state === 'stalled') {
      const attId = validateSafeSlug(`att-stall-${m.name}`) ?? 'att-stall';
      attention.push({
        id: attId,
        kind: 'stuck',
        severity: 'high',
        title: `${m.name} flagged stalled by monitor`,
        why: 'No reply after monitor check; inspect conversation or re-brief.',
        short: {
          title: `${m.name} stalled`,
          line: 'Monitor alerted on unanswered assignment',
        },
        refs: [{ seq: latestSeq || 1 }, { member: m.name }],
        actions: [
          { type: 'open_conv', target: m.name, label: `Open ${m.name}` },
          { type: 'board_post', target: latestSeq || 1, label: `Jump to #${latestSeq || 1}` },
        ],
      });
    } else if (m.quotaWarning) {
      const attId = validateSafeSlug(`att-quota-${m.name}`) ?? 'att-quota';
      attention.push({
        id: attId,
        kind: 'quota',
        severity: 'med',
        title: `${m.name} hit model quota limit`,
        why: m.quotaWarning,
        short: {
          title: `Switch model for ${m.name}`,
          line: 'Model quota exhausted; switch to Flash Lite',
        },
        refs: [{ seq: latestSeq || 1 }, { member: m.name }],
        actions: [{ type: 'open_conv', target: m.name, label: `Switch ${m.name}` }],
      });
    }
  }

  const channelGroups = new Map<string, NarratorWorkstream[]>();
  for (const ws of workstreams) {
    const key = ws.channel || 'main';
    const arr = channelGroups.get(key) ?? [];
    arr.push(ws);
    channelGroups.set(key, arr);
  }

  const threads: NarratorThread[] = [];
  const assignedAttention = new Set<string>();

  for (const [chName, wsList] of channelGroups.entries()) {
    const chObj = session.channels.find((c) => c.name === chName);
    const matchingAtt = attention
      .filter((a) => !assignedAttention.has(a.id))
      .filter((a) => {
        if (chName === 'verification' || chName === 'drafting') {
          return a.id.startsWith('att-cit');
        }
        return wsList.some((w) => a.refs.some((r) => r.member && w.owners.includes(r.member)));
      });
    for (const a of matchingAtt) assignedAttention.add(a.id);

    const anyBlocked = wsList.some((w) => w.state === 'blocked' || w.state === 'failed') || matchingAtt.length > 0;
    const anyActive = wsList.some((w) => w.state === 'active' || w.state === 'review');
    const allDone = wsList.length > 0 && wsList.every((w) => w.state === 'done');

    const titleMap: Record<string, string> = {
      sources: 'Source Discovery',
      drafting: 'Manuscript Drafting',
      verification: 'Citation Verification',
      main: 'Council Coordination',
    };

    threads.push({
      id: validateSafeSlug(`t-${chName}`) ?? 't-main',
      title: titleMap[chName] ?? `#${chName} Workstream`,
      goal: (chObj?.topic ?? `Complete #${chName} research deliverables`).slice(0, 62),
      now: anyBlocked
        ? 'Attention required before sign-off'
        : anyActive
          ? 'Pieces actively processing tasks'
          : allDone
            ? `Delivered ${wsList.length} completed workstream${wsList.length === 1 ? '' : 's'}`
            : 'Queued for coordinator brief',
      workstreams: wsList.map((w) => w.id),
      attention: matchingAtt.map((a) => a.id),
    });
  }

  const remainingAtt = attention.filter((a) => a.kind !== 'fyi' && !assignedAttention.has(a.id));
  if (remainingAtt.length > 0) {
    if (threads.length === 0) {
      threads.push({
        id: 't-coordination',
        title: 'Council Coordination',
        goal: 'Resolve open council flags and assign next pieces.',
        now: 'Awaiting coordinator action',
        workstreams: [],
        attention: remainingAtt.map((a) => a.id),
      });
    } else {
      threads[0].attention.push(...remainingAtt.map((a) => a.id));
    }
  }

  const threadRank = (th: NarratorThread): number => {
    if (th.attention.length > 0) return 0;
    const ws = workstreams.filter((w) => th.workstreams.includes(w.id));
    if (ws.some((w) => w.state === 'blocked' || w.state === 'failed')) return 0;
    if (ws.some((w) => w.state === 'active' || w.state === 'review')) return 1;
    if (ws.some((w) => w.state === 'queued')) return 2;
    return 3;
  };
  threads.sort((a, b) => threadRank(a) - threadRank(b));

  const milestones = session.board
    .filter((b) => b.isDone)
    .slice(-5)
    .map((b) => ({
      id: `m-${b.seq}`,
      text: `${b.author}: ${b.text.replace(/@[a-z0-9#-]+/gi, '').replace(/\[done\]/gi, '').trim().slice(0, 72)} (#${b.seq})`,
      refs: [{ seq: b.seq }],
    }));

  const risks = flaggedCitations.slice(0, 3).map((c) => ({
    id: validateSafeSlug(`r-${c.id}`) ?? 'r-cit',
    text: `${c.sectionSlug}: ${c.auditorNote.slice(0, 82)}`,
    refs: [...(c.boardSeq ? [{ seq: c.boardSeq }] : []), { member: c.auditor }],
  }));

  const nowMap: Record<string, string> = {};
  for (const m of session.members) {
    if (m.state === 'killed') {
      nowMap[m.name] = 'Retired';
    } else if (m.state === 'working') {
      nowMap[m.name] = 'Running active turn';
    } else if (m.state === 'stalled') {
      nowMap[m.name] = 'Stalled on board';
    } else if (isMonitorName(m.name)) {
      nowMap[m.name] = session.monitor.dormant ? 'Dormant until next post' : `Watching every ${session.monitor.intervalSeconds}s`;
    } else if (isNarratorName(m.name)) {
      nowMap[m.name] = `Overview synced at #${latestSeq}`;
    } else {
      nowMap[m.name] = m.lastPostSeq ? `Waiting after #${m.lastPostSeq}` : 'Waiting for assignment';
    }
  }

  const verifiedCount = session.citations.filter((c) => c.verdict === 'verified').length;
  const phaseIndex =
    session.status === 'done'
      ? 4
      : session.citations.length > 0
        ? 3
        : session.sections.length > 0
          ? 2
          : 1;
  const phaseLabels = ['Source Discovery', 'Section Drafting', 'Citation Audit', 'Publication Ready'];

  const safeGoalTitle =
    session.title.length <= 76
      ? session.title
      : `${session.title.slice(0, 75).replace(/\s+\S*$/, '')}…`;

  const candidateView: NarratorView = {
    version: 1,
    as_of_seq: latestSeq,
    updated_at: nowIso(),
    goal: {
      title: safeGoalTitle,
      line:
        session.status === 'done'
          ? `Completed ${session.sections.length} sections with ${verifiedCount} verified citations.`
          : `${session.evidence.length} sources indexed; ${session.sections.length} drafts; ${verifiedCount}/${session.citations.length} citations verified.`,
    },
    headline:
      session.status === 'done'
        ? `Council completed "${session.title}" across ${session.sections.length} verified manuscript sections.`
        : `Orchestrating "${session.title}" — ${phaseLabels[phaseIndex - 1]} in progress with ${workers.filter((w) => w.state !== 'killed').length} active pieces.`,
    running_summary:
      nonObservers.some((m) => m.state === 'working')
        ? `Active pieces running: ${nonObservers.filter((m) => m.state === 'working').map((m) => m.name).join(', ')}.`
        : `${session.sections.length} manuscript sections and ${session.evidence.length} grounded sources persisted at #${latestSeq}.`,
    phase: {
      label: phaseLabels[phaseIndex - 1],
      index: phaseIndex,
      total: 4,
    },
    threads: threads.slice(0, 6),
    workstreams,
    attention,
    milestones,
    risks,
    now: nowMap,
    ...(prevFeedbackAck ? { feedback_ack: prevFeedbackAck } : {}),
  };

  const validation = validateNarratorView(candidateView);
  if (validation.valid) {
    session.view = candidateView;
  } else {

    if (prevFeedbackAck && session.view) {
      session.view.feedback_ack = prevFeedbackAck;
    }
  }
}

export function createCouncilSession(params: {
  title: string;
  researchBrief: string;
  preset?: 'balanced' | 'deep_investigation' | 'rapid_brief';
  providerPolicy?: ProviderRoutingPolicy;
  autoRun?: boolean;
  model?: string;
  thinkingLevel?: ThinkingLevelOption;
  skipPresetWorkers?: boolean;
}): CouncilSession {
  const title = params.title.trim();
  const researchBrief = params.researchBrief.trim();
  if (!title || !researchBrief) {
    throw new Error('Title and research brief are required.');
  }

  const slugBase = validateSafeSlug(title.slice(0, 28)) ?? 'council';
  const id = `${slugBase}-${Date.now().toString(36).slice(-4)}`;
  const ts = nowIso();
  const catalogIds = new Set(getModelCatalog().map((m) => m.id));
  const selectedModel = params.model && catalogIds.has(params.model) ? params.model : DEFAULT_MODEL;
  const selectedThinking = normalizeThinkingLevel(selectedModel, params.thinkingLevel);

  const policy: ProviderRoutingPolicy = params.providerPolicy ?? {
    mode: 'auto',
    enabledProviders: [...ALL_RESEARCH_PROVIDERS],
    fallbackToGoogleSearch: true,
  };

  const session: CouncilSession = {
    id,
    title,
    researchBrief,
    status: 'active',
    orchestrationStage: 'idle',
    createdAt: ts,
    updatedAt: ts,
    defaultModel: selectedModel,
    defaultThinkingLevel: selectedThinking,
    boardSeq: 0,
    channels: [
      { name: 'main', topic: 'Council decisions, cross-area asks, and final publication sign-off', createdBy: 'coordinator', createdAt: ts, archived: false },
      { name: 'sources', topic: 'Primary web search and evidence extraction', createdBy: 'coordinator', createdAt: ts, archived: false },
      { name: 'drafting', topic: 'Isolated section authoring', createdBy: 'coordinator', createdAt: ts, archived: false },
      { name: 'verification', topic: 'Citation verification and defect reports', createdBy: 'coordinator', createdAt: ts, archived: false },
    ],
    members: [
      {
        name: 'coordinator',
        chessPiece: 'king',
        role: 'coordinator',
        title: 'Council Chair',
        brief: 'Decompose the research brief into isolated workstreams and oversee completion.',
        state: 'waiting',
        model: selectedModel,
        channels: ['main', 'sources', 'drafting', 'verification'],
        ownedSections: [],
        workspace: 'inherit',
        wakeMode: 'mentions',
        waitSince: 0,
        lastReadSeq: 0,
        lastPostSeq: null,
        lastPostTime: null,
        addedBy: 'user',
        addedAt: ts,
        turnCount: 0,
        conversation: [
          {
            id: uid('turn'),
            timestamp: ts,
            role: 'user',
            text: `New Council Brief: ${researchBrief}`,
          },
        ],
      },
      {
        name: 'narrator',
        chessPiece: 'scribe',
        role: 'narrator',
        title: 'Overview Narrator',
        brief: 'Maintain atomic view.json and prefs.md from the shared board. Never call post_message.',
        state: 'waiting',
        model: FAST_MODEL,
        channels: ['main', 'sources', 'drafting', 'verification'],
        ownedSections: [],
        workspace: 'inherit',
        wakeMode: 'any',
        waitSince: 0,
        lastReadSeq: 0,
        lastPostSeq: null,
        lastPostTime: null,
        addedBy: 'coordinator',
        addedAt: ts,
        turnCount: 0,
        conversation: [],
      },
      {
        name: 'monitor',
        chessPiece: 'sentinel',
        role: 'monitor',
        title: 'Stall Monitor',
        brief: 'Watch the council on a daemon timer and post only to break a stall.',
        state: 'waiting',
        model: FAST_MODEL,
        channels: ['main', 'sources', 'drafting', 'verification'],
        ownedSections: [],
        workspace: 'inherit',
        wakeMode: 'mentions',
        waitSince: 0,
        lastReadSeq: 0,
        lastPostSeq: null,
        lastPostTime: null,
        addedBy: 'coordinator',
        addedAt: ts,
        turnCount: 0,
        conversation: [
          {
            id: uid('turn'),
            timestamp: ts,
            role: 'system',
            text: 'Daemon timer armed (*/3 * * * *). Monitoring board health.',
          },
        ],
      },
    ],
    board: [],
    sections: [],
    evidence: [],
    citations: [],
    chat: [],
    report: {
      title,
      markdown: '',
      updatedAt: ts,
      revision: 0,
      wordCount: 0,
      editedByUser: false,
    },
    view: {
      version: 1,
      as_of_seq: 0,
      updated_at: ts,
      goal: { title: title.slice(0, 52), line: 'Initializing council roster and research plan.' },
      headline: `Starting council "${title}".`,
      running_summary: 'Coordinator is decomposing the research brief.',
      phase: { label: 'Source Discovery', index: 1, total: 4 },
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      now: {
        coordinator: 'Decomposing research brief',
        monitor: 'Timer armed (180s)',
        narrator: 'Standing by at #0',
      },
    },
    prefs: loadDefaultPrefs(),
    monitor: {
      cronActive: true,
      dormant: false,
      intervalSeconds: 180,
      tickCount: 0,
      quietTicks: 0,
      lastTickAt: null,
      lastStallSignature: null,
      alertsForCurrentStall: 0,
      ticksSinceLastAlert: 0,
      repingedMembers: [],
    },
    providerPolicy: policy,
  };

  sessions.set(session.id, session);
  ensureMonitorTimer(session.id);

  postBoardInternal(
    session,
    'coordinator',
    '@narrator You are this council narrator. Never call post_message. Maintain view.json and prefs.md.',
    'main',
    { skipWake: true },
  );
  postBoardInternal(
    session,
    'coordinator',
    '@monitor You are this council stall monitor. Run on a daemon timer and post only to break a stall.',
    'main',
    { skipWake: true },
  );

  if (!params.skipPresetWorkers) {

    const preset = params.preset ?? 'balanced';
    addPieceToCouncil(session, {
      name: 'scout-primary',
      role: 'scout',
      title: 'Primary Source Scout',
      brief: `Investigate primary evidence for "${title}" using research_search. Focus on verifiable 2025–2026 data, official reports, and metrics. Post [done] with Evidence IDs to @coordinator.`,
      channels: ['sources'],
      addedBy: 'coordinator',
      skipWake: !params.autoRun,
    });

    if (preset === 'deep_investigation') {
      addPieceToCouncil(session, {
        name: 'scout-counter',
        role: 'scout',
        title: 'Counter-Evidence Scout',
        brief: `Search for counter-arguments, risks, and edge-case studies related to "${title}" via research_search. Post [done] with Evidence IDs to @coordinator.`,
        channels: ['sources'],
        addedBy: 'coordinator',
        skipWake: !params.autoRun,
      });
    }

    addPieceToCouncil(session, {
      name: 'author-lead',
      role: 'author',
      title: 'Lead Manuscript Author',
      brief: `Once scouts post [done] in #sources, draft isolated section "synthesis-brief" via write_section with inline [ev-*] citations, then tag @auditor with [done].`,
      channels: ['drafting'],
      ownedSections: ['synthesis-brief'],
      addedBy: 'coordinator',
      skipWake: true,
    });

    addPieceToCouncil(session, {
      name: 'auditor',
      role: 'auditor',
      title: 'Citation Auditor',
      brief: `Wait for @author-lead to complete drafting, then audit every inline [ev-*] claim via audit_citation. Report defects to @author-lead or post [done] to @coordinator.`,
      channels: ['verification', 'drafting'],
      addedBy: 'coordinator',
      skipWake: true,
    });
  }

  rebuildNarratorView(session);
  broadcastSession(session);

  if (!params.skipPresetWorkers && params.autoRun && isProviderConfigured('google_search')) {
    const preset = params.preset ?? 'balanced';
    scheduleMemberWake(session.id, 'scout-primary');
    if (preset === 'deep_investigation') {
      scheduleMemberWake(session.id, 'scout-counter');
    }
  }

  return session;
}

export function addPieceToCouncil(
  session: CouncilSession,
  params: {
    name: string;
    role: MemberRole;
    title?: string;
    brief: string;
    model?: string;
    modelRationale?: string;
    parentAgent?: string;
    channels?: string[];
    ownedSections?: string[];
    fork?: string;
    n?: number;
    tasks?: string[];
    addedBy?: string;
    skipWake?: boolean;
  },
): CouncilMember[] {
  const baseName = validateSafeSlug(params.name);
  if (!baseName || baseName === 'all' || baseName === 'coordinator') {
    throw new Error(`Invalid or reserved piece name: "${params.name}"`);
  }

  const adder = params.addedBy || 'coordinator';
  const adderMember = session.members.find((m) => m.name === adder);
  const channels =
    params.channels && params.channels.length > 0
      ? params.channels.map((c) => validateSafeSlug(c) ?? 'main')
      : adderMember && adder !== 'coordinator'
        ? [...adderMember.channels]
        : ['main'];

  const normalizedOwned = (params.ownedSections ?? [])
    .map((s) => validateSafeSlug(s))
    .filter((s): s is string => Boolean(s));

  for (const slug of normalizedOwned) {
    const existingOwner = session.members.find(
      (m) => m.state !== 'killed' && m.ownedSections.includes(slug),
    );
    if (existingOwner) {
      throw new Error(`Section "${slug}" is already owned by "${existingOwner.name}". Keep section ownership disjoint.`);
    }
  }

  let forkedHistory: AgentTurnEntry[] = [];
  if (params.fork) {
    const source = session.members.find((m) => m.name === params.fork);
    if (source) {
      forkedHistory = source.conversation.slice(-12).map((e) => ({ ...e, id: uid('fork') }));
    }
  }

  const spawnSpecs: Array<{ name: string; groupPrefix?: string; brief: string }> = [];
  if (params.tasks && params.tasks.length > 0) {
    params.tasks.forEach((taskSlice, idx) => {
      spawnSpecs.push({
        name: `${baseName}-${idx + 1}`,
        groupPrefix: baseName,
        brief: `${params.brief}\nAssigned slice: ${taskSlice}`,
      });
    });
  } else if (params.n && params.n > 1) {
    const count = Math.min(params.n, 6);
    for (let i = 1; i <= count; i++) {
      spawnSpecs.push({
        name: `${baseName}-${i}`,
        groupPrefix: baseName,
        brief: `${params.brief} (Shard ${i} of ${count})`,
      });
    }
  } else {
    spawnSpecs.push({ name: baseName, brief: params.brief });
  }

  const created: CouncilMember[] = [];
  for (const spec of spawnSpecs) {
    const exists = session.members.find((m) => m.name === spec.name);
    if (exists) {
      throw new Error(
        exists.state === 'killed'
          ? `Name "${spec.name}" was previously killed and cannot be reused. Use "${spec.name}-2".`
          : `Piece "${spec.name}" already exists.`,
      );
    }

    const parentAgent = params.parentAgent || adder;
    const assignedModel = params.model || session.defaultModel;
    const member: CouncilMember = {
      name: spec.name,
      groupPrefix: spec.groupPrefix,
      parentAgent,
      modelRationale: params.modelRationale,
      chessPiece: roleToChessPiece(params.role),
      role: params.role,
      title: params.title || `${params.role.charAt(0).toUpperCase() + params.role.slice(1)} (${spec.name})`,
      brief: spec.brief,
      state: 'waiting',
      model: assignedModel,
      channels,
      ownedSections: normalizedOwned,
      workspace: params.role === 'author' ? 'section_lock' : 'inherit',
      wakeMode: params.role === 'narrator' ? 'any' : 'mentions',
      waitSince: session.boardSeq,
      lastReadSeq: session.boardSeq,
      lastPostSeq: null,
      lastPostTime: null,
      addedBy: adder,
      addedAt: nowIso(),
      forkedFrom: params.fork,
      turnCount: 0,
      conversation: [
        ...forkedHistory,
        {
          id: uid('brief'),
          timestamp: nowIso(),
          role: 'user',
          kind: 'dispatch',
          title: `Assignment from ${parentAgent}`,
          parentAgent,
          model: assignedModel,
          text: spec.brief,
        },
      ],
    };

    session.members.push(member);
    created.push(member);

    postBoardInternal(session, adder, `@${member.name} ${spec.brief}`, channels[0], {
      skipWake: params.skipWake,
    });
    member.waitSince = session.boardSeq;
    member.lastReadSeq = session.boardSeq;
  }

  return created;
}

export function killPiece(session: CouncilSession, targetName: string): CouncilMember[] {
  const matched = session.members.filter(
    (m) => m.state !== 'killed' && (m.name === targetName || m.groupPrefix === targetName),
  );
  if (matched.length === 0) {
    throw new Error(`No live piece named "${targetName}".`);
  }
  for (const m of matched) {
    if (m.name === 'coordinator') {
      throw new Error('Cannot kill the Council Chair (coordinator).');
    }
    m.state = 'killed';
    appendConversation(m, {
      role: 'system',
      text: 'Piece permanently retired via council{action:"kill"}.',
    });
  }
  rebuildNarratorView(session);
  broadcastSession(session);
  return matched;
}

export function switchPieceModel(
  session: CouncilSession,
  targetName: string,
  newModel: string,
): CouncilMember {
  const member = session.members.find((m) => m.name === targetName);
  if (!member || member.state === 'killed') {
    throw new Error(`Piece "${targetName}" not found or already killed.`);
  }
  if (member.state === 'working') {
    throw new Error(`Wait for "${targetName}" to finish its current turn before switching model.`);
  }
  const catalog = getModelCatalog();
  const valid = catalog.find((c) => c.id === newModel);
  if (!valid) {
    throw new Error(`Unsupported model "${newModel}".`);
  }
  member.model = valid.id;
  member.quotaWarning = undefined;
  member.lastError = undefined;
  appendConversation(member, {
    role: 'system',
    text: `Model switched to ${valid.id}. Conversation history preserved.`,
  });
  rebuildNarratorView(session);
  broadcastSession(session);
  return member;
}

export function manageCouncilChannel(
  session: CouncilSession,
  params: {
    op: 'create' | 'list' | 'subscribe' | 'unsubscribe' | 'archive';
    channel?: string;
    topic?: string;
    name?: string;
    actor?: string;
  },
) {
  if (params.op === 'list') {
    return session.channels.map((c) => ({
      ...c,
      subscribers: session.members.filter((m) => m.state !== 'killed' && m.channels.includes(c.name)).length,
    }));
  }
  const chName = validateSafeSlug(params.channel ?? '');
  if (!chName) throw new Error('Valid channel name required.');

  if (params.op === 'create') {
    if (session.channels.some((c) => c.name === chName)) {
      throw new Error(`Channel #${chName} already exists.`);
    }
    const ch = {
      name: chName,
      topic: params.topic?.trim() || `Work area #${chName}`,
      createdBy: params.actor || 'coordinator',
      createdAt: nowIso(),
      archived: false,
    };
    session.channels.push(ch);
    broadcastSession(session);
    return ch;
  }

  const existing = session.channels.find((c) => c.name === chName);
  if (!existing) throw new Error(`Channel #${chName} not found.`);

  if (params.op === 'archive') {
    if (chName === 'main') throw new Error('Cannot archive #main.');
    existing.archived = true;
    broadcastSession(session);
    return existing;
  }

  const member = session.members.find((m) => m.name === params.name);
  if (!member) throw new Error(`Piece "${params.name}" not found.`);

  if (params.op === 'subscribe') {
    if (!member.channels.includes(chName)) member.channels.push(chName);
    broadcastSession(session);
    return { subscribed: member.name, channel: chName };
  }
  if (params.op === 'unsubscribe') {
    member.channels = member.channels.filter((c) => c !== chName);
    broadcastSession(session);
    return { unsubscribed: member.name, channel: chName };
  }
}

export function postUserBoardMessage(
  session: CouncilSession,
  params: { text: string; channel?: string; asAuthor?: string },
): BoardMessage {
  const text = params.text.trim();
  if (!text) throw new Error('Message cannot be empty.');
  const author = params.asAuthor || 'coordinator';
  return postBoardInternal(session, author, text, params.channel);
}

export function relayOverviewFeedback(
  session: CouncilSession,
  feedback: string,
  isDefault: boolean,
): BoardMessage {
  const cleaned = feedback.trim().replace(/@([a-z0-9-]+)/gi, '$1');
  if (!cleaned) throw new Error('Feedback text is required.');
  const prefix = isDefault ? '@narrator user feedback (default):' : '@narrator user feedback:';
  return postBoardInternal(session, 'coordinator', `${prefix} ${cleaned}`, 'main', {
    skipWake: true,
  });
}

export function updateCouncilProviderPolicy(
  session: CouncilSession,
  policy: ProviderRoutingPolicy,
): CouncilSession {
  session.providerPolicy = policy;
  session.updatedAt = nowIso();
  broadcastSession(session);
  return session;
}

export function runMonitorTickNow(session: CouncilSession): {
  decision: ReturnType<typeof evaluateMonitorTick>;
  alertPost?: BoardMessage;
} {
  session.monitor.tickCount += 1;
  session.monitor.lastTickAt = nowIso();
  session.monitor.ticksSinceLastAlert += 1;

  const lastSeqAtTick = session.boardSeq;
  const decision = evaluateMonitorTick(session, session.monitor.lastTickAt);

  const monitorMember = session.members.find((m) => isMonitorName(m.name));
  if (monitorMember) {
    monitorMember.lastReadSeq = session.boardSeq;
    monitorMember.waitSince = session.boardSeq;
    monitorMember.turnCount += 1;
  }

  let alertPost: BoardMessage | undefined;

  if (decision.action === 'go_dormant') {
    session.monitor.dormant = true;
    session.monitor.cronActive = false;
    stopMonitorTimer(session.id);
    if (monitorMember) {
      appendConversation(monitorMember, {
        role: 'assistant',
        text: `Going dormant: ${decision.reason}`,
      });
    }
  } else if (decision.action === 'post_alert' && decision.message && decision.target) {
    const sameSig = session.monitor.lastStallSignature === decision.stallSignature;
    session.monitor.lastStallSignature = decision.stallSignature ?? null;
    session.monitor.alertsForCurrentStall = sameSig
      ? session.monitor.alertsForCurrentStall + 1
      : 1;
    session.monitor.ticksSinceLastAlert = 0;

    if (decision.repingedMember && !session.monitor.repingedMembers.includes(decision.repingedMember)) {
      session.monitor.repingedMembers.push(decision.repingedMember);
    }

    const targetMember = session.members.find((m) => m.name === decision.target);
    if (targetMember && targetMember.name !== 'coordinator') {
      targetMember.state = 'stalled';
    }
    session.status = 'stalled';

    if (monitorMember) {
      appendConversation(monitorMember, {
        role: 'assistant',
        text: `Alert posted to ${decision.target}: ${decision.message}`,
      });
    }

    alertPost = postBoardInternal(session, monitorMember?.name || 'monitor', decision.message, 'main', {
      skipWake: !isProviderConfigured('google_search'),
    });
  } else {
    if (session.boardSeq === lastSeqAtTick) {
      session.monitor.quietTicks += 1;
    }
    if (monitorMember) {
      appendConversation(monitorMember, {
        role: 'system',
        text: `Tick #${session.monitor.tickCount}: ${decision.reason}`,
      });
    }
  }

  rebuildNarratorView(session);
  broadcastSession(session);
  return { decision, alertPost };
}

function ensureMonitorTimer(councilId: string): void {
  if (monitorTimers.has(councilId)) return;
  const timer = setInterval(() => {
    const session = sessions.get(councilId);
    if (!session || !session.monitor.cronActive || session.monitor.dormant) {
      stopMonitorTimer(councilId);
      return;
    }
    runMonitorTickNow(session);
  }, 180_000);
  timer.unref?.();
  monitorTimers.set(councilId, timer);
}

function stopMonitorTimer(councilId: string): void {
  const timer = monitorTimers.get(councilId);
  if (timer) {
    clearInterval(timer);
    monitorTimers.delete(councilId);
  }
}

function scheduleMemberWake(councilId: string, memberName: string): void {
  if (
    !isLlmProviderConfigured('gemini') &&
    !isLlmProviderConfigured('subq') &&
    !isLlmProviderConfigured('coarena') &&
    !isLlmProviderConfigured('crowllm')
  ) {
    return;
  }
  const lockKey = `${councilId}:${memberName}`;
  if (activeTurnLocks.has(lockKey)) {
    let q = pendingWakeQueues.get(councilId);
    if (!q) {
      q = new Set();
      pendingWakeQueues.set(councilId, q);
    }
    q.add(memberName);
    return;
  }

  setTimeout(() => {
    runMemberTurn(councilId, memberName).catch((err) => {
      console.error(`Agent turn error [${councilId}/${memberName}]:`, err);
    });
  }, 120);
}

async function executeMemberTool(
  session: CouncilSession,
  member: CouncilMember,
  toolName: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  switch (toolName) {
    case 'read_board': {
      const since = Number(args.since ?? 0);
      const limit = Math.min(Number(args.limit ?? 40), 100);
      const chFilter = args.channel ? String(args.channel) : undefined;
      const messages = session.board
        .filter((m) => {
          if (m.seq <= since) return false;
          if (chFilter === '*') return true;
          if (chFilter) return m.channel === chFilter;
          return memberSeesChannel(member, m.channel);
        })
        .slice(0, limit);

      if (messages.length > 0) {
        member.lastReadSeq = Math.max(member.lastReadSeq, messages[messages.length - 1].seq);
      }

      const result: Record<string, unknown> = {
        boardSeq: session.boardSeq,
        messages: messages.map((m) => ({
          seq: m.seq,
          channel: m.channel,
          author: m.author,
          text: m.text,
          timestamp: m.timestamp,
        })),
      };

      if (args.status) {
        result.members = session.members.map((m) => ({
          name: m.name,
          role: m.role,
          state: m.state,
          model: m.model,
          channels: m.channels,
          ownedSections: m.ownedSections,
          wake_mode: m.wakeMode,
          wait_since: m.waitSince,
          last_read_seq: m.lastReadSeq,
          last_post_seq: m.lastPostSeq,
        }));
      }
      return result;
    }

    case 'post_message': {
      if (isNarratorName(member.name)) {
        return { error: 'Narrator is prohibited from calling post_message.' };
      }
      const text = String(args.text ?? '').trim();
      const channel = args.channel ? String(args.channel) : undefined;
      const posted = postBoardInternal(session, member.name, text, channel);
      return { ok: true, seq: posted.seq, channel: posted.channel };
    }

    case 'council_wait': {
      const since = Number(args.since ?? session.boardSeq);
      member.waitSince = since;
      member.wakeMode = args.mentions_only === false ? 'any' : 'mentions';
      return { ok: true, parked_at: since, wake_mode: member.wakeMode };
    }

    case 'council': {
      const action = String(args.action ?? '');
      if (action === 'status') {
        return {
          councilId: session.id,
          title: session.title,
          boardSeq: session.boardSeq,
          members: session.members.map((m) => ({
            name: m.name,
            chessPiece: m.chessPiece,
            role: m.role,
            state: m.state,
            model: m.model,
            channels: m.channels,
            ownedSections: m.ownedSections,
          })),
        };
      }
      if (action === 'models') {
        return { models: getModelCatalog() };
      }
      if (action === 'title') {
        if (member.name !== 'coordinator') return { error: 'Only coordinator can rename the council.' };
        session.title = String(args.title ?? session.title).trim();
        rebuildNarratorView(session);
        broadcastSession(session);
        return { ok: true, title: session.title };
      }
      if (action === 'add') {
        const added = addPieceToCouncil(session, {
          name: String(args.name ?? ''),
          role: (String(args.role ?? 'scout') as MemberRole),
          brief: String(args.brief ?? ''),
          model: args.model ? String(args.model) : undefined,
          channels: Array.isArray(args.channels) ? args.channels.map(String) : undefined,
          ownedSections: Array.isArray(args.ownedSections) ? args.ownedSections.map(String) : undefined,
          fork: args.fork ? String(args.fork) : undefined,
          n: args.n ? Number(args.n) : undefined,
          tasks: Array.isArray(args.tasks) ? args.tasks.map(String) : undefined,
          addedBy: member.name,
        });
        return { ok: true, added: added.map((a) => a.name) };
      }
      if (action === 'kill') {
        const target = String(args.name ?? '');
        const killed = killPiece(session, target);
        return { ok: true, killed: killed.map((k) => k.name) };
      }
      if (action === 'model') {
        const target = String(args.name ?? member.name);
        const model = String(args.model ?? session.defaultModel);
        const updated = switchPieceModel(session, target, model);
        return { ok: true, name: updated.name, model: updated.model };
      }
      if (action === 'channel') {
        const res = manageCouncilChannel(session, {
          op: String(args.op ?? 'list') as 'create' | 'list' | 'subscribe' | 'unsubscribe' | 'archive',
          channel: args.channel ? String(args.channel) : undefined,
          topic: args.topic ? String(args.topic) : undefined,
          name: args.name ? String(args.name) : undefined,
          actor: member.name,
        });
        return { ok: true, result: res };
      }
      return { error: `Unknown council action: ${action}` };
    }

    case 'research_search': {
      const query = String(args.query ?? '');
      const provider = (args.provider ? String(args.provider) : session.providerPolicy.mode) as ProviderRoutingMode;
      const maxResults = args.maxResults ? Number(args.maxResults) : 3;
      const searchRes = await executeResearchSearch({
        query,
        provider,
        policy: session.providerPolicy,
        maxResults,
      });

      const createdIds: string[] = [];
      for (const item of searchRes.results) {
        const evId = `ev-${session.evidence.length + 1}`;
        const rec: EvidenceRecord = {
          id: evId,
          provider: searchRes.usedProvider,
          requestedProvider: searchRes.requestedProvider,
          fallbackUsed: searchRes.fallbackUsed,
          query,
          url: item.url,
          title: item.title,
          rawSnippet: item.snippet,
          extractedFacts: item.facts,
          retrievedBy: member.name,
          retrievedAt: nowIso(),
          publishedDate: item.publishedDate,
        };
        session.evidence.push(rec);
        createdIds.push(evId);
      }

      broadcastSession(session);
      return {
        usedProvider: searchRes.usedProvider,
        fallbackUsed: searchRes.fallbackUsed,
        fallbackReason: searchRes.fallbackReason,
        evidenceIds: createdIds,
        results: searchRes.results.map((r, i) => ({
          evidenceId: createdIds[i],
          title: r.title,
          url: r.url,
          snippet: r.snippet,
        })),
      };
    }

    case 'research_extract': {
      const url = String(args.url ?? '');
      const provider = args.provider ? (String(args.provider) as 'tinyfish' | 'firecrawl' | 'google_search') : undefined;
      const extracted = await executeUrlExtract({ url, provider });
      const evId = `ev-${session.evidence.length + 1}`;
      session.evidence.push({
        id: evId,
        provider: extracted.usedProvider,
        query: `extract:${url}`,
        url,
        title: extracted.title,
        rawSnippet: extracted.markdown.slice(0, 600),
        extractedFacts: extracted.markdown.split('\n').filter((l) => l.trim().length > 18).slice(0, 4),
        retrievedBy: member.name,
        retrievedAt: nowIso(),
      });
      broadcastSession(session);
      return { evidenceId: evId, usedProvider: extracted.usedProvider, markdown: extracted.markdown.slice(0, 1800) };
    }

    case 'write_section': {
      const slug = validateSafeSlug(String(args.slug ?? ''));
      if (!slug) return { error: 'Invalid section slug.' };
      const otherOwner = session.members.find(
        (m) => m.name !== member.name && m.state !== 'killed' && m.ownedSections.includes(slug),
      );
      if (otherOwner) {
        return { error: `Section "${slug}" is exclusively owned by ${otherOwner.name}. Do not edit.` };
      }
      if (!member.ownedSections.includes(slug)) {
        member.ownedSections.push(slug);
      }

      const content = String(args.content ?? '').trim();
      const title = String(args.title ?? slug).trim();
      const words = content.split(/\s+/).filter(Boolean).length;
      const inlineRefs = Array.from(new Set((content.match(/\[(ev-\d+)\]/g) ?? []).map((m) => m.slice(1, -1))));
      const explicitIds = Array.isArray(args.evidenceIds) ? args.evidenceIds.map(String) : [];
      const evidenceIds = Array.from(new Set([...inlineRefs, ...explicitIds]));

      const existing = session.sections.find((s) => s.slug === slug);
      if (existing) {
        existing.title = title;
        existing.content = content;
        existing.wordCount = words;
        existing.evidenceIds = evidenceIds;
        existing.status = 'in_audit';
        existing.updatedAt = nowIso();
        existing.revision += 1;
      } else {
        const sec: ManuscriptSection = {
          slug,
          title,
          owner: member.name,
          order: Number(args.order ?? session.sections.length + 1),
          status: 'in_audit',
          content,
          wordCount: words,
          evidenceIds,
          updatedAt: nowIso(),
          revision: 1,
        };
        session.sections.push(sec);
      }

      rebuildNarratorView(session);
      broadcastSession(session);
      return { ok: true, slug, wordCount: words, evidenceIds };
    }

    case 'read_section': {
      const slug = String(args.slug ?? '*');
      if (slug === '*') {
        return {
          sections: session.sections.map((s) => ({
            slug: s.slug,
            title: s.title,
            owner: s.owner,
            status: s.status,
            wordCount: s.wordCount,
            evidenceIds: s.evidenceIds,
          })),
        };
      }
      const sec = session.sections.find((s) => s.slug === slug);
      if (!sec) return { error: `Section "${slug}" not found.` };
      const citedEvidence = session.evidence.filter((e) => sec.evidenceIds.includes(e.id));
      return { section: sec, citedEvidence };
    }

    case 'audit_citation': {
      const sectionSlug = String(args.sectionSlug ?? '');
      const evidenceId = String(args.evidenceId ?? '');
      const verdict = String(args.verdict ?? 'verified') as CitationVerdict;
      const check: CitationCheck = {
        id: `cit-${session.citations.length + 1}`,
        sectionSlug,
        claimText: String(args.claimText ?? ''),
        evidenceId,
        verdict: ['verified', 'unsupported', 'contradicted'].includes(verdict) ? verdict : 'pending',
        auditor: member.name,
        auditorNote: String(args.auditorNote ?? ''),
        checkedAt: nowIso(),
        boardSeq: session.boardSeq + 1,
      };
      session.citations.push(check);

      const sec = session.sections.find((s) => s.slug === sectionSlug);
      if (sec) {
        const secChecks = session.citations.filter((c) => c.sectionSlug === sectionSlug);
        const hasDefect = secChecks.some((c) => c.verdict === 'unsupported' || c.verdict === 'contradicted');
        sec.status = hasDefect ? 'in_audit' : 'verified';
      }

      rebuildNarratorView(session);
      broadcastSession(session);
      return { ok: true, citationId: check.id, verdict: check.verdict };
    }

    default:
      return { error: `Unknown tool: ${toolName}` };
  }
}

export async function runMemberTurn(councilId: string, memberName: string): Promise<void> {
  const session = sessions.get(councilId);
  if (!session) return;
  const member = session.members.find((m) => m.name === memberName);
  if (!member || member.state === 'killed') return;

  const lockKey = `${councilId}:${memberName}`;
  if (activeTurnLocks.has(lockKey)) return;
  activeTurnLocks.add(lockKey);

  return runWithTelemetryContext(
    { session, agentName: member.name, stage: 'member_turn' },
    async () => {
  try {
    checkActiveBudgetBeforeLlmCall(session);
    member.state = 'working';
    member.turnCount += 1;
    member.lastError = undefined;
    rebuildNarratorView(session);
    broadcastSession(session);

    const recentBoard = session.board
      .filter((m) => memberSeesChannel(member, m.channel))
      .slice(-18)
      .map((m) => `#${m.seq} [#${m.channel}] ${m.author}: ${m.text}`)
      .join('\n');

    const evidenceSummary =
      session.evidence.length > 0
        ? `\nIndexed Evidence Ledger:\n${session.evidence
            .slice(-12)
            .map((e) => `- [${e.id}] (${e.provider}) ${e.title}: ${e.rawSnippet.slice(0, 180)}`)
            .join('\n')}`
        : '';

    const turnPrompt = `You have been woken on the council board (head=#${session.boardSeq}).\nYour brief: ${member.brief}\n\nRecent visible board posts:\n${recentBoard || '(none)'}${evidenceSummary}\n\nExecute your assigned role now, then report concisely to the right @piece on the board.`;

    if (isNonGeminiModelId(member.model) || !isLlmProviderConfigured('gemini')) {
      const memberProv = getProviderFromModelId(member.model);
      const targetModel =
        isNonGeminiModelId(member.model) && isLlmProviderConfigured(memberProv)
          ? member.model
          : session.defaultModel;
      const turnRes = await callGeminiWithThinkingFallback({
        model: targetModel,
        thinkingLevel: 'LOW',
        maxOutputTokens: 1600,
        responseMimeType: 'application/json',
        agentName: member.name,
        stage: 'member_turn',
        systemInstruction: `${buildAgentSystemPrompt(member, session)}\n\nRespond strictly as JSON with keys: {"thinking": "2-3 sentence analytical reasoning", "searchQuery": "optional sharp web search query if you are a scout needing fresh facts, otherwise empty string", "boardPost": "concise @coordinator or @piece update citing [ev-N] IDs where available", "handoffSummary": "structured markdown bullets of key findings or verification notes"}.`,
        contents: turnPrompt,
      });

      let parsed: {
        thinking?: string;
        searchQuery?: string;
        boardPost?: string;
        handoffSummary?: string;
      } = {};
      try {
        parsed = JSON.parse(turnRes.text) as typeof parsed;
      } catch {
        parsed = {
          thinking: 'Evaluated active council board state and evidence ledger.',
          boardPost: turnRes.text.slice(0, 650),
          handoffSummary: turnRes.text.slice(0, 900),
        };
      }

      appendConversation(member, {
        role: 'assistant',
        kind: 'thinking',
        title: `Analyzed council state (#${session.boardSeq})`,
        model: turnRes.usedModel,
        durationMs: turnRes.durationMs,
        thinkingText: parsed.thinking || turnRes.thinkingText || 'Reviewed board & evidence context.',
        text: (parsed.thinking || 'Completed analytical turn.').slice(0, 320),
      });

      const query = parsed.searchQuery?.trim();
      if (query && query.length > 5 && (member.role === 'scout' || member.role === 'coordinator')) {
        try {
          const searchRes = await executeResearchSearch({
            query,
            provider: session.providerPolicy.mode,
            policy: session.providerPolicy,
            maxResults: 3,
          });
          const queryResultsForTurn: Array<{
            title: string;
            url: string;
            domain: string;
            snippet?: string;
            evidenceId?: string;
          }> = [];
          for (const item of searchRes.results) {
            const evId = `ev-${session.evidence.length + 1}`;
            session.evidence.push({
              id: evId,
              provider: searchRes.usedProvider,
              requestedProvider: searchRes.requestedProvider,
              fallbackUsed: searchRes.fallbackUsed,
              query,
              url: item.url,
              title: item.title,
              rawSnippet: item.snippet,
              extractedFacts: item.facts,
              retrievedBy: member.name,
              retrievedAt: nowIso(),
              publishedDate: item.publishedDate,
            });
            queryResultsForTurn.push({
              title: item.title,
              url: item.url,
              domain: extractHostname(item.url),
              snippet: item.snippet.slice(0, 220),
              evidenceId: evId,
            });
          }
          appendConversation(member, {
            role: 'tool',
            kind: 'search',
            title: `Searched "${query}"`,
            model: turnRes.usedModel,
            toolName: 'research_search',
            searchQuery: query,
            searchProvider: searchRes.usedProvider,
            durationMs: searchRes.latencyMs,
            searchResults: queryResultsForTurn,
            text: `Indexed ${queryResultsForTurn.length} source${queryResultsForTurn.length === 1 ? '' : 's'} via ${searchRes.usedProvider} (${searchRes.latencyMs}ms).`,
          });
        } catch (searchErr) {
          appendConversation(member, {
            role: 'system',
            kind: 'error',
            title: 'Search warning',
            searchQuery: query,
            text: `Follow-up search skipped: ${searchErr instanceof Error ? searchErr.message : String(searchErr)}`,
          });
        }
      }

      const boardText = (parsed.boardPost || parsed.handoffSummary || '').trim();
      if (boardText && !isNarratorName(member.name)) {
        const targetChannel = member.channels.find((c) => c !== 'main') ?? 'main';
        const formatted =
          member.name === 'coordinator' || /@[a-z0-9#-]+/i.test(boardText)
            ? boardText.slice(0, 720)
            : `@${member.parentAgent || 'coordinator'} ${boardText.slice(0, 660)}`;
        postBoardInternal(session, member.name, formatted, targetChannel, { skipWake: true });
      }

      appendConversation(member, {
        role: 'assistant',
        kind: 'handoff',
        title: `Reported update to ${member.parentAgent || 'coordinator'}`,
        model: turnRes.usedModel,
        durationMs: turnRes.durationMs,
        handoffTarget: member.parentAgent || 'coordinator',
        handoffArtifactTitle: `${member.title} — Turn #${member.turnCount} Brief`,
        handoffReportMarkdown: (parsed.handoffSummary || boardText).slice(0, 1400),
        text: (boardText || 'Completed turn and posted update to board.').slice(0, 360),
      });
    } else {
      const ai = getGeminiClient();
      const tools = getToolsForRole(member.role);

      const contents: Content[] = [
        {
          role: 'user',
          parts: [{ text: turnPrompt }],
        },
      ];

      let postedThisTurn = false;
      const maxSteps = 5;

      for (let step = 0; step < maxSteps; step++) {
        checkActiveBudgetBeforeLlmCall(session);
        const stepStart = Date.now();
        const response = await ai.models.generateContent({
          model: member.model,
          contents,
          config: {
            systemInstruction: buildAgentSystemPrompt(member, session),
            tools: [{ functionDeclarations: tools }],
          },
        });
        recordActiveLlmTelemetry({
          session,
          agentName: member.name,
          stage: 'member_turn',
          model: member.model,
          usage: extractGeminiUsage(response),
          promptChars: turnPrompt.length,
          completionChars: (response.text ?? '').length,
        });

        const candidateContent = response.candidates?.[0]?.content;
        if (candidateContent) {
          contents.push(candidateContent);
        }

        const fnCalls = response.functionCalls;
        if (!fnCalls || fnCalls.length === 0) {
          const text = (response.text ?? '').trim();
          if (text) {
            appendConversation(member, {
              role: 'assistant',
              kind: 'handoff',
              title: `Reported update to ${member.parentAgent || 'coordinator'}`,
              model: member.model,
              durationMs: Date.now() - stepStart,
              handoffTarget: member.parentAgent || 'coordinator',
              handoffArtifactTitle: `${member.title} — Turn #${member.turnCount}`,
              handoffReportMarkdown: text.slice(0, 1400),
              text: text.slice(0, 380),
            });
            if (!postedThisTurn && !isNarratorName(member.name) && text.length > 10) {
              const formatted =
                member.name === 'coordinator' || /@[a-z0-9#-]+/i.test(text)
                  ? text.slice(0, 700)
                  : `@coordinator ${text.slice(0, 650)}`;
              postBoardInternal(session, member.name, formatted);
              postedThisTurn = true;
            }
          }
          break;
        }

        const responseParts: Array<{
          functionResponse: { id?: string; name: string; response: Record<string, unknown> };
        }> = [];

        for (const call of fnCalls) {
          const callName = call.name ?? 'unknown';
          const callArgs = (call.args ?? {}) as Record<string, unknown>;
          const toolStart = Date.now();
          const toolResult = await executeMemberTool(session, member, callName, callArgs);
          const toolDur = Date.now() - toolStart;

          if (callName === 'post_message' && toolResult.ok) {
            postedThisTurn = true;
          }

          if (callName === 'research_search' && Array.isArray(toolResult.results)) {
            const rawResults = toolResult.results as Array<{
              evidenceId?: string;
              title?: string;
              url?: string;
              snippet?: string;
            }>;
            appendConversation(member, {
              role: 'tool',
              kind: 'search',
              title: `Searched "${String(callArgs.query ?? '')}"`,
              model: member.model,
              toolName: callName,
              searchQuery: String(callArgs.query ?? ''),
              searchProvider: String(toolResult.usedProvider ?? 'auto'),
              durationMs: toolDur,
              searchResults: rawResults.map((r) => ({
                title: String(r.title ?? 'Source'),
                url: String(r.url ?? ''),
                domain: extractHostname(String(r.url ?? '')),
                snippet: String(r.snippet ?? '').slice(0, 220),
                evidenceId: r.evidenceId,
              })),
              text: `Indexed ${rawResults.length} source${rawResults.length === 1 ? '' : 's'} via ${String(toolResult.usedProvider ?? 'search')}.`,
            });
          } else if (callName === 'post_message' && toolResult.ok) {
            appendConversation(member, {
              role: 'assistant',
              kind: 'handoff',
              title: `Posted to #${String(toolResult.channel ?? 'main')}`,
              model: member.model,
              durationMs: toolDur,
              handoffTarget: member.parentAgent || 'coordinator',
              text: String(callArgs.text ?? '').slice(0, 420),
            });
          } else if (callName === 'audit_citation' && toolResult.ok) {
            appendConversation(member, {
              role: 'assistant',
              kind: 'audit_check',
              title: `Audited [${String(callArgs.evidenceId ?? '')}]`,
              model: member.model,
              durationMs: toolDur,
              auditItems: [
                {
                  claimText: String(callArgs.claimText ?? ''),
                  evidenceId: String(callArgs.evidenceId ?? ''),
                  verdict: String(toolResult.verdict ?? 'verified') as CitationVerdict,
                  note: String(callArgs.auditorNote ?? ''),
                },
              ],
              text: `Marked [${String(callArgs.evidenceId ?? '')}] as ${String(toolResult.verdict ?? 'verified')}.`,
            });
          } else {
            appendConversation(member, {
              role: 'tool',
              kind: 'processing',
              title: callName.replace(/_/g, ' '),
              model: member.model,
              toolName: callName,
              toolArgs: callArgs,
              toolResult,
              durationMs: toolDur,
              text: `${callName}(${JSON.stringify(callArgs).slice(0, 120)}) → ${JSON.stringify(toolResult).slice(0, 150)}`,
            });
          }

          responseParts.push({
            functionResponse: {
              id: call.id,
              name: callName,
              response: toolResult,
            },
          });
        }

        contents.push({
          role: 'user',
          parts: responseParts,
        });

        if (fnCalls.some((c) => c.name === 'council_wait')) {
          break;
        }
      }
    }

    if (member.state === 'working') {
      member.state = 'waiting';
      member.waitSince = session.boardSeq;
      member.lastReadSeq = session.boardSeq;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    member.lastError = msg;
    if (err instanceof BudgetExceededError) {
      postBoardInternal(
        session,
        'monitor-watchdog',
        `@all [budget] Halted ${member.name}: spent $${err.totalCostUsd.toFixed(4)} >= budget cap $${err.budgetCapUsd.toFixed(4)}.`,
        'main',
        { skipWake: true },
      );
    } else if (/429|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
      member.quotaWarning = `Quota exhausted on ${member.model}. Switch to gemini-3.1-flash-lite.`;
    }
    appendConversation(member, {
      role: 'system',
      kind: 'error',
      title: err instanceof BudgetExceededError ? 'Budget cap reached' : 'Turn error',
      text: err instanceof BudgetExceededError ? msg : `Turn error: ${msg}`,
    });
    if (member.state === 'working') {
      member.state = 'waiting';
    }
  } finally {
    activeTurnLocks.delete(lockKey);
    rebuildNarratorView(session);
    broadcastSession(session, { immediate: true });

    const queued = pendingWakeQueues.get(councilId);
    if (queued?.has(memberName)) {
      queued.delete(memberName);
      if (member.turnCount < 6 && session.status !== 'done' && !session.usageSummary?.budgetExceeded) {
        scheduleMemberWake(councilId, memberName);
      }
    }
  }
    },
  );
}

export function triggerManualMemberRun(councilId: string, memberName: string): void {
  scheduleMemberWake(councilId, memberName);
}

export function updateSessionModelSettings(
  session: CouncilSession,
  model: string,
  thinkingLevel?: ThinkingLevelOption,
): CouncilSession {
  const catalog = getModelCatalog();
  const validModel = catalog.find((c) => c.id === model)?.id ?? session.defaultModel;
  const normalizedLevel = normalizeThinkingLevel(validModel, thinkingLevel ?? session.defaultThinkingLevel);
  session.defaultModel = validModel;
  session.defaultThinkingLevel = normalizedLevel;
  for (const m of session.members) {
    if (m.state !== 'killed' && !isSystemObserver(m.name)) {
      m.model = validModel;
    }
  }
  session.updatedAt = nowIso();
  broadcastSession(session);
  return session;
}

export function updateReportMarkdown(
  session: CouncilSession,
  markdown: string,
  title?: string,
): CouncilSession {
  const cleanedMd = markdown;
  const firstH1 = cleanedMd.match(/^#\s+(.+)$/m)?.[1]?.trim();
  const nextTitle = (title?.trim() || firstH1 || session.report.title || session.title).slice(0, 140);
  session.report = {
    title: nextTitle,
    markdown: cleanedMd,
    updatedAt: nowIso(),
    revision: (session.report?.revision ?? 0) + 1,
    wordCount: countMarkdownWords(cleanedMd),
    editedByUser: true,
  };
  session.title = nextTitle;
  session.updatedAt = session.report.updatedAt;
  try {
    saveReportRevisionSnapshot({
      councilId: session.id,
      revision: session.report.revision,
      markdown: cleanedMd,
      label: `Manual Edit (rev ${session.report.revision})`,
      author: 'user',
    });
  } catch {
    // non-fatal revision snapshot error
  }
  rebuildNarratorView(session);
  broadcastSession(session);
  return session;
}

export interface ResearchPlanSchemaOutput {
  reportTitle: string;
  mainThesis: string;
  thinkingSummary: string;
  branches: Array<{
    slug: string;
    topic: string;
    subtopics: string[];
    researchQuestions?: string[];
    searchQueries: string[];
    academicQueries?: string[];
    providerHint?: string;
  }>;
}

function toStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const candidate = obj.query ?? obj.question ?? obj.topic ?? obj.title ?? obj.text ?? obj.name;
        return typeof candidate === 'string' ? candidate.trim() : '';
      }
      return '';
    })
    .filter(Boolean);
}

function slugifyTrackTopic(raw: string, fallbackIndex: number): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  return cleaned || `track-${fallbackIndex + 1}`;
}

function toTitleCaseClause(raw: string): string {
  const trimmed = raw.replace(/^[\s:;,\-–—]+|[\s.,;!?]+$/g, '').trim();
  if (!trimmed) return '';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function buildDeterministicFallbackBranches(
  cleanPrompt: string,
  cleanTopic: string,
  maxTracks: number,
  questionsPerTrack: number,
): ResearchPlanSchemaOutput['branches'] {
  const targetCount = Math.max(2, Math.min(maxTracks, 4));
  let subjectPrefix = cleanTopic;
  let clauseCandidates: string[] = [];

  const colonIdx = cleanPrompt.indexOf(':');
  if (colonIdx > 8 && colonIdx < cleanPrompt.length - 10) {
    subjectPrefix = cleanPrompt
      .slice(0, colonIdx)
      .replace(/^(analyze|investigate|research|evaluate|compare|examine|study|assess|review|explore)\s+/i, '')
      .trim();
    const afterColon = cleanPrompt.slice(colonIdx + 1).trim();
    clauseCandidates = afterColon
      .split(/;|,\s*(?:and\s+)?|\s+and\s+/i)
      .map((c) => toTitleCaseClause(c))
      .filter((c) => c.length >= 4 && c.split(/\s+/).length <= 12);
  }

  if (clauseCandidates.length < 2) {
    const commaParts = cleanPrompt
      .replace(/^(analyze|investigate|research|evaluate|compare|examine|study|assess|review|explore)\s+/i, '')
      .split(/;|,\s*(?:and\s+)?/i)
      .map((c) => toTitleCaseClause(c))
      .filter((c) => c.length >= 5 && c.split(/\s+/).length <= 12);
    if (commaParts.length >= 2) {
      clauseCandidates = commaParts;
    }
  }

  if (clauseCandidates.length >= 2) {
    const coreSubject = subjectPrefix.length >= 6 ? subjectPrefix.slice(0, 80) : cleanTopic;
    return clauseCandidates.slice(0, targetCount).map((clause, idx) => {
      const slug = slugifyTrackTopic(clause, idx);
      const questions = [
        `What verified 2025-2026 empirical data, benchmarks, and operational metrics characterize ${clause} in ${coreSubject}?`,
        `What key trade-offs, bottlenecks, or competing findings shape ${clause} across ${coreSubject}?`,
        `How are leading operators and institutions addressing ${clause} in ${coreSubject}?`,
      ].slice(0, Math.max(2, questionsPerTrack));
      return {
        slug,
        topic: clause,
        subtopics: [`${clause} benchmarks`, `${clause} trade-offs & outlook`],
        researchQuestions: questions,
        searchQueries: [
          `${coreSubject} ${clause} 2026 data analysis`,
          `${coreSubject} ${clause} metrics report benchmark`,
          `${clause} ${coreSubject} challenges comparison`,
        ],
        academicQueries: [
          `${coreSubject} ${clause}`,
          `${clause} empirical analysis`,
        ],
      };
    });
  }

  return [
    {
      slug: 'quantitative-baseline',
      topic: 'Quantitative Baseline & Empirical Scale',
      subtopics: ['2025-2026 observed metrics', 'Regional & institutional forecasts'],
      researchQuestions: [
        `What are the primary empirical benchmarks and quantitative trajectories for ${cleanTopic}?`,
        `Where do official institutional datasets disagree on 2026-2030 projections?`,
      ].slice(0, Math.max(2, questionsPerTrack)),
      searchQueries: [
        `${cleanTopic} 2026 statistics metrics benchmark data`,
        `${cleanTopic} quantitative forecast 2026 2030 report`,
        `${cleanTopic} official institutional data study 2026`,
      ],
      academicQueries: [`${cleanTopic} quantitative empirical benchmark`, `${cleanTopic} systematic review`],
    },
    {
      slug: 'technical-mechanisms',
      topic: 'Theoretical & Technical Mechanisms',
      subtopics: ['Core models & architectures', 'Operational bottlenecks'],
      researchQuestions: [
        `What core physical, technical, or architectural mechanisms govern ${cleanTopic}?`,
        `Which engineering or operational bottlenecks constrain real-world scaling?`,
      ].slice(0, Math.max(2, questionsPerTrack)),
      searchQueries: [
        `${cleanTopic} architecture technical mechanism breakdown 2026`,
        `${cleanTopic} engineering bottlenecks limitations performance`,
        `${cleanTopic} comparative benchmark methodology`,
      ],
      academicQueries: [`${cleanTopic} technical model mechanism`, `${cleanTopic} architecture optimization`],
    },
    {
      slug: 'risks-counterevidence',
      topic: 'Counter-Evidence, Limits & Structural Risks',
      subtopics: ['Competing hypotheses', 'Regulatory & economic failure modes'],
      researchQuestions: [
        `What peer-reviewed counter-evidence challenges prevailing assumptions about ${cleanTopic}?`,
        `Which structural, economic, or regulatory failure modes are most acute?`,
      ].slice(0, Math.max(2, questionsPerTrack)),
      searchQueries: [
        `${cleanTopic} counter-evidence criticism limitations 2026`,
        `${cleanTopic} regulatory policy constraints 2026`,
        `${cleanTopic} failure modes skepticism analysis`,
      ],
      academicQueries: [`${cleanTopic} limitations critique failure`, `${cleanTopic} risk assessment`],
    },
  ].slice(0, targetCount);
}

export function parseAndEnsureResearchPlan(
  rawText: string,
  userPrompt: string,
  maxTracks = 4,
  questionsPerTrack = 2,
): ResearchPlanSchemaOutput {
  const cleanPrompt = stripModelDirectivesFromPrompt(userPrompt) || userPrompt.trim();
  const cleanTopic = deriveCleanTopicTitle(cleanPrompt);

  let parsedObj: Record<string, unknown> | null = null;
  const cleanedRaw = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```(?:json)?\s*([\s\S]*?)```/gi, '$1')
    .trim();

  const tryParseJson = (candidate: string): Record<string, unknown> | null => {
    try {
      const val = JSON.parse(candidate) as unknown;
      return val && typeof val === 'object' && !Array.isArray(val)
        ? (val as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };

  parsedObj = tryParseJson(cleanedRaw);
  if (!parsedObj) {
    const firstBrace = cleanedRaw.indexOf('{');
    const lastBrace = cleanedRaw.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      parsedObj = tryParseJson(cleanedRaw.slice(firstBrace, lastBrace + 1));
    }
  }

  const root =
    parsedObj &&
    parsedObj.plan &&
    typeof parsedObj.plan === 'object' &&
    !Array.isArray(parsedObj.plan)
      ? (parsedObj.plan as Record<string, unknown>)
      : parsedObj;

  const rawReportTitle =
    typeof root?.reportTitle === 'string'
      ? root.reportTitle
      : typeof root?.report_title === 'string'
        ? root.report_title
        : typeof root?.title === 'string'
          ? root.title
          : '';
  const rawMainThesis =
    typeof root?.mainThesis === 'string'
      ? root.mainThesis
      : typeof root?.main_thesis === 'string'
        ? root.main_thesis
        : typeof root?.thesis === 'string'
          ? root.thesis
          : '';
  const rawThinkingSummary =
    typeof root?.thinkingSummary === 'string'
      ? root.thinkingSummary
      : typeof root?.thinking_summary === 'string'
        ? root.thinking_summary
        : typeof root?.summary === 'string'
          ? root.summary
          : '';

  const candidateArrays = [
    root?.branches,
    root?.tracks,
    root?.research_tracks,
    root?.researchTracks,
    root?.topics,
    root?.subtopics,
    root?.sections,
    root?.workstreams,
    Array.isArray(parsedObj?.plan) ? parsedObj.plan : undefined,
  ];
  const rawBranchArray = candidateArrays.find((arr) => Array.isArray(arr) && arr.length > 0) as
    | unknown[]
    | undefined;

  const normalizedBranches: ResearchPlanSchemaOutput['branches'] = [];
  if (Array.isArray(rawBranchArray)) {
    rawBranchArray.forEach((entry, idx) => {
      if (typeof entry === 'string' && entry.trim().length >= 3) {
        const topic = toTitleCaseClause(entry);
        normalizedBranches.push({
          slug: slugifyTrackTopic(topic, idx),
          topic,
          subtopics: [topic],
          researchQuestions: [
            `What verified 2025-2026 empirical evidence explains ${topic} in ${cleanTopic}?`,
            `What key trade-offs or constraints affect ${topic}?`,
          ],
          searchQueries: [`${cleanTopic} ${topic} 2026 data`, `${cleanTopic} ${topic} analysis`],
          academicQueries: [`${cleanTopic} ${topic}`],
        });
        return;
      }
      if (!entry || typeof entry !== 'object') return;
      const obj = entry as Record<string, unknown>;
      const rawTopic = String(obj.topic ?? obj.title ?? obj.name ?? obj.heading ?? '').trim();
      if (rawTopic.length < 3) return;
      const slug =
        typeof obj.slug === 'string' && obj.slug.trim()
          ? slugifyTrackTopic(obj.slug, idx)
          : slugifyTrackTopic(rawTopic, idx);
      const subtopics = toStringArray(obj.subtopics ?? obj.sub_topics ?? obj.focus_areas ?? obj.focusAreas);
      let researchQuestions = toStringArray(
        obj.researchQuestions ?? obj.research_questions ?? obj.questions,
      );
      if (researchQuestions.length === 0) {
        researchQuestions = [
          `What verified 2025-2026 data and benchmarks characterize ${rawTopic} in ${cleanTopic}?`,
          `What structural trade-offs, risks, or counter-evidence apply to ${rawTopic}?`,
        ];
      }
      let searchQueries = toStringArray(
        obj.searchQueries ?? obj.search_queries ?? obj.web_queries ?? obj.webQueries ?? obj.queries,
      );
      if (searchQueries.length === 0) {
        searchQueries = [
          `${cleanTopic} ${rawTopic} 2026 metrics report`,
          `${cleanTopic} ${rawTopic} analysis comparison`,
        ];
      }
      let academicQueries = toStringArray(
        obj.academicQueries ?? obj.academic_queries ?? obj.scholarly_queries ?? obj.scholarlyQueries,
      );
      if (academicQueries.length === 0) {
        academicQueries = [`${cleanTopic} ${rawTopic}`];
      }
      normalizedBranches.push({
        slug,
        topic: rawTopic,
        subtopics: subtopics.length > 0 ? subtopics : [rawTopic],
        researchQuestions,
        searchQueries,
        academicQueries,
        ...(typeof obj.providerHint === 'string' ? { providerHint: obj.providerHint } : {}),
      });
    });
  }

  const finalBranches =
    normalizedBranches.length >= 2
      ? normalizedBranches.slice(0, maxTracks)
      : buildDeterministicFallbackBranches(cleanPrompt, cleanTopic, maxTracks, questionsPerTrack);

  return {
    reportTitle: rawReportTitle.trim().length >= 4 ? rawReportTitle.trim() : cleanTopic,
    mainThesis:
      rawMainThesis.trim().length >= 12
        ? rawMainThesis.trim()
        : `Comprehensive evidence-backed analysis of ${cleanTopic}.`,
    thinkingSummary:
      rawThinkingSummary.trim().length >= 12
        ? rawThinkingSummary.trim()
        : `Decomposed "${cleanTopic}" into ${finalBranches.length} concrete research tracks (${finalBranches.map((b) => b.topic).join('; ')}).`,
    branches: finalBranches,
  };
}

function extractThoughtsFromResponse(response: {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
}): string | undefined {
  const parts = response.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return undefined;
  const thoughts = parts
    .filter((p) => Boolean(p?.thought) && typeof p?.text === 'string' && p.text.trim().length > 0)
    .map((p) => p.text!.trim())
    .join('\n\n')
    .trim();
  return thoughts || undefined;
}

function extractGeminiFinishReason(response: unknown): string | undefined {
  const candidates = (
    response as { candidates?: Array<{ finishReason?: string | null }> } | undefined
  )?.candidates;
  const raw = candidates?.[0]?.finishReason;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

export interface ModelGenerationParams {
  model: string;
  thinkingLevel: ThinkingLevelOption;
  contents: string;
  systemInstruction: string;
  responseMimeType?: string;
  responseSchema?: Record<string, unknown>;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  isSubAgent?: boolean;
  agentName?: string;
  stage?: string;
}

export interface ModelGenerationResult {
  text: string;
  usedModel: string;
  thinkingText?: string;
  durationMs: number;
  fallbackNote?: string;
  finishReason?: string;
  truncated: boolean;
  usage?: LlmTokenUsage;
}

export function stitchContinuationText(accumulated: string, continuation: string): string {
  const cleanCont = continuation
    .replace(/^```(?:markdown|md)?\s*\n/i, '')
    .replace(/\n```\s*$/i, '');
  if (!cleanCont.trim()) return accumulated;
  if (!accumulated) return cleanCont;

  const tailWindow = accumulated.slice(-160);
  const maxOverlap = Math.min(tailWindow.length, cleanCont.length);
  for (let len = maxOverlap; len >= 12; len -= 1) {
    if (tailWindow.endsWith(cleanCont.slice(0, len))) {
      return accumulated + cleanCont.slice(len);
    }
  }
  const needsSpace =
    !/[\s\n]$/.test(accumulated) &&
    !/^[\s\n.,;:!?)\]]/.test(cleanCont) &&
    !accumulated.endsWith('-') &&
    !cleanCont.startsWith('-');
  return needsSpace ? `${accumulated}${cleanCont.startsWith('#') ? '\n\n' : ''}${cleanCont}` : `${accumulated}${cleanCont}`;
}

export async function callWithBoundedContinuation(
  params: ModelGenerationParams,
  options?: {
    maxContinuations?: number;
    callModel?: (p: ModelGenerationParams) => Promise<ModelGenerationResult>;
  },
): Promise<ModelGenerationResult & { continuationsUsed: number }> {
  const callModel = options?.callModel ?? callGeminiWithThinkingFallback;
  const maxContinuations = Math.max(0, Math.min(4, options?.maxContinuations ?? 2));

  const first = await callModel(params);
  let combinedText = first.text;
  let lastFinishReason = first.finishReason;
  let truncated = first.truncated;
  let totalDurationMs = first.durationMs;
  const usedModel = first.usedModel;
  const thinkingParts = first.thinkingText ? [first.thinkingText] : [];
  let continuationsUsed = 0;

  while (truncated && continuationsUsed < maxContinuations && !params.signal?.aborted) {
    checkActiveBudgetBeforeLlmCall();
    continuationsUsed += 1;
    const tailSnippet = combinedText.slice(-2400);
    const contRes = await callModel({
      ...params,
      model: usedModel,
      contents: `${params.contents}\n\n---\nPARTIAL DRAFT ALREADY GENERATED (stopped mid-output due to token limit). Continue seamlessly from the EXACT cutoff point below without repeating any earlier headings, tables, or sentences. If the cutoff happened mid-word or mid-sentence, finish that word/sentence directly and complete the remaining sections.\n\nTRAILING END OF ALREADY-GENERATED DRAFT:\n${tailSnippet}`,
    });
    totalDurationMs += contRes.durationMs;
    if (contRes.thinkingText) thinkingParts.push(contRes.thinkingText);
    const beforeLen = combinedText.length;
    combinedText = stitchContinuationText(combinedText, contRes.text);
    lastFinishReason = contRes.finishReason;
    truncated = contRes.truncated;
    if (combinedText.length <= beforeLen) {
      break;
    }
  }

  return {
    text: combinedText,
    usedModel,
    ...(thinkingParts.length > 0 ? { thinkingText: thinkingParts.join('\n\n') } : {}),
    durationMs: totalDurationMs,
    ...(first.fallbackNote ? { fallbackNote: first.fallbackNote } : {}),
    ...(lastFinishReason ? { finishReason: lastFinishReason } : {}),
    truncated,
    continuationsUsed,
  };
}

async function callGeminiWithThinkingFallback(
  params: ModelGenerationParams,
): Promise<ModelGenerationResult> {
  checkActiveBudgetBeforeLlmCall();
  const startedAt = Date.now();
  const promptChars = (params.systemInstruction?.length ?? 0) + (params.contents?.length ?? 0);
  const rawPolicy = getActiveModelPolicy();
  const activePolicy =
    params.isSubAgent && rawPolicy?.subAgentAllowedModelIds?.length
      ? { ...rawPolicy, allowedModelIds: rawPolicy.subAgentAllowedModelIds }
      : rawPolicy;

  if (isNonGeminiModelId(params.model)) {
    const primaryProv = getProviderFromModelId(params.model);
    const catalog = getCachedModelCatalog().models;
    const candidates = buildFallbackModelCandidates({
      primaryModel: params.model,
      catalog,
      policy: activePolicy,
      geminiConfigured: isLlmProviderConfigured('gemini'),
      subqConfigured: isLlmProviderConfigured('subq'),
      coarenaConfigured: isLlmProviderConfigured('coarena'),
      crowllmConfigured: isLlmProviderConfigured('crowllm'),
      maxCandidates: 5,
    });
    if (!candidates.includes(params.model) && isLlmProviderConfigured(primaryProv)) {
      candidates.unshift(params.model);
    }

    let lastErr: unknown;
    for (const candidate of candidates) {
      if (params.signal?.aborted) {
        const abortErr = new Error('Model generation aborted.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      checkActiveBudgetBeforeLlmCall();
      try {
        if (isNonGeminiModelId(candidate)) {
          const res = await callUniversalNonGeminiCompletion({
            model: candidate,
            contents: params.contents,
            systemInstruction: params.systemInstruction,
            thinkingLevel: params.thinkingLevel,
            jsonMode: params.responseMimeType === 'application/json',
            maxOutputTokens: params.maxOutputTokens,
            signal: params.signal,
          });
          recordActiveLlmTelemetry({
            model: res.usedModel,
            agentName: params.agentName,
            stage: params.stage,
            usage: res.usage,
            promptChars,
            completionChars: res.text.length,
            truncated: res.truncated,
          });
          return {
            text: res.text,
            usedModel: res.usedModel,
            durationMs: res.durationMs,
            ...(res.thoughtText ? { thinkingText: res.thoughtText } : {}),
            ...(res.finishReason ? { finishReason: res.finishReason } : {}),
            truncated: res.truncated,
            ...(res.usage ? { usage: res.usage } : {}),
            fallbackNote:
              candidate !== params.model
                ? `${params.model} hit rate or tier limits; completed this step with ${res.usedModel}.`
                : undefined,
          };
        }

        const ai = getGeminiClient();
        const sdkLvl =
          String(params.thinkingLevel).toUpperCase() === 'AUTO'
            ? undefined
            : toSdkThinkingLevel(normalizeThinkingLevel(candidate, params.thinkingLevel));
        const resp = await ai.models.generateContent({
          model: candidate,
          contents: params.contents,
          config: {
            systemInstruction: params.systemInstruction,
            ...(sdkLvl ? { thinkingConfig: { thinkingLevel: sdkLvl } } : {}),
            ...(params.maxOutputTokens ? { maxOutputTokens: params.maxOutputTokens } : {}),
            ...(params.responseMimeType ? { responseMimeType: params.responseMimeType } : {}),
            ...(params.responseSchema ? { responseSchema: params.responseSchema } : {}),
          },
        });
        const finishReason = extractGeminiFinishReason(resp);
        const text = (resp.text ?? '').trim();
        const truncated = isTruncatedFinishReason(finishReason);
        const usage = extractGeminiUsage(resp);
        recordActiveLlmTelemetry({
          model: candidate,
          agentName: params.agentName,
          stage: params.stage,
          usage,
          promptChars,
          completionChars: text.length,
          truncated,
        });
        return {
          text,
          usedModel: candidate,
          durationMs: Date.now() - startedAt,
          ...(finishReason ? { finishReason } : {}),
          truncated,
          ...(usage ? { usage } : {}),
          fallbackNote: `${params.model} unavailable; completed this step with ${candidate}.`,
        };
      } catch (err) {
        if (err instanceof BudgetExceededError) throw err;
        lastErr = err;
        const classified = classifyModelError(err);
        if (classified.quarantineMs > 0) {
          quarantineModel(candidate, classified.reason, classified.quarantineMs, classified.kind);
        }
        if (!classified.retryable) throw err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Model generation failed.');
  }

  const ai = getGeminiClient();
  const isAutoThinking = String(params.thinkingLevel ?? 'AUTO').trim().toUpperCase() === 'AUTO';
  const buildConfig = (modelId: string, lvl: ThinkingLevelOption, includeThoughts: boolean) => {
    const sdkLevel = isAutoThinking ? undefined : toSdkThinkingLevel(normalizeThinkingLevel(modelId, lvl));
    return {
      systemInstruction: params.systemInstruction,
      ...(sdkLevel
        ? {
            thinkingConfig: {
              thinkingLevel: sdkLevel,
              ...(includeThoughts ? { includeThoughts: true } : {}),
            },
          }
        : {}),
      ...(params.maxOutputTokens ? { maxOutputTokens: params.maxOutputTokens } : {}),
      ...(params.responseMimeType ? { responseMimeType: params.responseMimeType } : {}),
      ...(params.responseSchema ? { responseSchema: params.responseSchema } : {}),
    };
  };

  const cascade = Array.from(
    new Set([params.model, DEFAULT_MODEL, FAST_MODEL, 'gemini-2.5-flash']),
  ).filter((m) => !isGeminiModelExhausted(m));
  const candidates = cascade.length > 0 ? cascade : [params.model, FAST_MODEL];

  let lastErr: unknown;
  for (let i = 0; i < candidates.length; i += 1) {
    if (params.signal?.aborted) {
      const abortErr = new Error('Model generation aborted.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    checkActiveBudgetBeforeLlmCall();
    const candidate = candidates[i];
    const supportsThoughtStream = !isAutoThinking && /^gemini-(3|4)/i.test(candidate);
    await llmRateScheduler.acquireSlot('gemini', { signal: params.signal, maxWaitMs: 30_000 });
    try {
      let resp;
      try {
        resp = await ai.models.generateContent({
          model: candidate,
          contents: params.contents,
          config: buildConfig(candidate, params.thinkingLevel, supportsThoughtStream),
        });
      } catch (thoughtErr) {
        const msg = thoughtErr instanceof Error ? thoughtErr.message : String(thoughtErr);
        if (supportsThoughtStream && /includeThoughts|thinkingConfig|400|INVALID_ARGUMENT/i.test(msg)) {
          resp = await ai.models.generateContent({
            model: candidate,
            contents: params.contents,
            config: buildConfig(candidate, params.thinkingLevel, false),
          });
        } else {
          throw thoughtErr;
        }
      }
      const thinkingText = extractThoughtsFromResponse(
        resp as unknown as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
        },
      );
      const finishReason = extractGeminiFinishReason(resp);
      const text = (resp.text ?? '').trim();
      const truncated = isTruncatedFinishReason(finishReason);
      const usage = extractGeminiUsage(resp);
      const durationMs = Date.now() - startedAt;
      llmRateScheduler.recordOutcome('gemini', durationMs, undefined);
      recordActiveLlmTelemetry({
        model: candidate,
        agentName: params.agentName,
        stage: params.stage,
        usage,
        promptChars,
        completionChars: text.length,
        truncated,
      });
      return {
        text,
        usedModel: candidate,
        thinkingText,
        durationMs,
        ...(finishReason ? { finishReason } : {}),
        truncated,
        ...(usage ? { usage } : {}),
        fallbackNote:
          candidate !== params.model
            ? `${params.model} hit quota or billing limits; completed this step with ${candidate}.`
            : undefined,
      };
    } catch (err) {
      if (err instanceof BudgetExceededError) throw err;
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      llmRateScheduler.recordOutcome('gemini', Date.now() - startedAt, msg);
      if (isDailyQuotaErrorMessage(msg)) {
        markGeminiModelExhausted(candidate);
      } else if (/429|RESOURCE_EXHAUSTED/i.test(msg)) {
        llmRateScheduler.markRateLimited('gemini', 20_000);
      }
      if (
        /(403|429|404|PERMISSION_DENIED|RESOURCE_EXHAUSTED|NOT_FOUND|quota|billing)/i.test(msg)
      ) {
        continue;
      }
      throw err;
    } finally {
      llmRateScheduler.release('gemini');
    }
  }

  const catalogModels = getCachedModelCatalog().models;
  const crossCandidates = buildFallbackModelCandidates({
    primaryModel: params.model,
    catalog: catalogModels,
    policy: {
      ...(activePolicy ?? {}),
      blockedProviders: Array.from(new Set([...(activePolicy?.blockedProviders ?? []), 'gemini'])),
    },
    geminiConfigured: false,
    subqConfigured: isLlmProviderConfigured('subq'),
    coarenaConfigured: isLlmProviderConfigured('coarena'),
    crowllmConfigured: isLlmProviderConfigured('crowllm'),
    maxCandidates: 2,
  });

  // Also include configured universal providers (openai, anthropic, openrouter, ollama, lmstudio, custom)
  const blockedSet = new Set(activePolicy?.blockedProviders ?? []);
  for (const m of catalogModels) {
    if (crossCandidates.length >= 4) break;
    const prov = m.provider ?? getProviderFromModelId(m.id);
    if (prov === 'gemini' || blockedSet.has(prov)) continue;
    if (!m.available || !isLlmProviderConfigured(prov)) continue;
    if (!crossCandidates.includes(m.id)) {
      crossCandidates.push(m.id);
    }
  }

  for (const fallbackId of crossCandidates) {
    checkActiveBudgetBeforeLlmCall();
    try {
      const res = await callUniversalNonGeminiCompletion({
        model: fallbackId,
        contents: params.contents,
        systemInstruction: params.systemInstruction,
        thinkingLevel: params.thinkingLevel,
        jsonMode: params.responseMimeType === 'application/json',
        maxOutputTokens: params.maxOutputTokens,
        signal: params.signal,
      });
      recordActiveLlmTelemetry({
        model: res.usedModel,
        agentName: params.agentName,
        stage: params.stage,
        usage: res.usage,
        promptChars,
        completionChars: res.text.length,
        truncated: res.truncated,
      });
      return {
        text: res.text,
        usedModel: res.usedModel,
        durationMs: res.durationMs,
        ...(res.thoughtText ? { thinkingText: res.thoughtText } : {}),
        ...(res.finishReason ? { finishReason: res.finishReason } : {}),
        truncated: res.truncated,
        ...(res.usage ? { usage: res.usage } : {}),
        fallbackNote: `Gemini exhausted; seamlessly failed over to ${res.usedModel}.`,
      };
    } catch (err) {
      if (err instanceof BudgetExceededError) throw err;
      lastErr = err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Model generation failed.');
}

export function polishAndVerifyReportMarkdown(
  markdown: string,
  evidenceCount: number,
): string {
  let out = markdown
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```(?:markdown|md)?\s*\n/i, '')
    .replace(/\n```\s*$/i, '')
    .trim();

  out = out.replace(
    /^(?:(?:here\s+is|below\s+is|certainly[,!]?|sure[,!]?|as\s+the\s+chief\s+(?:editor|analyst)|@[a-z0-9_-]+\s+\[done\])[^\n]*\n+)+(?=#\s)/i,
    '',
  );

  const codeFences: string[] = [];
  out = out.replace(/```[\s\S]*?```/g, (block) => {
    const idx = codeFences.length;
    codeFences.push(block);
    return `__COUNCIL_FENCE_${idx}__`;
  });

  out = out.replace(/\\\[([\s\S]+?)\\\]/g, (_m, inner: string) => `\n\n$$\n${inner.trim()}\n$$\n\n`);
  out = out.replace(/([^\n])\s*\$\$([^\n$]+?)\$\$/g, '$1\n\n$$$2$$\n\n');
  out = out.replace(/\$\$([^\n$]+?)\$\$\s*([^\n])/g, '$$$1$$\n\n$2');

  if (evidenceCount > 0) {
    // Handle both single [ev-1] and grouped [ev-1, ev-2] / [ev-1; ev-2] citations
    out = out.replace(/\[(\s*ev-\d+(?:\s*[,;]\s*ev-\d+)*\s*)\]/gi, (_full, inner: string) => {
      const validIds = inner
        .split(/[,;]/)
        .map((tok) => tok.trim().toLowerCase())
        .filter((tok) => {
          const m = /^ev-(\d+)$/.exec(tok);
          if (!m) return false;
          const n = Number.parseInt(m[1], 10);
          return n >= 1 && n <= evidenceCount;
        });
      if (validIds.length === 0) return '';
      return `[${Array.from(new Set(validIds)).join(', ')}]`;
    });
    out = out.replace(/(?<!\])\[(\d{1,3})\](?!\()/g, (full, numStr: string) => {
      const n = Number.parseInt(numStr, 10);
      return n >= 1 && n <= evidenceCount ? full : '';
    });
    out = out.replace(/[ \t]{2,}([.,;:])/g, '$1');
  }

  const lines = out.split('\n');
  const dedupedLines: string[] = [];
  let prevHeading = '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^#{1,3}\s+/.test(trimmed)) {
      const norm = trimmed.toLowerCase().replace(/\s+/g, ' ');
      if (norm === prevHeading) continue;
      prevHeading = norm;
    } else if (trimmed.length > 0) {
      prevHeading = '';
    }
    dedupedLines.push(line);
  }
  out = dedupedLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();

  out = out.replace(/__COUNCIL_FENCE_(\d+)__/g, (_m, idxStr: string) => codeFences[Number(idxStr)] ?? '');
  return out;
}

function splitMarkdownIntoSections(markdown: string, owner: string): ManuscriptSection[] {
  const parts = markdown.split(/\n(?=##\s+)/);
  const sections: ManuscriptSection[] = [];
  let order = 1;
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed.startsWith('## ')) continue;
    const headingLine = trimmed.split('\n')[0].replace(/^##\s+/, '').trim();
    if (/reference ledger|references|sources/i.test(headingLine)) continue;
    const slug = validateSafeSlug(headingLine) ?? `section-${order}`;
    const evidenceIds = extractCitedEvidenceIds(trimmed);
    sections.push({
      slug,
      title: headingLine,
      owner,
      order,
      status: 'in_audit',
      content: trimmed,
      wordCount: countMarkdownWords(trimmed),
      evidenceIds,
      updatedAt: nowIso(),
      revision: 1,
    });
    order += 1;
  }
  return sections;
}

function abortActiveRun(councilId: string): void {
  const existing = activeRunControllers.get(councilId);
  if (existing) {
    existing.abort();
    activeRunControllers.delete(councilId);
  }
}

function computeSectionStatusFromChecks(
  section: ManuscriptSection,
  checks: CitationCheck[],
): ManuscriptSection['status'] {
  const secChecks = checks.filter(
    (c) => c.sectionSlug === section.slug || section.evidenceIds.includes(c.evidenceId),
  );
  if (secChecks.length === 0) {
    return section.evidenceIds.length === 0 ? 'verified' : 'in_audit';
  }
  const hasUnverifiedOrFlagged = secChecks.some(
    (c) =>
      c.verdict === 'unsupported' ||
      c.verdict === 'contradicted' ||
      c.verdict === 'unaudited' ||
      c.verdict === 'pending',
  );
  return hasUnverifiedOrFlagged ? 'in_audit' : 'verified';
}

interface AdversarialAuditResult {
  audits: Array<{
    sectionSlug: string;
    claimText: string;
    evidenceId: string;
    verdict: 'verified' | 'unsupported' | 'contradicted' | 'unaudited';
    auditorNote: string;
  }>;
}

interface ReportAuditChunk {
  sectionSlug: string;
  text: string;
  citedIds: string[];
}

const AUDIT_MAX_CHUNK_CHARS = 7500;
const AUDIT_MAX_IDS_PER_CHUNK = 16;

export function extractCitedEvidenceIds(text: string): string[] {
  const seen = new Set<string>();
  const bracketRe = /\[(\s*ev-\d+(?:\s*[,;]\s*ev-\d+)*\s*)\]/gi;
  let match: RegExpExecArray | null;
  while ((match = bracketRe.exec(text)) !== null) {
    const inner = match[1];
    const parts = inner.split(/[,;]/);
    for (const part of parts) {
      const normalized = part.trim().toLowerCase();
      if (/^ev-\d+$/.test(normalized)) {
        seen.add(normalized);
      }
    }
  }
  return Array.from(seen);
}

export function splitReportIntoAuditChunks(reportMarkdown: string): ReportAuditChunk[] {
  const rawParts = reportMarkdown
    .split(/\n(?=##\s+)/)
    .map((p) => p.trim())
    .filter(Boolean);

  const nonRefParts = rawParts.filter((part) => {
    const firstLine = part.split('\n')[0] ?? '';
    return !/^##\s+(?:grounded\s+)?(?:reference\s+ledger|references|sources)\b/i.test(firstLine);
  });
  const candidateParts = nonRefParts.length > 0 ? nonRefParts : rawParts;

  const chunks: ReportAuditChunk[] = [];

  for (const part of candidateParts) {
    const firstLine = part.split('\n')[0] ?? '';
    const headingMatch = firstLine.match(/^##\s+(.+)$/);
    const sectionSlug = headingMatch
      ? (validateSafeSlug(headingMatch[1]) ?? 'report')
      : 'executive-summary';

    const partIds = extractCitedEvidenceIds(part);
    if (partIds.length === 0) continue;

    if (part.length <= AUDIT_MAX_CHUNK_CHARS && partIds.length <= AUDIT_MAX_IDS_PER_CHUNK) {
      chunks.push({ sectionSlug, text: part, citedIds: partIds });
      continue;
    }

    const paragraphs = part.split(/\n{2,}/).filter((p) => p.trim().length > 0);
    let currentParas: string[] = [];
    let currentLen = 0;
    let currentIds = new Set<string>();

    const flushCurrent = () => {
      if (currentParas.length === 0) return;
      const chunkText = currentParas.join('\n\n');
      const ids = Array.from(currentIds);
      if (ids.length > 0) {
        if (ids.length <= AUDIT_MAX_IDS_PER_CHUNK) {
          chunks.push({ sectionSlug, text: chunkText, citedIds: ids });
        } else {
          for (let i = 0; i < ids.length; i += AUDIT_MAX_IDS_PER_CHUNK) {
            chunks.push({
              sectionSlug,
              text: chunkText.slice(0, AUDIT_MAX_CHUNK_CHARS),
              citedIds: ids.slice(i, i + AUDIT_MAX_IDS_PER_CHUNK),
            });
          }
        }
      }
      currentParas = [];
      currentLen = 0;
      currentIds = new Set<string>();
    };

    for (const para of paragraphs) {
      const paraIds = extractCitedEvidenceIds(para);
      const mergedIds = new Set(currentIds);
      for (const id of paraIds) mergedIds.add(id);

      const wouldOverflowChars = currentLen > 0 && currentLen + para.length + 2 > AUDIT_MAX_CHUNK_CHARS;
      const wouldOverflowIds = currentIds.size > 0 && mergedIds.size > AUDIT_MAX_IDS_PER_CHUNK;

      if (wouldOverflowChars || wouldOverflowIds) {
        flushCurrent();
      }

      if (para.length > AUDIT_MAX_CHUNK_CHARS) {
        for (let offset = 0; offset < para.length; offset += AUDIT_MAX_CHUNK_CHARS) {
          const slice = para.slice(offset, offset + AUDIT_MAX_CHUNK_CHARS);
          const sliceIds = extractCitedEvidenceIds(slice);
          if (sliceIds.length === 0) continue;
          for (let i = 0; i < sliceIds.length; i += AUDIT_MAX_IDS_PER_CHUNK) {
            chunks.push({
              sectionSlug,
              text: slice,
              citedIds: sliceIds.slice(i, i + AUDIT_MAX_IDS_PER_CHUNK),
            });
          }
        }
      } else {
        currentParas.push(para);
        currentLen += para.length + 2;
        for (const id of paraIds) currentIds.add(id);
      }
    }
    flushCurrent();
  }

  return chunks;
}

export async function runAdversarialCitationAudit(params: {
  session: CouncilSession;
  reportMarkdown: string;
  auditorName: string;
  auditorModel?: string;
  signal: AbortSignal;
  callModel?: (p: ModelGenerationParams) => Promise<ModelGenerationResult>;
}): Promise<{
  checks: CitationCheck[];
  thinkingText?: string;
  durationMs: number;
  usedModel: string;
}> {
  const startedAt = Date.now();
  const { session, reportMarkdown, auditorName, signal } = params;
  const preferredModel = params.auditorModel || FAST_MODEL;
  const callModel = params.callModel ?? callGeminiWithThinkingFallback;
  const citedIds = extractCitedEvidenceIds(reportMarkdown);
  const evidenceMap = new Map(session.evidence.map((e) => [e.id, e]));

  const buildUnauditedChecks = (ids: string[], reason: string, startIdx: number): CitationCheck[] =>
    ids.map((evId, offset) => {
      const ev = evidenceMap.get(evId);
      const secMatch = session.sections.find((s) => s.evidenceIds.includes(evId));
      return {
        id: `cit-${startIdx + offset + 1}`,
        sectionSlug: secMatch?.slug ?? 'report',
        claimText: ev ? `Inline citation referencing ${ev.title}` : `Reference to ${evId}`,
        evidenceId: evId,
        verdict: ev ? 'unaudited' : 'unsupported',
        auditor: auditorName,
        auditorNote: ev
          ? `Audit did not run (${reason}): source [${evId}] exists in ledger (${ev.provider}), but claim was not adversarially verified.`
          : `Citation [${evId}] not found in indexed evidence ledger.`,
        checkedAt: nowIso(),
        boardSeq: session.boardSeq + 1,
      };
    });

  if (citedIds.length === 0) {
    return {
      checks: [],
      durationMs: Date.now() - startedAt,
      usedModel: preferredModel,
    };
  }

  if (signal.aborted) {
    return {
      checks: buildUnauditedChecks(citedIds, 'audit aborted before execution', 0),
      durationMs: Date.now() - startedAt,
      usedModel: preferredModel,
    };
  }

  const chunks = splitReportIntoAuditChunks(reportMarkdown);
  const effectiveChunks: ReportAuditChunk[] =
    chunks.length > 0
      ? chunks
      : Array.from({ length: Math.ceil(citedIds.length / AUDIT_MAX_IDS_PER_CHUNK) }, (_, idx) => ({
          sectionSlug: 'report',
          text: reportMarkdown.slice(0, AUDIT_MAX_CHUNK_CHARS),
          citedIds: citedIds.slice(idx * AUDIT_MAX_IDS_PER_CHUNK, (idx + 1) * AUDIT_MAX_IDS_PER_CHUNK),
        }));

  const allChecks: CitationCheck[] = [];
  const auditedIds = new Set<string>();
  const thinkingParts: string[] = [];
  let lastUsedModel = preferredModel;

  for (let chunkIdx = 0; chunkIdx < effectiveChunks.length; chunkIdx += 1) {
    const chunk = effectiveChunks[chunkIdx];
    if (signal.aborted) {
      const remainingIds = chunk.citedIds.filter((id) => !auditedIds.has(id));
      const fallback = buildUnauditedChecks(remainingIds, 'audit aborted mid-run', allChecks.length);
      allChecks.push(...fallback);
      for (const id of remainingIds) auditedIds.add(id);
      continue;
    }

    const snippetLedger = chunk.citedIds
      .map((id) => {
        const ev = evidenceMap.get(id);
        if (!ev) return `[${id}] MISSING FROM EVIDENCE LEDGER`;
        const excerpt = ev.fullTextExcerpt ? `\nDeep Page Excerpt: ${ev.fullTextExcerpt.slice(0, 600)}` : '';
        return `[${id}] (${ev.provider}) "${ev.title}" (${ev.publishedDate || 'undated'}) — ${ev.url}\nVerbatim Snippet: ${ev.rawSnippet.slice(0, 420)}${excerpt}`;
      })
      .join('\n\n');

    try {
      const auditRes = await callModel({
        model: preferredModel,
        thinkingLevel: 'LOW',
        isSubAgent: true,
        signal,
        systemInstruction:
          'You are the adversarial Bishop Citation Auditor. For EVERY cited [ev-*] reference in the provided report section, extract concrete factual claims and check each claim strictly against the verbatim snippet and deep page excerpt. Mark "verified" ONLY if the retrieved source text explicitly substantiates the numbers, scope, and dates; mark "unsupported" if the claim extrapolates beyond the source or cites a missing ID; mark "contradicted" if the source disagrees.',
        contents: `Report Section (${chunkIdx + 1}/${effectiveChunks.length} · slug=${chunk.sectionSlug}):\n${chunk.text}\n\nIndexed Verbatim Evidence Ledger (${chunk.citedIds.length} cited source(s)):\n${snippetLedger}\n\nReturn structured JSON audit verdicts covering each cited [ev-*] claim in this section.`,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            audits: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  sectionSlug: { type: Type.STRING },
                  claimText: { type: Type.STRING },
                  evidenceId: { type: Type.STRING },
                  verdict: { type: Type.STRING },
                  auditorNote: { type: Type.STRING },
                },
                required: ['sectionSlug', 'claimText', 'evidenceId', 'verdict', 'auditorNote'],
              },
            },
          },
          required: ['audits'],
        },
      });

      lastUsedModel = auditRes.usedModel || lastUsedModel;
      if (auditRes.thinkingText) thinkingParts.push(auditRes.thinkingText);

      if (signal.aborted) {
        const remainingIds = chunk.citedIds.filter((id) => !auditedIds.has(id));
        const fallback = buildUnauditedChecks(remainingIds, 'audit aborted during section check', allChecks.length);
        allChecks.push(...fallback);
        for (const id of remainingIds) auditedIds.add(id);
        continue;
      }

      const parsed = JSON.parse(auditRes.text) as AdversarialAuditResult;
      if (!Array.isArray(parsed.audits) || parsed.audits.length === 0) {
        const uncoveredInChunk = chunk.citedIds.filter((id) => !auditedIds.has(id));
        const fallback = buildUnauditedChecks(
          uncoveredInChunk,
          `auditor returned empty verdicts for section "${chunk.sectionSlug}"`,
          allChecks.length,
        );
        allChecks.push(...fallback);
        for (const id of uncoveredInChunk) auditedIds.add(id);
        continue;
      }

      for (const item of parsed.audits) {
        const normalizedEvId = String(item.evidenceId ?? '').replace(/^\[|\]$/g, '').trim();
        if (!normalizedEvId) continue;
        const evExists = evidenceMap.has(normalizedEvId);
        const rawVerdict = String(item.verdict ?? '').trim().toLowerCase();
        const verdict: CitationVerdict = !evExists
          ? 'unsupported'
          : rawVerdict === 'contradicted' || rawVerdict === 'unsupported' || rawVerdict === 'verified'
            ? (rawVerdict as CitationVerdict)
            : 'unaudited';
        const secMatch = session.sections.find(
          (s) => s.slug === item.sectionSlug || s.slug === chunk.sectionSlug || s.evidenceIds.includes(normalizedEvId),
        );
        allChecks.push({
          id: `cit-${allChecks.length + 1}`,
          sectionSlug: secMatch?.slug ?? (validateSafeSlug(item.sectionSlug) || chunk.sectionSlug || 'report'),
          claimText: String(item.claimText ?? `Citation [${normalizedEvId}]`).slice(0, 220),
          evidenceId: normalizedEvId,
          verdict,
          auditor: auditorName,
          auditorNote:
            verdict === 'unaudited'
              ? `Audit returned unrecognized verdict "${rawVerdict || 'empty'}"; marked unaudited.`
              : String(item.auditorNote ?? '').slice(0, 240),
          checkedAt: nowIso(),
          boardSeq: session.boardSeq + 1,
        });
        auditedIds.add(normalizedEvId);
      }

      const missedInChunk = chunk.citedIds.filter((id) => !auditedIds.has(id));
      if (missedInChunk.length > 0) {
        const fallback = buildUnauditedChecks(
          missedInChunk,
          `auditor omitted citation in section "${chunk.sectionSlug}"`,
          allChecks.length,
        );
        allChecks.push(...fallback);
        for (const id of missedInChunk) auditedIds.add(id);
      }
    } catch (err) {
      if (err instanceof BudgetExceededError) throw err;
      const errMsg = err instanceof Error ? err.message : 'LLM/JSON audit error';
      const uncoveredInChunk = chunk.citedIds.filter((id) => !auditedIds.has(id));
      const fallback = buildUnauditedChecks(
        uncoveredInChunk,
        `audit error on section "${chunk.sectionSlug}": ${errMsg.slice(0, 80)}`,
        allChecks.length,
      );
      allChecks.push(...fallback);
      for (const id of uncoveredInChunk) auditedIds.add(id);
    }
  }

  const globallyUncovered = citedIds.filter((id) => !auditedIds.has(id));
  if (globallyUncovered.length > 0) {
    allChecks.push(
      ...buildUnauditedChecks(
        globallyUncovered,
        'citation was not covered by any audit chunk',
        allChecks.length,
      ),
    );
  }

  return {
    checks: allChecks,
    ...(thinkingParts.length > 0 ? { thinkingText: thinkingParts.join('\n\n') } : {}),
    durationMs: Date.now() - startedAt,
    usedModel: lastUsedModel,
  };
}

interface GapFillCheckOutput {
  needsGapFill: boolean;
  gapSummary: string;
  verificationQueries: string[];
}

async function runDeepReadPool(
  records: EvidenceRecord[],
  signal: AbortSignal,
  maxPages = 16,
  concurrency = 6,
  onPageRead?: (ev: EvidenceRecord) => void,
  budgetMs = 11_500,
): Promise<{ pagesRead: number; imagesFound: number }> {
  const targets = records
    .filter((ev) => ev.url && !ev.fullTextExcerpt && !ev.url.includes('google.com/search'))
    .slice(0, maxPages);
  if (targets.length === 0) return { pagesRead: 0, imagesFound: 0 };

  let pagesRead = 0;
  let imagesFound = 0;

  const budgetCtrl = new AbortController();
  const onParentAbort = () => budgetCtrl.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });
  const deadlineTimer = setTimeout(() => budgetCtrl.abort(), Math.max(2500, budgetMs));

  const directResults = new Map<
    string,
    { fullTextExcerpt?: string; pageWordCount?: number; imageUrl?: string; imageCaption?: string }
  >();
  let tinyResults = new Map<string, { fullTextExcerpt?: string; pageWordCount?: number }>();

  try {
    const tinyFetchPromise = isProviderConfigured('tinyfish')
      ? batchFetchPagesViaTinyFetch(
          targets.map((ev) => ev.url),
          budgetCtrl.signal,
        ).catch(() => new Map<string, { fullTextExcerpt?: string; pageWordCount?: number }>())
      : Promise.resolve(new Map<string, { fullTextExcerpt?: string; pageWordCount?: number }>());

    let cursor = 0;
    const worker = async () => {
      while (cursor < targets.length) {
        if (budgetCtrl.signal.aborted || signal.aborted) return;
        const ev = targets[cursor];
        cursor += 1;
        try {
          const inspection = await deepReadPageAndImages(ev.url, budgetCtrl.signal);
          directResults.set(ev.url, inspection);
        } catch {

        }
      }
    };

    const [fetchedTiny] = await Promise.all([
      tinyFetchPromise,
      Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker())),
    ]);
    tinyResults = fetchedTiny;
  } finally {
    clearTimeout(deadlineTimer);
    signal.removeEventListener('abort', onParentAbort);
  }

  for (const ev of targets) {
    const direct = directResults.get(ev.url);
    const tiny = tinyResults.get(ev.url);
    const bestText =
      (tiny?.fullTextExcerpt?.length ?? 0) >= (direct?.fullTextExcerpt?.length ?? 0)
        ? tiny?.fullTextExcerpt || direct?.fullTextExcerpt
        : direct?.fullTextExcerpt || tiny?.fullTextExcerpt;
    const bestWords =
      (tiny?.fullTextExcerpt?.length ?? 0) >= (direct?.fullTextExcerpt?.length ?? 0)
        ? tiny?.pageWordCount || direct?.pageWordCount
        : direct?.pageWordCount || tiny?.pageWordCount;

    if (bestText) {
      ev.fullTextExcerpt = bestText;
      ev.pageWordCount = bestWords;
      pagesRead += 1;
      onPageRead?.(ev);
    }
    if (direct?.imageUrl) {
      ev.imageUrl = direct.imageUrl;
      ev.imageCaption = direct.imageCaption;
      imagesFound += 1;
    }
  }

  return { pagesRead, imagesFound };
}

interface ScoutGapCritiqueOutput {
  thinkingSummary: string;
  answeredQuestions: string[];
  remainingGaps: string[];
  followUpWebQueries: string[];
  followUpAcademicQuery?: string;
}

async function critiqueScoutTrackGaps(params: {
  scoutMember: CouncilMember;
  branchTitle: string;
  subtopics: string[];
  researchQuestions: string[];
  mainThesis: string;
  evidence: EvidenceRecord[];
  roundNumber: number;
  maxFollowUpQueries: number;
  thinkingLevel: ThinkingLevelOption;
  signal: AbortSignal;
}): Promise<{
  critique: ScoutGapCritiqueOutput;
  usedModel: string;
  durationMs: number;
  thinkingText?: string;
} | null> {
  if (params.signal.aborted) return null;
  const startedAt = Date.now();
  const ctrl = new AbortController();
  const onParentAbort = () => ctrl.abort();
  params.signal.addEventListener('abort', onParentAbort, { once: true });
  const timeout = setTimeout(() => ctrl.abort(), 18_000);

  try {
    const compactSources = params.evidence
      .slice(-10)
      .map((ev) => {
        const academicMeta = ev.doi
          ? ` · DOI:${ev.doi}${ev.citationCount ? ` (${ev.citationCount} cites)` : ''}`
          : '';
        return `[${ev.id}] (${ev.provider}${academicMeta}) "${ev.title}": ${(ev.fullTextExcerpt || ev.rawSnippet).slice(0, 320)}`;
      })
      .join('\n');

    const res = await callGeminiWithThinkingFallback({
      model: params.scoutMember.model,
      thinkingLevel: params.thinkingLevel,
      maxOutputTokens: 900,
      signal: ctrl.signal,
      responseMimeType: 'application/json',
      isSubAgent: true,
      systemInstruction:
        'You are an autonomous Research Scout running an iterative multi-round search loop. Audit your collected evidence against every assigned Research Question. Identify unanswered questions, missing primary empirical metrics, missing peer-reviewed papers, or unexamined counter-evidence. Generate laser-focused next-round queries that do NOT duplicate earlier searches.',
      contents: `Round ${params.roundNumber} Self-Critique\nTrack: ${params.branchTitle}\nSub-topics: ${params.subtopics.join(', ')}\nNorth-Star Thesis: ${params.mainThesis}\n\nAssigned Research Questions:\n${params.researchQuestions.map((q, i) => `Q${i + 1}: ${q}`).join('\n')}\n\nEvidence Retrieved So Far (${params.evidence.length} total):\n${compactSources || '(None yet)'}\n\nReturn strict JSON: {"thinkingSummary":"2 sentences explaining what is covered vs what critical proof/data is still missing","answeredQuestions":["briefly list answered Qs"],"remainingGaps":["specific missing numbers, proofs, counter-evidence, or primary papers"],"followUpWebQueries":["1 to ${params.maxFollowUpQueries} targeted non-overlapping web search queries"],"followUpAcademicQuery":"optional 1 concise keyword-focused scholarly query for OpenAlex/arXiv/PubMed"}.`,
    });

    const parsed = JSON.parse(res.text) as Partial<ScoutGapCritiqueOutput>;
    return {
      critique: {
        thinkingSummary: String(parsed.thinkingSummary ?? 'Evaluated track coverage and identified follow-up leads.').trim(),
        answeredQuestions: Array.isArray(parsed.answeredQuestions)
          ? parsed.answeredQuestions.map(String).filter(Boolean).slice(0, 6)
          : [],
        remainingGaps: Array.isArray(parsed.remainingGaps)
          ? parsed.remainingGaps.map(String).filter(Boolean).slice(0, 4)
          : [],
        followUpWebQueries: Array.isArray(parsed.followUpWebQueries)
          ? parsed.followUpWebQueries.map((q) => String(q).trim()).filter((q) => q.length > 5).slice(0, params.maxFollowUpQueries)
          : [],
        followUpAcademicQuery:
          typeof parsed.followUpAcademicQuery === 'string' && parsed.followUpAcademicQuery.trim().length > 4
            ? parsed.followUpAcademicQuery.trim()
            : undefined,
      },
      usedModel: res.usedModel,
      durationMs: Date.now() - startedAt,
      thinkingText: res.thinkingText,
    };
  } catch (err) {
    if (err instanceof BudgetExceededError) throw err;
    return null;
  } finally {
    clearTimeout(timeout);
    params.signal.removeEventListener('abort', onParentAbort);
  }
}

interface ScoutBriefOutput {
  thinkingSummary: string;
  keyFindings: string[];
  quantitativeMetrics: string[];
  contradictionsOrGaps: string[];
  visualSuggestion: string;
}

async function synthesizeScoutTrackBrief(params: {
  scoutMember: CouncilMember;
  branchTitle: string;
  subtopics: string[];
  researchQuestions?: string[];
  mainThesis: string;
  evidence: EvidenceRecord[];
  thinkingLevel?: ThinkingLevelOption;
  signal: AbortSignal;
}): Promise<{ brief: ScoutBriefOutput; usedModel: string; durationMs: number; thinkingText?: string } | null> {
  if (params.evidence.length === 0) return null;
  const startedAt = Date.now();
  const scoutCtrl = new AbortController();
  const onParentAbort = () => scoutCtrl.abort();
  params.signal.addEventListener('abort', onParentAbort, { once: true });
  const timeout = setTimeout(() => scoutCtrl.abort(), 24_000);

  try {
    const compactSources = params.evidence
      .slice(0, 14)
      .map((ev) => {
        const scholarTag = ev.doi
          ? ` · DOI:${ev.doi}${ev.citationCount ? ` · ${ev.citationCount} cites` : ''}${ev.citationHop ? ` · ${ev.citationRelation}` : ''}`
          : '';
        return `[${ev.id}] (${ev.provider}${scholarTag}) "${ev.title}" (${extractHostname(ev.url)}${ev.publishedDate ? `, ${ev.publishedDate}` : ''}): ${(ev.fullTextExcerpt || ev.rawSnippet).slice(0, 440)}`;
      })
      .join('\n');

    const questionsLine =
      params.researchQuestions && params.researchQuestions.length > 0
        ? `\nAssigned Research Questions:\n${params.researchQuestions.map((q, i) => `Q${i + 1}: ${q}`).join('\n')}`
        : '';

    const res = await callGeminiWithThinkingFallback({
      model: params.scoutMember.model,
      thinkingLevel: params.thinkingLevel ?? 'LOW',
      maxOutputTokens: 1600,
      signal: scoutCtrl.signal,
      responseMimeType: 'application/json',
      isSubAgent: true,
      systemInstruction:
        'You are a specialist Research Scout sub-agent reporting directly to the Council Coordinator and Specialist Chapter Authors. Act as a high-density evidence compressor: distill ONLY verified facts, mathematical/empirical metrics, primary peer-reviewed paper findings, and source contradictions from your retrieved evidence into a crisp JSON dossier. Cite exact [ev-N] IDs inside every finding and metric. Never invent numbers or equations.',
      contents: `Track: ${params.branchTitle}\nSub-topics: ${params.subtopics.join(', ')}${questionsLine}\nNorth-Star Thesis: ${params.mainThesis}\n\nRetrieved Sources (${params.evidence.length} total):\n${compactSources}\n\nReturn strict JSON: {"thinkingSummary": "2 sentences", "keyFindings": ["4-7 sharp evidence-backed findings answering the research questions with [ev-N]"], "quantitativeMetrics": ["3-6 concrete metrics/equations/benchmarks with units, years, and [ev-N]"], "contradictionsOrGaps": ["1-3 divergences across papers/sources or methodological caveats with [ev-N]"], "visualSuggestion": "1 concise chart, architecture graph, or mathematical plot idea grounded in these exact numbers"}.`,
    });

    const parsed = JSON.parse(res.text) as Partial<ScoutBriefOutput>;
    return {
      brief: {
        thinkingSummary: String(parsed.thinkingSummary ?? 'Synthesized retrieved track sources.').trim(),
        keyFindings: Array.isArray(parsed.keyFindings)
          ? parsed.keyFindings.map(String).filter(Boolean).slice(0, 7)
          : [],
        quantitativeMetrics: Array.isArray(parsed.quantitativeMetrics)
          ? parsed.quantitativeMetrics.map(String).filter(Boolean).slice(0, 6)
          : [],
        contradictionsOrGaps: Array.isArray(parsed.contradictionsOrGaps)
          ? parsed.contradictionsOrGaps.map(String).filter(Boolean).slice(0, 4)
          : [],
        visualSuggestion: String(parsed.visualSuggestion ?? '').trim(),
      },
      usedModel: res.usedModel,
      durationMs: Date.now() - startedAt,
      thinkingText: res.thinkingText,
    };
  } catch (err) {
    if (err instanceof BudgetExceededError) throw err;
    return null;
  } finally {
    clearTimeout(timeout);
    params.signal.removeEventListener('abort', onParentAbort);
  }
}

async function draftSpecialistChapter(params: {
  chapterNumber: number;
  authorMember: CouncilMember;
  branchTitle: string;
  subtopics: string[];
  researchQuestions: string[];
  mainThesis: string;
  reportTitle: string;
  scoutBriefMarkdown: string;
  evidence: EvidenceRecord[];
  visualBlueprintPrompt?: string;
  visualSchemaGuide: string;
  targetWordsMin: number;
  targetWordsMax: number;
  thinkingLevel: ThinkingLevelOption;
  signal: AbortSignal;
}): Promise<{
  markdown: string;
  usedModel: string;
  durationMs: number;
  thinkingText?: string;
  truncated?: boolean;
} | null> {
  if (params.signal.aborted) return null;
  const startedAt = Date.now();
  const chapterNumStr = String(params.chapterNumber + 1).padStart(2, '0');

  const evidenceBlock = params.evidence
    .slice(0, 22)
    .map((ev) => {
      const deepPart = ev.fullTextExcerpt
        ? `\nFull-Page Excerpt: ${ev.fullTextExcerpt.slice(0, 750)}`
        : '';
      const imgPart = ev.imageUrl
        ? `\nVerified Source Image URL: ${ev.imageUrl} (Caption: ${ev.imageCaption || ev.title})`
        : '';
      const academicLine = ev.doi || ev.authors?.length
        ? `\nScholarly Metadata: ${ev.authors?.slice(0, 4).join(', ') || 'Authors listed'}${ev.publicationYear ? ` (${ev.publicationYear})` : ''}${ev.venue ? ` · ${ev.venue}` : ''}${typeof ev.citationCount === 'number' ? ` · ${ev.citationCount} citations` : ''}${ev.doi ? ` · DOI: ${ev.doi}` : ''}${ev.citationHop ? ` · Citation-Graph Hop ${ev.citationHop} (${ev.citationRelation})` : ''}`
        : '';
      const providerTag = ev.provider === 'vault_rag' ? 'KNOWLEDGE VAULT PRIMARY DOC' : ev.provider;
      return `[${ev.id}] (${providerTag}${ev.publishedDate ? ` · ${ev.publishedDate}` : ''}) "${ev.title}" — ${ev.url}${academicLine}\nSnippet: ${ev.rawSnippet.slice(0, 420)}${deepPart}${imgPart}`;
    })
    .join('\n\n');

  const questionsBlock = params.researchQuestions
    .map((q, idx) => `${idx + 1}. ${q}`)
    .join('\n');

  try {
    const res = await callWithBoundedContinuation({
      model: params.authorMember.model,
      thinkingLevel: params.thinkingLevel,
      maxOutputTokens: 4200,
      signal: params.signal,
      isSubAgent: true,
      systemInstruction: `You are a Specialist Research Author drafting **Chapter ${chapterNumStr}** of a flagship institutional research monograph ("${params.reportTitle}") at Nature / Brookings / McKinsey / IEEE editorial standard.
Target chapter length: **${params.targetWordsMin.toLocaleString()}–${params.targetWordsMax.toLocaleString()} words** — dense, quantitative, scientifically rigorous.
Strict Chapter Rules:
1. Start directly with \`## ${chapterNumStr}. ${params.branchTitle}\` (DO NOT output an H1 title or a Reference Ledger).
2. Break the chapter into crisp \`###\` subsections answering EVERY assigned Research Question with primary empirical metrics, peer-reviewed paper details (authors, years, citation impact, DOIs), and an explicit **Evidence Reconciliation** paragraph whenever sources disagree (never smooth over contradictions).
3. For scientific, mathematical, or chemistry equations: ALWAYS place display equations on their own block lines wrapped in \`$$...$$\` using standard KaTeX LaTeX (e.g., \`$$\\mathrm{Li_2S + H_2O \\rightarrow 2\\,LiOH + H_2S\\uparrow}$$\`; prefer \`\\mathrm{...}\` over \`\\ce{...}\`, NEVER put unescaped \`$\` or Markdown bold inside math), and inline math in \`$...$\`.
4. Include **at least 1 aligned GitHub-Flavored Markdown comparison table** with explicit units, years, and inline \`[ev-N]\` citations.
5. ${params.visualBlueprintPrompt ? `Emit **1 grounded \`\`\`council-visual JSON block** following the Chapter Visual Blueprint below populated strictly with retrieved figures (NEVER emit \`\`\`mermaid, NEVER fabricate data).` : 'Focus on dense analytical prose and structured Markdown tables; omit visual blocks unless directly supported.'}
6. Cite every verifiable fact inline strictly as \`[ev-N]\` matching ONLY the provided Chapter Evidence Ledger.
7. NEVER use generic AI filler ("In conclusion", "delve into", "it is worth noting", "tapestry", "landscape") or leak agent meta-chatter. Output ONLY clean Markdown.
${params.visualBlueprintPrompt ? params.visualSchemaGuide : ''}`,
      contents: `North-Star Thesis: ${params.mainThesis}
Chapter Track: ${params.branchTitle}
Sub-topics: ${params.subtopics.join(' · ')}

Research Questions This Chapter MUST Answer Thoroughly:
${questionsBlock}

Scout Analytical Dossier:
${params.scoutBriefMarkdown || '(Use primary evidence below)'}
${params.visualBlueprintPrompt ? `\nChapter Visual Blueprint:\n${params.visualBlueprintPrompt}` : ''}

Chapter Evidence Ledger (${params.evidence.length} sources — cite inline strictly as [ev-N]):
${evidenceBlock}`,
    });

    return {
      markdown: res.text.replace(/^```(?:markdown|md)?\s*\n/i, '').replace(/\n```\s*$/i, '').trim(),
      usedModel: res.usedModel,
      durationMs: Date.now() - startedAt,
      thinkingText: res.thinkingText,
      truncated: res.truncated,
    };
  } catch {
    return null;
  }
}

async function executeChatResearchPipeline(
  session: CouncilSession,
  userPrompt: string,
  assistantMsgId: string,
  model: string,
  thinkingLevel: ThinkingLevelOption,
  researchMode: ResearchMode,
  isFollowUp: boolean,
  controller: AbortController,
  scopedDocIds?: string[],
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
    broadcastSession(session, { immediate: immediateSave || isTerminal });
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

  const selectedProvider = getProviderFromModelId(model);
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
    isNonGeminiModelId(model) && !isLlmProviderConfigured('gemini') ? model : FAST_MODEL;

  try {
    const runStartMs = Date.now();
    const activePool = getActiveParallelPool(session.providerPolicy);
    const providersUsedSet = new Set<ResearchProviderId>();
    let totalDeepPagesRead = 0;
    let totalImagesFound = 0;
    let gapFillRuns = 0;
    let scoutBriefsCount = 0;
    let academicPapersIndexed = 0;
    let citationGraphExpanded = 0;
    let scoutRoundsCompleted = 0;
    let chaptersDrafted = 0;
    let remediationApplied = false;

    const academicEngines = selectAcademicEnginesForQuery(userPrompt, researchMode);

    if (coordinator) coordinator.state = 'working';
    const planThinking = calibrateThinkingForMode(researchMode, thinkingLevel, 'plan');
    const planAct = recordLiveActivity(session, {
      agentName: 'coordinator',
      role: 'coordinator',
      model,
      kind: 'thinking',
      status: 'running',
      title: `Structuring ${modeProfile.maxTracks} research tracks & thesis`,
      detail: `Planning ${modeProfile.label} investigation across web [${activePool.join(', ')}] + academic [${academicEngines.join(', ')}].`,
    });
    logMonitor(
      `Phase 1 (${modeProfile.label}): Coordinator planning ${modeProfile.maxTracks} tracks × ${modeProfile.questionsPerTrack} questions with ${model} (${planThinking}). Engines: web [${activePool.join(', ')}] + academic [${academicEngines.join(', ')}].`,
    );
    setStage(
      'planning',
      `${modeProfile.label} mode (${modeProfile.estimatedTurnaround}) · Council Chair decomposing brief into ${modeProfile.maxTracks} sub-topics & ${modeProfile.maxTracks * modeProfile.questionsPerTrack} research questions...`,
    );

    const existingReportContext =
      isFollowUp && session.report.markdown
        ? `\nExisting Report Context (preserve coherence with the core publication and expand/update as requested):\n${session.report.markdown.slice(0, 3400)}`
        : '';

    const trackCountInstruction =
      researchMode === 'fast'
        ? `Decompose the user request into exactly ${modeProfile.maxTracks} crisp, disjoint high-signal sub-topic tracks. Each track MUST specify: (a) ${modeProfile.questionsPerTrack} concrete, falsifiable \`researchQuestions\` that scouts must answer, (b) ${modeProfile.queriesPerTrack} precision web \`searchQueries\`, and (c) ${modeProfile.academicQueriesPerTrack} concise scholarly keyword \`academicQueries\` for OpenAlex/arXiv/PubMed/Crossref.`
        : `Decompose the user request into 4 to ${modeProfile.maxTracks} sharply scoped, disjoint deep-research tracks suitable for a multi-chapter scientific/analytical monograph. Each track MUST specify: (a) ${modeProfile.questionsPerTrack} concrete, falsifiable \`researchQuestions\` (covering quantitative benchmarks, theoretical/mathematical mechanics, empirical comparisons, and failure modes/counter-evidence), (b) ${modeProfile.queriesPerTrack} distinct precision web \`searchQueries\`, and (c) ${modeProfile.academicQueriesPerTrack} clean scholarly \`academicQueries\` optimized for OpenAlex, arXiv, PubMed, and Crossref.`;

    const cleanResearchPrompt = stripModelDirectivesFromPrompt(userPrompt) || userPrompt;
    const planJsonTemplate = [
      'Return ONLY a single valid JSON object with EXACT top-level keys:',
      '{',
      '  "reportTitle": "3-8 word clean publication title",',
      '  "mainThesis": "single unifying thesis sentence",',
      '  "thinkingSummary": "2-3 sentence decomposition strategy",',
      '  "branches": [',
      '    {',
      '      "slug": "short-kebab-slug",',
      '      "topic": "Track / chapter title",',
      '      "subtopics": ["subtopic 1", "subtopic 2"],',
      '      "researchQuestions": ["concrete question 1", "concrete question 2"],',
      '      "searchQueries": ["precision web query 1", "precision web query 2"],',
      '      "academicQueries": ["clean scholarly keyword query"]',
      '    }',
      '  ]',
      '}',
      `The "branches" array MUST contain ${researchMode === 'fast' ? modeProfile.maxTracks : `between 3 and ${modeProfile.maxTracks}`} non-empty objects.`,
    ].join('\n');

    const [planRes, vaultEvidencePreload] = await Promise.all([
      callGeminiWithThinkingFallback({
        model,
        thinkingLevel: planThinking,
        systemInstruction: `You are the Council Chair (King) of an elite scientific & institutional deep-research laboratory running in ${modeProfile.label.toUpperCase()} mode (${modeProfile.scoutRounds}-round iterative scout architecture). ${trackCountInstruction} CRITICAL TITLE RULE: \`reportTitle\` MUST be a concise, clean, publication-grade 3–8 word editorial title naming the core subject (e.g. "Solid-State EV Battery Manufacturing Readiness (2026)"). NEVER echo conversational filler, commands, model instructions, or the raw prompt. Anchor every track to ONE \`mainThesis\`. Today is ${formatCurrentUtcDate()}.`,
        contents: `User Request: ${cleanResearchPrompt}${existingReportContext}\n\n${planJsonTemplate}`,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            reportTitle: {
              type: Type.STRING,
              description: 'Clean 3–8 word publication-grade editorial title naming the research subject (never raw prompt wording).',
            },
            mainThesis: {
              type: Type.STRING,
              description: 'Single unifying north-star thesis anchoring all topics, research questions, and chapters.',
            },
            thinkingSummary: {
              type: Type.STRING,
              description: '2-3 sentence summary of your decomposition strategy, core questions, quantitative benchmarks sought, and how sub-topics reinforce the thesis.',
            },
            branches: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  slug: { type: Type.STRING, description: 'Short kebab-case branch slug (e.g. grid-queues)' },
                  topic: { type: Type.STRING, description: 'Primary sub-topic / chapter title' },
                  subtopics: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: '2-4 specific sub-topics or metrics to investigate under this branch',
                  },
                  researchQuestions: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: '2-4 explicit, concrete research questions that the track scout must investigate and answer with evidence',
                  },
                  searchQueries: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: '2-3 sharp, non-redundant web search queries (quantitative data, architecture/mechanics, counter-evidence/2026 update)',
                  },
                  academicQueries: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: '1-2 concise keyword-rich scholarly queries for OpenAlex, arXiv, PubMed, or Crossref (no punctuation noise)',
                  },
                  providerHint: {
                    type: Type.STRING,
                    description: 'Optional preferred provider: google_search, tavily, perplexity, xai, tinyfish, brave, exa, firecrawl, openalex, arxiv, pubmed, or crossref',
                  },
                },
                required: ['slug', 'topic', 'subtopics', 'researchQuestions', 'searchQueries'],
              },
            },
          },
          required: ['reportTitle', 'mainThesis', 'thinkingSummary', 'branches'],
        },
      }),
      retrieveVaultEvidenceForCouncil(
        session.id,
        [userPrompt],
        session.evidence.length + 1,
        12,
        scopedDocIds && scopedDocIds.length > 0 ? scopedDocIds : sessionScopedDocIdsMap.get(session.id),
      ).catch(() => [] as EvidenceRecord[]),
    ]);

    if (signal.aborted) {
      handleStopped();
      return;
    }

    let vaultInjectedCount = 0;
    const existingVaultChunkIds = new Set(
      session.evidence.map((e) => e.vaultChunkId).filter((id): id is string => Boolean(id)),
    );
    for (const vRec of vaultEvidencePreload) {
      if (vRec.vaultChunkId && existingVaultChunkIds.has(vRec.vaultChunkId)) continue;
      if (vRec.vaultChunkId) existingVaultChunkIds.add(vRec.vaultChunkId);
      const assignedId = `ev-${session.evidence.length + 1}`;
      session.evidence.push({ ...vRec, id: assignedId });
      vaultInjectedCount += 1;
    }
    if (vaultInjectedCount > 0) {
      logMonitor(
        `Knowledge Vault RAG grounded ${vaultInjectedCount} primary document passage(s) from uploaded workspace reports.`,
      );
    }

    const plan = parseAndEnsureResearchPlan(
      planRes.text,
      cleanResearchPrompt,
      modeProfile.maxTracks,
      modeProfile.questionsPerTrack,
    );

    const validBranches = plan.branches.slice(0, modeProfile.maxTracks);
    const polishedTitle =
      plan.reportTitle?.trim() && plan.reportTitle.trim().length >= 4
        ? plan.reportTitle.trim().replace(/^["']|["']$/g, '').slice(0, 100)
        : deriveCleanTopicTitle(userPrompt);

    if (!isFollowUp) {
      session.title = polishedTitle;
      session.report.title = polishedTitle;
    }

    const runSuffix = Date.now().toString(36).slice(-2);
    const topicBranches: ResearchTopicBranch[] = validBranches.map((b, i) => {
      const safeSlug = validateSafeSlug(b.slug)?.slice(0, 14) ?? `track-${i + 1}`;
      const scoutSlug = `scout-${safeSlug}-${runSuffix}`;
      const questions =
        Array.isArray(b.researchQuestions) && b.researchQuestions.length > 0
          ? b.researchQuestions.map((q) => q.trim()).filter(Boolean).slice(0, modeProfile.questionsPerTrack)
          : (b.subtopics ?? []).slice(0, modeProfile.questionsPerTrack).map((st) => `What verified evidence explains ${st} within ${b.topic}?`);
      return {
        id: `branch-${i + 1}`,
        topic: b.topic,
        subtopics: (b.subtopics ?? []).slice(0, 4),
        researchQuestions: questions,
        assignedScout: scoutSlug,
        providerHint: ALL_RESEARCH_PROVIDERS.includes(String(b.providerHint ?? '') as ResearchProviderId)
          ? (b.providerHint as ResearchProviderId)
          : undefined,
        roundsCompleted: 0,
        totalRounds: modeProfile.scoutRounds,
        status: 'planned',
      };
    });

    const totalPlannedQuestions = topicBranches.reduce(
      (sum, tb) => sum + (tb.researchQuestions?.length ?? 0),
      0,
    );

    if (assistantMsg) {
      assistantMsg.thinkingSummary = plan.thinkingSummary;
      assistantMsg.topicPlan = {
        mainThesis: plan.mainThesis,
        branches: topicBranches,
      };
    }

    const liveCatalog = await refreshLiveModelCatalog();
    const exhaustedIds = liveCatalog.models
      .filter((m) => isGeminiModelExhausted(m.id))
      .map((m) => m.id);

    const existingAuthor = session.members.find((m) => m.role === 'author' && m.state !== 'killed');
    const existingAuditor = session.members.find((m) => m.role === 'auditor' && m.state !== 'killed');
    const plannedAuthorName = existingAuthor?.name ?? 'author-chief';
    const plannedAuditorName = existingAuditor?.name ?? 'auditor-chief';

    const useChapterAuthors = modeProfile.useParallelChapterAuthors && !isFollowUp && validBranches.length >= 2;
    const chapterAuthorSpecList = useChapterAuthors
      ? validBranches.map((branch, idx) => ({
          branchId: topicBranches[idx].id,
          name: `author-ch${idx + 1}-${runSuffix}`,
          role: 'author' as const,
          title: `Ch.${idx + 2} Author · ${branch.topic.slice(0, 24)}`,
        }))
      : [];

    const allocationPlan: SubAgentAllocationPlan = allocateSubAgentModels({
      catalog: liveCatalog.models,
      geminiConfigured: liveCatalog.geminiConfigured,
      subqConfigured: liveCatalog.subqConfigured,
      coarenaConfigured: liveCatalog.coarenaConfigured,
      crowllmConfigured: liveCatalog.crowllmConfigured,
      preferredCoordinatorModel: model,
      exhaustedModelIds: exhaustedIds,
      modelPolicy: session.modelPolicy,
      subAgents: [
        { name: 'coordinator', role: 'coordinator', title: 'Council Chair' },
        ...validBranches.map((branch, idx) => ({
          name: topicBranches[idx].assignedScout,
          role: 'scout' as const,
          title: `${branch.topic.slice(0, 32)} Scout`,
        })),
        ...chapterAuthorSpecList.map((ch) => ({
          name: ch.name,
          role: ch.role,
          title: ch.title,
        })),
        { name: plannedAuthorName, role: 'author', title: existingAuthor?.title ?? 'Chief Synthesis Author' },
        { name: plannedAuditorName, role: 'auditor', title: existingAuditor?.title ?? 'Citation Auditor' },
        ...(monitor ? [{ name: monitor.name, role: 'monitor' as const, title: monitor.title }] : []),
        ...session.members
          .filter((m) => isNarratorName(m.name) && m.state !== 'killed')
          .map((m) => ({ name: m.name, role: 'narrator' as const, title: m.title })),
      ],
    });

    const assignmentByAgent = new Map(
      allocationPlan.assignmentList.map((a) => [a.agentName, a]),
    );
    const modelNameById = new Map(
      liveCatalog.models.map((m) => [m.id, m.shortLabel || m.label]),
    );

    if (coordinator) {
      const coordAlloc = assignmentByAgent.get('coordinator');
      if (coordAlloc) {
        coordinator.model = coordAlloc.model;
        coordinator.modelRationale = coordAlloc.rationale;
      }
      const questionsBreakdown = topicBranches
        .map(
          (tb, i) =>
            `Track ${i + 1} (${tb.topic}): ${(tb.researchQuestions ?? []).map((q, qi) => `Q${qi + 1}: ${q}`).join(' | ')}`,
        )
        .join('\n');
      appendConversation(coordinator, {
        role: 'assistant',
        kind: 'thinking',
        title: `Decomposed into ${topicBranches.length} sub-topics & ${totalPlannedQuestions} research questions`,
        model: planRes.usedModel,
        durationMs: planRes.durationMs,
        thinkingText: `${planRes.thinkingText || plan.thinkingSummary}\n\n${questionsBreakdown}`,
        text: `Title: "${polishedTitle}". Mapped ${topicBranches.length} tracks (${totalPlannedQuestions} questions) across web [${activePool.join(', ')}] + academic [${academicEngines.join(', ')}].`,
      });
      appendConversation(coordinator, {
        role: 'assistant',
        kind: 'model_selection',
        title: `Assigned models from configured API pool (${allocationPlan.availablePool.length} callable)`,
        model: coordinator.model,
        text: allocationPlan.summary,
        modelPool: allocationPlan.availablePool.map((m) => ({
          id: m.id,
          shortLabel: m.shortLabel,
          provider: m.provider,
          tier: m.tier,
        })),
        modelAssignments: allocationPlan.assignmentList.map((a) => ({
          agentName: a.agentName,
          role: a.role,
          model: a.model,
          shortLabel: a.shortLabel,
          provider: a.provider,
          rationale: a.rationale,
        })),
      });
      coordinator.state = 'waiting';
    }

    postBoardInternal(
      session,
      'coordinator',
      `Research plan locked for "${polishedTitle}" (${topicBranches.length} tracks · ${totalPlannedQuestions} research questions · ${modeProfile.scoutRounds} scout rounds · academic DBs: ${academicEngines.join(', ')}). Thesis: ${plan.mainThesis}`,
      'main',
      { skipWake: true },
    );
    updateLiveActivity(session, planAct.id, {
      status: 'done',
      model: planRes.usedModel,
      title: `Planned ${topicBranches.length} tracks (${totalPlannedQuestions} research questions)`,
      thoughtText: planRes.thinkingText || plan.thinkingSummary,
      durationMs: planRes.durationMs,
    });

    const scoutByBranchId = new Map<string, CouncilMember>();
    const branchCollectedIds = new Map<string, string[]>();
    const referencedWorkIdsByEvId = new Map<string, string[]>();
    const round1Tasks: ParallelBatchTask[] = [];
    const allowedProviders = new Set<ResearchProviderId>(ALL_RESEARCH_PROVIDERS);

    validBranches.forEach((branch, idx) => {
      const tb = topicBranches[idx];
      tb.status = 'researching';
      branchCollectedIds.set(tb.id, []);

      const scoutAlloc = assignmentByAgent.get(tb.assignedScout);
      const scoutModel = scoutAlloc?.model || planRes.usedModel;
      const webQueries = (branch.searchQueries ?? [branch.topic]).slice(0, modeProfile.queriesPerTrack);
      const academicQueries = (
        branch.academicQueries && branch.academicQueries.length > 0
          ? branch.academicQueries
          : [branch.topic, ...(branch.subtopics ?? []).slice(0, 1)]
      ).slice(0, modeProfile.academicQueriesPerTrack);

      const created = addPieceToCouncil(session, {
        name: tb.assignedScout,
        role: 'scout',
        title: `${branch.topic.slice(0, 32)} Scout`,
        brief: `Investigate "${branch.topic}" across ${modeProfile.scoutRounds} iterative rounds answering: ${(tb.researchQuestions ?? []).join(' | ')}. Anchor to thesis: "${plan.mainThesis}".`,
        model: scoutModel,
        modelRationale: scoutAlloc?.rationale,
        parentAgent: 'coordinator',
        channels: ['sources'],
        addedBy: 'coordinator',
        skipWake: true,
      });
      const scoutMember = created[0];
      scoutMember.state = 'working';
      scoutByBranchId.set(tb.id, scoutMember);

      recordLiveActivity(session, {
        agentName: 'coordinator',
        role: 'coordinator',
        model: coordinator?.model || planRes.usedModel,
        kind: 'delegation',
        status: 'done',
        title: `Delegated "${branch.topic}" to ${scoutMember.name}`,
        detail: `${webQueries.length} web + ${academicQueries.length} academic queries covering: ${(tb.researchQuestions ?? []).slice(0, 2).join(' · ')}`,
        targetAgent: scoutMember.name,
      });

      appendConversation(scoutMember, {
        role: 'assistant',
        kind: 'thinking',
        title: `Round 1/${modeProfile.scoutRounds} · Planning web + academic retrieval`,
        model: scoutModel,
        thinkingText: `Assigned by coordinator (${modeProfile.label} mode) using ${modelNameById.get(scoutModel) || scoutModel}.\nResearch Questions:\n${(tb.researchQuestions ?? []).map((q, qi) => `Q${qi + 1}: ${q}`).join('\n')}\nWeb Queries: ${webQueries.join('; ')}\nAcademic Queries (${academicEngines.join(', ')}): ${academicQueries.join('; ')}`,
        text: `Launching Round 1/${modeProfile.scoutRounds}: ${webQueries.length} web + ${academicQueries.length} academic database queries for "${branch.topic}".`,
      });

      webQueries.forEach((q, qIdx) => {
        const preferred =
          branch.providerHint &&
          allowedProviders.has(branch.providerHint as ResearchProviderId) &&
          !isAcademicProvider(branch.providerHint)
            ? (branch.providerHint as ResearchProviderId)
            : undefined;
        round1Tasks.push({
          id: `${tb.id}-r1-w${qIdx + 1}`,
          query: q,
          branchId: tb.id,
          assignedScout: scoutMember.name,
          preferredProvider: preferred,
          maxResults: modeProfile.maxResultsPerQuery,
        });
      });

      academicQueries.forEach((aq, aIdx) => {
        const engine = academicEngines[(idx + aIdx) % academicEngines.length];
        round1Tasks.push({
          id: `${tb.id}-r1-a${aIdx + 1}`,
          query: aq,
          branchId: tb.id,
          assignedScout: scoutMember.name,
          preferredProvider: engine,
          maxResults: Math.min(6, modeProfile.maxResultsPerQuery),
        });
      });
    });

    const scoutMentions = topicBranches.map((tb) => `@${tb.assignedScout}`).join(' ');
    if (scoutMentions) {
      postBoardInternal(
        session,
        'coordinator',
        `${scoutMentions} Dispatched Round 1/${modeProfile.scoutRounds} (${round1Tasks.length} parallel web + academic queries across [${[...activePool, ...academicEngines].join(', ')}]${vaultInjectedCount > 0 ? ` + ${vaultInjectedCount} Knowledge Vault passages` : ''}).`,
        'main',
        { skipWake: true },
      );
    }

    const seenUrls = new Set(session.evidence.map((e) => e.url.toLowerCase()).filter(Boolean));
    const seenDois = new Set(session.evidence.map((e) => e.doi?.toLowerCase()).filter((d): d is string => Boolean(d)));
    const newlyAddedEvidence: EvidenceRecord[] = [];
    let lastProgressBroadcast = Date.now();

    const ingestOutcomes = (outcomes: Awaited<ReturnType<typeof executeParallelResearchBatch>>) => {
      for (const outcome of outcomes) {
        const scoutMember = outcome.task.branchId
          ? scoutByBranchId.get(outcome.task.branchId)
          : coordinator;

        if (!outcome.result) {
          if (scoutMember && outcome.error) {
            appendConversation(scoutMember, {
              role: 'system',
              kind: 'error',
              title: 'Search warning',
              searchQuery: outcome.task.query,
              text: `Search warning for "${outcome.task.query}": ${outcome.error}`,
            });
          }
          continue;
        }

        const searchRes = outcome.result;
        providersUsedSet.add(searchRes.usedProvider);
        let addedForQuery = 0;
        const queryResultsForTurn: Array<{
          title: string;
          url: string;
          domain: string;
          snippet?: string;
          evidenceId?: string;
        }> = [];

        for (const item of searchRes.results) {
          if (item.isRetracted) continue;
          const normUrl = item.url.trim().toLowerCase();
          const normDoi = item.doi?.trim().toLowerCase();
          if (normUrl && seenUrls.has(normUrl)) continue;
          if (normDoi && seenDois.has(normDoi)) continue;
          if (normUrl) seenUrls.add(normUrl);
          if (normDoi) seenDois.add(normDoi);

          const evId = `ev-${session.evidence.length + 1}`;
          const isScholarly = isAcademicProvider(searchRes.usedProvider) || Boolean(normDoi || item.arxivId || item.pmid);
          const record: EvidenceRecord = {
            id: evId,
            provider: searchRes.usedProvider,
            requestedProvider: searchRes.requestedProvider,
            fallbackUsed: searchRes.fallbackUsed,
            query: outcome.task.query,
            url: item.url,
            title: item.title,
            rawSnippet: item.snippet,
            extractedFacts: item.facts,
            retrievedBy: outcome.task.assignedScout || 'coordinator',
            retrievedAt: nowIso(),
            publishedDate: item.publishedDate,
            doi: normDoi,
            authors: item.authors,
            venue: item.venue,
            publicationYear: item.publicationYear,
            citationCount: item.citationCount,
            openAlexId: item.openAlexId,
            arxivId: item.arxivId,
            pmid: item.pmid,
            isOpenAccess: item.isOpenAccess,
            isRetracted: item.isRetracted,
            citationHop: isScholarly ? 0 : undefined,
            citationRelation: isScholarly ? 'seed' : undefined,
          };
          if (item.referencedWorkIds && item.referencedWorkIds.length > 0) {
            referencedWorkIdsByEvId.set(evId, item.referencedWorkIds);
          }
          if (isScholarly) academicPapersIndexed += 1;

          session.evidence.push(record);
          newlyAddedEvidence.push(record);
          if (outcome.task.branchId) {
            branchCollectedIds.get(outcome.task.branchId)?.push(evId);
          }
          queryResultsForTurn.push({
            title: item.title,
            url: item.url,
            domain: extractHostname(item.url),
            snippet: item.snippet.slice(0, 220),
            evidenceId: evId,
          });
          addedForQuery += 1;
        }

        if (scoutMember) {
          appendConversation(scoutMember, {
            role: 'tool',
            kind: 'search',
            title: `Searched "${outcome.task.query}"`,
            model: scoutMember.model,
            toolName: isAcademicProvider(searchRes.usedProvider) ? 'academic_search' : 'research_search',
            toolArgs: { query: outcome.task.query, provider: searchRes.usedProvider },
            searchQuery: outcome.task.query,
            searchProvider: searchRes.usedProvider,
            durationMs: searchRes.latencyMs,
            searchResults: queryResultsForTurn,
            text: `Indexed ${addedForQuery} unique ${isAcademicProvider(searchRes.usedProvider) ? 'scholarly paper' : 'source'}${addedForQuery === 1 ? '' : 's'} via ${searchRes.usedProvider} (${searchRes.latencyMs}ms).`,
          });
          if (queryResultsForTurn.length > 0) {
            recordLiveActivity(session, {
              agentName: scoutMember.name,
              role: scoutMember.role,
              model: scoutMember.model,
              kind: 'search',
              status: 'done',
              title: `Searched "${outcome.task.query.slice(0, 72)}"`,
              searchQuery: outcome.task.query,
              provider: searchRes.usedProvider,
              sources: queryResultsForTurn.slice(0, 5).map((r) => ({
                title: r.title,
                url: r.url,
                domain: r.domain,
              })),
              citationCount: queryResultsForTurn.length,
              durationMs: searchRes.latencyMs,
            });
          }
        }
      }
    };

    const ingestedOutcomeIds = new Set<string>();
    const safeIngestOutcomes = (outcomes: Awaited<ReturnType<typeof executeParallelResearchBatch>>) => {
      const fresh = outcomes.filter((o) => {
        if (!o || ingestedOutcomeIds.has(o.task.id)) return false;
        ingestedOutcomeIds.add(o.task.id);
        return true;
      });
      if (fresh.length > 0) ingestOutcomes(fresh);
    };

    const runDeepReadWave = async (
      candidates: EvidenceRecord[],
      maxPages: number,
      budgetMs: number,
      waveLabel: string,
    ) => {
      const pagesReadByAgent = new Map<string, EvidenceRecord[]>();
      const stats = await runDeepReadPool(
        candidates,
        signal,
        maxPages,
        6,
        (ev) => {
          const owner = ev.retrievedBy || 'coordinator';
          const bucket = pagesReadByAgent.get(owner) ?? [];
          bucket.push(ev);
          pagesReadByAgent.set(owner, bucket);
        },
        budgetMs,
      );
      totalDeepPagesRead += stats.pagesRead;
      totalImagesFound += stats.imagesFound;

      for (const [ownerName, pages] of pagesReadByAgent.entries()) {
        const targetMember = session.members.find((m) => m.name === ownerName) ?? coordinator;
        if (!targetMember || pages.length === 0) continue;
        const totalWords = pages.reduce((acc, p) => acc + (p.pageWordCount ?? 0), 0);
        appendConversation(targetMember, {
          role: 'tool',
          kind: 'page_read',
          title: `${waveLabel} · Read ${pages.length} full page${pages.length === 1 ? '' : 's'}`,
          model: targetMember.model,
          toolName: 'deep_read_pages',
          pagesRead: pages.map((p) => ({
            title: p.title,
            url: p.url,
            domain: extractHostname(p.url),
            wordCount: p.pageWordCount,
            excerpt: (p.fullTextExcerpt || p.rawSnippet).slice(0, 320),
            hasImage: Boolean(p.imageUrl),
            evidenceId: p.id,
          })),
          text: `Deep-read ${pages.length} page${pages.length === 1 ? '' : 's'}${totalWords > 0 ? ` (~${totalWords.toLocaleString()} words extracted)` : ''} to verify primary empirical data.`,
        });
      }
      return stats;
    };

    logMonitor(
      `Phase 2 Round 1/${modeProfile.scoutRounds}: Executing ${round1Tasks.length} parallel web + academic queries.`,
    );
    setStage(
      'researching',
      `Round 1/${modeProfile.scoutRounds} · Running ${round1Tasks.length} parallel web & scholarly queries (${[...activePool, ...academicEngines].join(', ')})...`,
    );

    const round1Outcomes = await executeParallelResearchBatch({
      tasks: round1Tasks,
      policy: session.providerPolicy,
      preferredGroundingModel: model,
      signal,
      onRateWait: ({ reason }) => {
        logMonitor(`Rate scheduler: ${reason}`);
        setStage('researching', `${reason} — resuming automatically without dropping depth...`);
      },
      onTaskComplete: (outcome, completedCount, totalCount) => {
        safeIngestOutcomes([outcome]);
        const now = Date.now();
        if (now - lastProgressBroadcast > 650 || completedCount === totalCount) {
          lastProgressBroadcast = now;
          if (assistantMsg) {
            assistantMsg.text = `Round 1/${modeProfile.scoutRounds} retrieval: ${completedCount}/${totalCount} queries · ${session.evidence.length} sources (${academicPapersIndexed} academic papers)...`;
          }
          rebuildNarratorView(session);
          broadcastSession(session);
        }
      },
    });

    if (signal.aborted) {
      handleStopped();
      return;
    }
    safeIngestOutcomes(round1Outcomes);

    setStage(
      'researching',
      `Round 1/${modeProfile.scoutRounds} indexed ${session.evidence.length} sources (${academicPapersIndexed} papers). Deep-reading full pages in parallel...`,
    );
    await runDeepReadWave(
      newlyAddedEvidence,
      Math.ceil(modeProfile.deepReadMaxPages * 0.65),
      Math.round(modeProfile.deepReadBudgetMs * 0.65),
      `Round 1/${modeProfile.scoutRounds}`,
    );
    scoutRoundsCompleted = 1;
    topicBranches.forEach((tb) => {
      tb.roundsCompleted = 1;
    });

    if (signal.aborted) {
      handleStopped();
      return;
    }

    const scoutThinking = calibrateThinkingForMode(researchMode, thinkingLevel, 'scout');
    for (let round = 2; round <= modeProfile.scoutRounds; round += 1) {
      if (signal.aborted) {
        handleStopped();
        return;
      }

      setStage(
        'researching',
        `Round ${round}/${modeProfile.scoutRounds} · ${validBranches.length} scouts critiquing unanswered questions & planning dig-deeper queries...`,
      );

      const roundTasks: ParallelBatchTask[] = [];
      const evMapNow = new Map(session.evidence.map((e) => [e.id, e]));

      await Promise.all(
        validBranches.map(async (branch, idx) => {
          const tb = topicBranches[idx];
          const scoutMember = scoutByBranchId.get(tb.id);
          if (!scoutMember || signal.aborted) return;

          const branchEv = (branchCollectedIds.get(tb.id) ?? [])
            .map((id) => evMapNow.get(id))
            .filter((e): e is EvidenceRecord => Boolean(e));

          const critiqueRes = await critiqueScoutTrackGaps({
            scoutMember,
            branchTitle: branch.topic,
            subtopics: branch.subtopics,
            researchQuestions: tb.researchQuestions ?? branch.subtopics,
            mainThesis: plan.mainThesis,
            evidence: branchEv,
            roundNumber: round,
            maxFollowUpQueries: modeProfile.followUpQueriesPerScout,
            thinkingLevel: scoutThinking,
            signal,
          });

          if (!critiqueRes) return;
          const c = critiqueRes.critique;

          appendConversation(scoutMember, {
            role: 'assistant',
            kind: 'thinking',
            title: `Round ${round}/${modeProfile.scoutRounds} · Self-critique & gap analysis`,
            model: critiqueRes.usedModel,
            durationMs: critiqueRes.durationMs,
            thinkingText: `${critiqueRes.thinkingText || c.thinkingSummary}\nAnswered: ${c.answeredQuestions.join('; ') || 'Partial'}\nGaps to dig deeper: ${c.remainingGaps.join('; ') || 'Verification & counter-evidence'}`,
            text: `Identified ${c.remainingGaps.length} remaining gap${c.remainingGaps.length === 1 ? '' : 's'}; launching ${c.followUpWebQueries.length + (c.followUpAcademicQuery ? 1 : 0)} targeted Round ${round} queries.`,
          });

          c.followUpWebQueries.forEach((fq, fqIdx) => {
            roundTasks.push({
              id: `${tb.id}-r${round}-w${fqIdx + 1}`,
              query: fq,
              branchId: tb.id,
              assignedScout: scoutMember.name,
              maxResults: modeProfile.maxResultsPerQuery,
            });
          });

          if (c.followUpAcademicQuery) {
            const engine = academicEngines[(idx + round) % academicEngines.length];
            roundTasks.push({
              id: `${tb.id}-r${round}-a1`,
              query: c.followUpAcademicQuery,
              branchId: tb.id,
              assignedScout: scoutMember.name,
              preferredProvider: engine,
              maxResults: 5,
            });
          }
        }),
      );

      if (signal.aborted) {
        handleStopped();
        return;
      }

      if (roundTasks.length > 0) {
        const roundStartEvIdx = session.evidence.length;
        setStage(
          'researching',
          `Round ${round}/${modeProfile.scoutRounds} · Executing ${roundTasks.length} dig-deeper web & scholarly queries...`,
        );

        const roundOutcomes = await executeParallelResearchBatch({
          tasks: roundTasks,
          policy: session.providerPolicy,
          preferredGroundingModel: model,
          signal,
          onRateWait: ({ reason }) => {
            logMonitor(`Rate scheduler (Round ${round}): ${reason}`);
            setStage('researching', `${reason} — resuming Round ${round}...`);
          },
          onTaskComplete: (outcome, completedCount, totalCount) => {
            safeIngestOutcomes([outcome]);
            const now = Date.now();
            if (now - lastProgressBroadcast > 650 || completedCount === totalCount) {
              lastProgressBroadcast = now;
              if (assistantMsg) {
                assistantMsg.text = `Round ${round}/${modeProfile.scoutRounds} dig-deeper: ${completedCount}/${totalCount} queries · ${session.evidence.length} total sources (${academicPapersIndexed} academic papers)...`;
              }
              rebuildNarratorView(session);
              broadcastSession(session);
            }
          },
        });

        if (signal.aborted) {
          handleStopped();
          return;
        }
        safeIngestOutcomes(roundOutcomes);

        const roundAdded = session.evidence.slice(roundStartEvIdx);
        if (roundAdded.length > 0) {
          setStage(
            'researching',
            `Round ${round}/${modeProfile.scoutRounds} added +${roundAdded.length} sources (${session.evidence.length} total). Deep-reading new pages...`,
          );
          await runDeepReadWave(
            roundAdded,
            Math.max(4, Math.floor(modeProfile.deepReadMaxPages * 0.35)),
            Math.round(modeProfile.deepReadBudgetMs * 0.45),
            `Round ${round}/${modeProfile.scoutRounds}`,
          );
        }
      }

      if (round === modeProfile.scoutRounds && modeProfile.runCitationGraphExpansion && !signal.aborted) {
        setStage(
          'researching',
          `Round ${round}/${modeProfile.scoutRounds} · Expanding 1-hop citation graph (references & cited-by) and verifying DOIs via Crossref...`,
        );
        const seedInputs = session.evidence
          .filter((ev) => Boolean(ev.openAlexId))
          .map((ev) => ({
            ...ev,
            referencedWorkIds: referencedWorkIdsByEvId.get(ev.id) ?? [],
          }));
        const queryTerms = userPrompt
          .toLowerCase()
          .split(/[^a-z0-9-]+/)
          .filter((w) => w.length >= 4)
          .slice(0, 14);

        const [graphRes, doiVerifyRes] = await Promise.all([
          expandAcademicCitationGraph({
            seedEvidence: seedInputs,
            queryTerms,
            existingUrls: seenUrls,
            existingDois: seenDois,
            maxExpandedPapers: modeProfile.citationGraphMaxPapers,
            signal,
          }).catch(() => ({ expanded: [], seedsCrawled: 0, backwardCount: 0, forwardCount: 0 })),
          verifyEvidenceDoisViaCrossref(session.evidence, signal, 10).catch(() => ({
            checked: 0,
            retractedFound: 0,
          })),
        ]);

        if (graphRes.expanded.length > 0) {
          providersUsedSet.add('openalex');
          const graphSearchResults: Array<{
            title: string;
            url: string;
            domain: string;
            snippet?: string;
            evidenceId?: string;
          }> = [];

          for (const paper of graphRes.expanded) {
            const normUrl = paper.url.trim().toLowerCase();
            const normDoi = paper.doi?.trim().toLowerCase();
            if (normUrl && seenUrls.has(normUrl)) continue;
            if (normDoi && seenDois.has(normDoi)) continue;
            if (normUrl) seenUrls.add(normUrl);
            if (normDoi) seenDois.add(normDoi);

            let targetBranchId = topicBranches[0]?.id;
            if (paper.citedFromEvidenceId) {
              for (const [bId, ids] of branchCollectedIds.entries()) {
                if (ids.includes(paper.citedFromEvidenceId)) {
                  targetBranchId = bId;
                  break;
                }
              }
            }

            const evId = `ev-${session.evidence.length + 1}`;
            const record: EvidenceRecord = {
              id: evId,
              provider: 'openalex',
              requestedProvider: 'openalex',
              query: `citation-graph:${paper.citationRelation ?? 'reference'}`,
              url: paper.url,
              title: paper.title,
              rawSnippet: paper.abstract.slice(0, 900),
              extractedFacts: [
                `${paper.authors.slice(0, 3).join(', ')}${paper.authors.length > 3 ? ' et al.' : ''}${paper.publicationYear ? ` (${paper.publicationYear})` : ''}${paper.venue ? ` · ${paper.venue}` : ''}${paper.citationCount ? ` · ${paper.citationCount} citations` : ''}${paper.doi ? ` · DOI: ${paper.doi}` : ''} · 1-hop ${paper.citationRelation === 'cited_by' ? 'forward citation' : 'backward reference'} from [${paper.citedFromEvidenceId ?? 'seed'}]`,
              ],
              retrievedBy: targetBranchId ? scoutByBranchId.get(targetBranchId)?.name || 'coordinator' : 'coordinator',
              retrievedAt: nowIso(),
              publishedDate: paper.publishedDate,
              doi: normDoi,
              authors: paper.authors,
              venue: paper.venue,
              publicationYear: paper.publicationYear,
              citationCount: paper.citationCount,
              openAlexId: paper.openAlexId,
              isOpenAccess: paper.isOpenAccess,
              isRetracted: paper.isRetracted,
              citationHop: 1,
              citationRelation: paper.citationRelation,
              citedFromEvidenceId: paper.citedFromEvidenceId,
            };

            session.evidence.push(record);
            if (targetBranchId) {
              branchCollectedIds.get(targetBranchId)?.push(evId);
            }
            academicPapersIndexed += 1;
            citationGraphExpanded += 1;
            graphSearchResults.push({
              title: paper.title,
              url: paper.url,
              domain: extractHostname(paper.url),
              snippet: paper.abstract.slice(0, 200),
              evidenceId: evId,
            });
          }

          if (coordinator) {
            appendConversation(coordinator, {
              role: 'tool',
              kind: 'search',
              title: `1-Hop Citation-Graph Crawl (${graphRes.seedsCrawled} seeds → +${citationGraphExpanded} papers)`,
              model: coordinator.model,
              toolName: 'citation_graph_expand',
              searchProvider: 'openalex',
              searchResults: graphSearchResults.slice(0, 8),
              text: `Expanded ${graphRes.seedsCrawled} high-impact seed papers across backward references (${graphRes.backwardCount}) and forward citations (${graphRes.forwardCount}). Crossref verified ${doiVerifyRes.checked} DOIs${doiVerifyRes.retractedFound > 0 ? ` (${doiVerifyRes.retractedFound} retracted excluded)` : ''}.`,
            });
          }

          postBoardInternal(
            session,
            'coordinator',
            `1-hop citation-graph crawl added +${citationGraphExpanded} foundational & follow-up peer-reviewed papers (${graphRes.backwardCount} references, ${graphRes.forwardCount} cited-by; Crossref checked ${doiVerifyRes.checked} DOIs).`,
            'sources',
            { skipWake: true },
          );
        }
      }

      scoutRoundsCompleted = round;
      topicBranches.forEach((tb) => {
        tb.roundsCompleted = round;
      });
    }

    if (signal.aborted) {
      handleStopped();
      return;
    }

    const evidenceById = new Map(session.evidence.map((e) => [e.id, e]));
    const scoutBriefSections: string[] = [];
    const scoutBriefByBranchId = new Map<string, string>();

    if (modeProfile.runScoutSynthesis) {
      setStage(
        'researching',
        `Completed ${scoutRoundsCompleted} scout rounds (${session.evidence.length} sources · ${academicPapersIndexed} academic papers · ${totalDeepPagesRead} pages read). Scouts compressing analytical dossiers in parallel...`,
      );
    }

    await Promise.all(
      validBranches.map(async (branch, idx) => {
        const tb = topicBranches[idx];
        const scoutMember = scoutByBranchId.get(tb.id);
        const ids = branchCollectedIds.get(tb.id) ?? [];
        tb.status = 'synthesized';
        if (!scoutMember) return;

        const branchEv = ids
          .map((id) => evidenceById.get(id))
          .filter((e): e is EvidenceRecord => e !== undefined && !e.isRetracted);
        const deepCount = branchEv.filter((e) => Boolean(e.fullTextExcerpt)).length;
        const paperCount = branchEv.filter((e) => isAcademicProvider(e.provider) || Boolean(e.doi)).length;
        const fallbackBullets = branchEv
          .slice(0, 8)
          .map(
            (e) =>
              `- **[${e.id}]** ${e.title} (${extractHostname(e.url)}): ${(e.extractedFacts?.[0] || e.rawSnippet).slice(0, 180)}`,
          )
          .join('\n');

        const synthesized =
          modeProfile.runScoutSynthesis && !signal.aborted
            ? await synthesizeScoutTrackBrief({
                scoutMember,
                branchTitle: branch.topic,
                subtopics: branch.subtopics,
                researchQuestions: tb.researchQuestions,
                mainThesis: plan.mainThesis,
                evidence: branchEv,
                thinkingLevel: scoutThinking,
                signal,
              })
            : null;

        if (synthesized) {
          scoutBriefsCount += 1;
          const b = synthesized.brief;
          const briefMd = [
            b.keyFindings.length > 0 ? `**Key Findings:**\n${b.keyFindings.map((f) => `- ${f}`).join('\n')}` : '',
            b.quantitativeMetrics.length > 0
              ? `**Quantitative Metrics & Equations:**\n${b.quantitativeMetrics.map((m) => `- ${m}`).join('\n')}`
              : '',
            b.contradictionsOrGaps.length > 0
              ? `**Conflicts & Caveats:**\n${b.contradictionsOrGaps.map((g) => `- ${g}`).join('\n')}`
              : '',
            b.visualSuggestion ? `**Visual Hint:** ${b.visualSuggestion}` : '',
          ]
            .filter(Boolean)
            .join('\n\n');

          scoutBriefByBranchId.set(tb.id, briefMd);
          scoutBriefSections.push(`### Track Brief (${scoutMember.name} · ${branch.topic})\n${briefMd}`);

          appendConversation(scoutMember, {
            role: 'assistant',
            kind: 'thinking',
            title: 'Compressed multi-round analytical dossier',
            model: synthesized.usedModel,
            durationMs: synthesized.durationMs,
            thinkingText: synthesized.thinkingText || b.thinkingSummary,
            text: `Distilled ${ids.length} sources (${paperCount} academic papers, ${deepCount} full pages) across ${scoutRoundsCompleted} rounds into ${b.keyFindings.length} findings and ${b.quantitativeMetrics.length} quantitative metrics.`,
          });
          appendConversation(scoutMember, {
            role: 'assistant',
            kind: 'handoff',
            title: 'Submitted analytical dossier to coordinator',
            model: synthesized.usedModel,
            durationMs: synthesized.durationMs,
            handoffTarget: 'coordinator',
            handoffArtifactTitle: `${branch.topic} — ${scoutRoundsCompleted}-Round Scout Dossier (${ids.length} sources)`,
            handoffReportMarkdown: briefMd || fallbackBullets,
            text: `Returned compressed analytical dossier (${b.keyFindings.length} findings, ${b.quantitativeMetrics.length} metrics, ${ids.length} sources) to coordinator.`,
          });
        } else {
          scoutBriefByBranchId.set(tb.id, fallbackBullets);
          appendConversation(scoutMember, {
            role: 'assistant',
            kind: 'processing',
            title: 'Compiled track evidence dossier',
            model: scoutMember.model,
            text: `Deduplicated ${ids.length} sources (${paperCount} academic papers, ${deepCount} full pages) covering ${branch.subtopics.join(', ')}.`,
          });
          appendConversation(scoutMember, {
            role: 'assistant',
            kind: 'handoff',
            title: 'Submitted report to coordinator',
            model: scoutMember.model,
            handoffTarget: 'coordinator',
            handoffArtifactTitle: `${branch.topic} — Evidence Dossier (${ids.length} sources)`,
            handoffReportMarkdown: fallbackBullets || 'No unique web evidence returned for this track.',
            text: `Submitted ${ids.length} indexed source${ids.length === 1 ? '' : 's'} (${ids.slice(0, 8).map((id) => `[${id}]`).join(', ') || 'none'}) to coordinator for synthesis.`,
          });
        }

        scoutMember.state = 'waiting';
        postBoardInternal(
          session,
          scoutMember.name,
          `@coordinator [done] Completed ${scoutRoundsCompleted}-round investigation of "${branch.topic}". Indexed ${ids.length} unique sources (${paperCount} peer-reviewed/preprint papers).`,
          'sources',
          { skipWake: true },
        );
        recordLiveActivity(session, {
          agentName: scoutMember.name,
          role: scoutMember.role,
          model: synthesized?.usedModel || scoutMember.model,
          kind: 'handoff_report',
          status: 'done',
          title: `Submitted "${branch.topic}" dossier to coordinator`,
          detail:
            synthesized?.brief.keyFindings.slice(0, 2).join(' · ') ||
            `Indexed ${ids.length} grounded sources (${paperCount} academic papers, ${deepCount} deep-read pages).`,
          thoughtText: synthesized?.thinkingText || synthesized?.brief.thinkingSummary,
          targetAgent: 'coordinator',
          citationCount: ids.length,
          durationMs: synthesized?.durationMs,
        });
      }),
    );

    if (coordinator) {
      appendConversation(coordinator, {
        role: 'assistant',
        kind: 'processing',
        title: `Ingested ${validBranches.length} multi-round scout dossiers`,
        model: coordinator.model,
        text: `Consolidated ${session.evidence.length} deduplicated sources (${academicPapersIndexed} academic papers, ${citationGraphExpanded} via 1-hop citation graph, ${totalDeepPagesRead} full pages read, ${scoutBriefsCount} LLM-compressed briefs).`,
      });
    }

    let stormFollowUpQueries: string[] = [];
    if (modeProfile.runGapFillPass && !signal.aborted && session.evidence.length >= 3) {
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
        const stormResult = await runStormPeerReviewWithLLM({
          topic: polishedTitle,
          mainThesis: plan.mainThesis,
          branches: topicBranches,
          scoutBriefsSummary: scoutBriefSections.join('\n\n'),
          evidence: session.evidence,
          personaModels: personaModelPool,
          synthesisModel: fastHelperModel,
          signal,
          callModel: (p) => callGeminiWithThinkingFallback(p),
        });

        if (!signal.aborted && stormResult.personas.length > 0) {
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
        }
      } catch {

      } finally {
        if (coordinator) coordinator.state = 'waiting';
      }
    }

    if (modeProfile.runGapFillPass) {
    if (coordinator) coordinator.state = 'working';
    setStage(
      'researching',
      `Indexed ${session.evidence.length} sources (${totalDeepPagesRead} pages deep-read). Coordinator verifying coverage & closing peer-review blind spots...`,
    );

    try {
      const compactCoverage = session.evidence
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

      if (!signal.aborted) {
        const gapParsed = JSON.parse(gapRes.text) as GapFillCheckOutput;
        const rawGapQueries = (gapParsed.verificationQueries ?? [])
          .map((q) => q.trim())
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
          gapFillRuns = gapQueries.length;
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

          if (!signal.aborted) {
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
            totalDeepPagesRead += gapDeep.pagesRead;
            totalImagesFound += gapDeep.imagesFound;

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
    } catch {

    } finally {
      if (coordinator) coordinator.state = 'waiting';
    }
    }

    if (!signal.aborted && session.evidence.length > 0) {
      if (researchMode === 'deep') {
        setStage(
          'researching',
          `Extracting structured Evidence Matrix across ${Math.min(18, session.evidence.length)} verified sources...`,
        );
        try {
          session.extractionMatrix = await extractEvidenceMatrixWithLLM({
            topic: polishedTitle,
            mainThesis: plan.mainThesis,
            evidence: session.evidence,
            model: fastHelperModel,
            signal,
            callModel: (p) => callGeminiWithThinkingFallback(p),
          });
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
        } catch {
          session.extractionMatrix = buildFallbackExtractionMatrix(session.evidence);
        }
      } else {
        session.extractionMatrix = buildFallbackExtractionMatrix(session.evidence);
      }
    }

    if (signal.aborted) {
      handleStopped();
      return;
    }

    logMonitor(
      `Phase 2 + 2.5 complete in ${Math.round((Date.now() - runStartMs) / 1000)}s: ${session.evidence.length} total sources, ${totalDeepPagesRead} pages deep-read, ${totalImagesFound} source image(s), ${gapFillRuns} gap-fill query(s).`,
    );

    const authorAlloc = assignmentByAgent.get(plannedAuthorName);
    const auditorAlloc = assignmentByAgent.get(plannedAuditorName);

    let leadAuthor = session.members.find((m) => m.role === 'author' && m.state !== 'killed');
    if (!leadAuthor) {
      leadAuthor = addPieceToCouncil(session, {
        name: plannedAuthorName,
        role: 'author',
        title: 'Chief Synthesis Author',
        brief: `Compile all council evidence into the publication-grade Markdown report with source-grounded interactive charts and diagrams for "${session.title}".`,
        model: authorAlloc?.model || planRes.usedModel,
        modelRationale: authorAlloc?.rationale,
        parentAgent: 'coordinator',
        channels: ['drafting'],
        addedBy: 'coordinator',
        skipWake: true,
      })[0];
    } else if (authorAlloc) {
      leadAuthor.model = authorAlloc.model;
      leadAuthor.modelRationale = authorAlloc.rationale;
      leadAuthor.parentAgent = leadAuthor.parentAgent || 'coordinator';
    }

    let auditorPiece = session.members.find((m) => m.role === 'auditor' && m.state !== 'killed');
    if (!auditorPiece) {
      auditorPiece = addPieceToCouncil(session, {
        name: plannedAuditorName,
        role: 'auditor',
        title: 'Citation Auditor',
        brief: 'Adversarially verify inline [ev-*] citations against raw retrieved evidence snippets and full-page excerpts.',
        model: auditorAlloc?.model || fastHelperModel,
        modelRationale: auditorAlloc?.rationale,
        parentAgent: 'coordinator',
        channels: ['verification', 'drafting'],
        addedBy: 'coordinator',
        skipWake: true,
      })[0];
    } else if (auditorAlloc) {
      auditorPiece.model = auditorAlloc.model;
      auditorPiece.modelRationale = auditorAlloc.rationale;
      auditorPiece.parentAgent = auditorPiece.parentAgent || 'coordinator';
    }

    const maxSynthesisSources = researchMode === 'deep' ? 40 : 28;
    const activeEvidence = session.evidence.filter((e) => !e.isRetracted);
    const vaultEvidence = activeEvidence.filter((e) => e.provider === 'vault_rag');
    const academicEvidence = activeEvidence
      .filter((e) => isAcademicProvider(e.provider) || Boolean(e.doi))
      .sort((a, b) => (b.citationCount ?? 0) - (a.citationCount ?? 0));
    const deepReadWeb = activeEvidence.filter(
      (e) => e.provider !== 'vault_rag' && !isAcademicProvider(e.provider) && Boolean(e.fullTextExcerpt),
    );
    const otherWeb = activeEvidence.filter(
      (e) => e.provider !== 'vault_rag' && !isAcademicProvider(e.provider) && !e.fullTextExcerpt,
    );
    const prioritizedMap = new Map<string, EvidenceRecord>();
    for (const rec of [
      ...vaultEvidence,
      ...academicEvidence.slice(0, researchMode === 'deep' ? 18 : 10),
      ...deepReadWeb.slice(-16),
      ...otherWeb.slice(-10),
    ]) {
      prioritizedMap.set(rec.id, rec);
      if (prioritizedMap.size >= maxSynthesisSources) break;
    }
    const synthesisEvidence = Array.from(prioritizedMap.values());

    const formatEvidenceLedgerEntry = (ev: EvidenceRecord) => {
      const deepPart = ev.fullTextExcerpt
        ? `\nFull-Page Excerpt: ${ev.fullTextExcerpt.slice(0, 680)}`
        : '';
      const imgPart = ev.imageUrl
        ? `\nVerified Source Image URL: ${ev.imageUrl} (Caption: ${ev.imageCaption || ev.title})`
        : '';
      const academicLine =
        ev.doi || ev.authors?.length || typeof ev.citationCount === 'number'
          ? `\nScholarly Metadata: ${ev.authors?.slice(0, 4).join(', ') || 'Authors listed'}${ev.publicationYear ? ` (${ev.publicationYear})` : ''}${ev.venue ? ` · ${ev.venue}` : ''}${typeof ev.citationCount === 'number' ? ` · ${ev.citationCount} citations` : ''}${ev.doi ? ` · DOI: ${ev.doi}` : ''}${ev.citationHop ? ` · Citation-Graph Hop ${ev.citationHop} (${ev.citationRelation ?? 'linked'})` : ''}`
          : '';
      const providerTag = ev.provider === 'vault_rag' ? 'KNOWLEDGE VAULT PRIMARY DOC' : ev.provider;
      return `[${ev.id}] (${providerTag}${ev.publishedDate ? ` · ${ev.publishedDate}` : ''}) "${ev.title}" — ${ev.url}${academicLine}\nSnippet: ${ev.rawSnippet.slice(0, 380)}${deepPart}${imgPart}`;
    };

    const evidenceBlock = synthesisEvidence.map(formatEvidenceLedgerEntry).join('\n\n');

    const branchesOutline = topicBranches
      .map((b, idx) => {
        const qLines =
          b.researchQuestions && b.researchQuestions.length > 0
            ? `\n   Research Questions: ${b.researchQuestions.map((q, qi) => `Q${qi + 1}: ${q}`).join(' | ')}`
            : '';
        return `${idx + 1}. ${b.topic}\n   Sub-topics: ${b.subtopics.join(' · ')}${qLines}`;
      })
      .join('\n');

    const visualSchemaGuide = buildVisualPlannerPrompt();
    const recommendedBlueprints = recommendVisualBlueprints({
      prompt: userPrompt,
      branches: topicBranches,
      evidence: synthesisEvidence,
      mode: researchMode,
    });
    const visualBlueprintsGuide = formatVisualBlueprintsForPrompt(recommendedBlueprints);
    const stormCritiqueBrief = formatStormCritiqueForSynthesis(session.stormRoundtable);
    const scoutBriefsBlock =
      scoutBriefSections.length > 0 || stormCritiqueBrief
        ? `\n\nSpecialist Scout Analytical Briefs (synthesize and reconcile these track memos):\n${[...scoutBriefSections, stormCritiqueBrief].filter(Boolean).join('\n\n')}`
        : '';

    const targetRangeLabel = `${modeProfile.targetWordsMin.toLocaleString()}–${modeProfile.targetWordsMax.toLocaleString()} words`;
    const chapterTargetLabel = `${modeProfile.chapterTargetWordsMin.toLocaleString()}–${modeProfile.chapterTargetWordsMax.toLocaleString()} words each`;
    const synthThinking = calibrateThinkingForMode(researchMode, thinkingLevel, 'synthesize');
    const chapterThinking = calibrateThinkingForMode(researchMode, thinkingLevel, 'chapter');

    const draftedChapters: DraftedChapterInput[] = [];
    const chapterSummariesForEditor: string[] = [];
    let anyChapterTruncated = false;

    if (useChapterAuthors && chapterAuthorSpecList.length >= 2) {
      setStage(
        'synthesizing',
        `Verified ${session.evidence.length} sources (${academicPapersIndexed} academic papers · ${totalDeepPagesRead} pages read). Spawning ${chapterAuthorSpecList.length} specialist chapter authors in parallel...`,
      );

      if (coordinator) {
        appendConversation(coordinator, {
          role: 'assistant',
          kind: 'dispatch',
          title: `Dispatched ${chapterAuthorSpecList.length} parallel specialist chapter authors`,
          model: coordinator.model,
          text: `Assigned dedicated chapter authors (${chapterAuthorSpecList.map((c) => c.name).join(', ')}) to draft ${chapterTargetLabel} chapters in parallel before ${leadAuthor.name} assembles the final monograph.`,
        });
      }

      const chapterEvidenceById = new Map(session.evidence.map((e) => [e.id, e]));
      const chapterResults = await Promise.all(
        validBranches.map(async (branch, idx) => {
          const tb = topicBranches[idx];
          const spec = chapterAuthorSpecList[idx];
          if (!spec || signal.aborted) return null;

          const chAlloc = assignmentByAgent.get(spec.name);
          const chapterPiece = addPieceToCouncil(session, {
            name: spec.name,
            role: 'author',
            title: spec.title,
            brief: `Draft Chapter ${String(idx + 2).padStart(2, '0')} ("${branch.topic}") answering all ${tb.researchQuestions?.length ?? 0} assigned research questions with empirical citations, Markdown tables, and grounded visuals.`,
            model: chAlloc?.model || leadAuthor.model || planRes.usedModel,
            modelRationale: chAlloc?.rationale,
            parentAgent: 'coordinator',
            channels: ['drafting'],
            addedBy: 'coordinator',
            skipWake: true,
          })[0];

          chapterPiece.state = 'working';
          const branchIds = branchCollectedIds.get(tb.id) ?? [];
          const branchEvMap = new Map<string, EvidenceRecord>();
          for (const rec of vaultEvidence) branchEvMap.set(rec.id, rec);
          for (const id of branchIds) {
            const rec = chapterEvidenceById.get(id);
            if (rec && !rec.isRetracted) branchEvMap.set(rec.id, rec);
          }
          if (branchEvMap.size < 6) {
            for (const rec of synthesisEvidence) {
              branchEvMap.set(rec.id, rec);
              if (branchEvMap.size >= 14) break;
            }
          }
          const chapterEvidence = Array.from(branchEvMap.values());
          const assignedBlueprint =
            recommendedBlueprints.length > idx + 1
              ? recommendedBlueprints[idx + 1]
              : idx === 0 && recommendedBlueprints.length === 1
                ? recommendedBlueprints[0]
                : undefined;

          appendConversation(chapterPiece, {
            role: 'user',
            kind: 'dispatch',
            title: `Assigned Chapter ${String(idx + 2).padStart(2, '0')}: ${branch.topic}`,
            parentAgent: 'coordinator',
            model: chapterPiece.model,
            text: `Draft ${modeProfile.chapterTargetWordsMin}–${modeProfile.chapterTargetWordsMax} words covering ${tb.researchQuestions?.length ?? branch.subtopics.length} research questions using ${chapterEvidence.length} curated sources${assignedBlueprint ? ` + 1 ${assignedBlueprint.engine} visual` : ''}.`,
          });

          const chapterDraft = await draftSpecialistChapter({
            chapterNumber: idx + 1,
            authorMember: chapterPiece,
            branchTitle: branch.topic,
            subtopics: branch.subtopics,
            researchQuestions: tb.researchQuestions ?? branch.subtopics,
            mainThesis: plan.mainThesis,
            reportTitle: polishedTitle,
            scoutBriefMarkdown: scoutBriefByBranchId.get(tb.id) ?? '',
            evidence: chapterEvidence,
            visualBlueprintPrompt: assignedBlueprint
              ? formatVisualBlueprintsForPrompt([assignedBlueprint])
              : undefined,
            visualSchemaGuide,
            targetWordsMin: modeProfile.chapterTargetWordsMin,
            targetWordsMax: modeProfile.chapterTargetWordsMax,
            thinkingLevel: chapterThinking,
            signal,
          });

          chapterPiece.state = 'waiting';
          if (!chapterDraft || !chapterDraft.markdown || chapterDraft.markdown.length < 180) {
            appendConversation(chapterPiece, {
              role: 'assistant',
              kind: 'processing',
              title: 'Chapter draft deferred to Chief Editor',
              model: chapterPiece.model,
              text: `Could not complete standalone chapter for "${branch.topic}"; Chief Editor will synthesize directly from scout dossier.`,
            });
            return null;
          }

          const chapterWords = countMarkdownWords(chapterDraft.markdown);
          if (chapterDraft.thinkingText) {
            appendConversation(chapterPiece, {
              role: 'assistant',
              kind: 'thinking',
              title: `Structured Chapter ${String(idx + 2).padStart(2, '0')} (${chapterWords.toLocaleString()} words)`,
              model: chapterDraft.usedModel,
              durationMs: chapterDraft.durationMs,
              thinkingText: chapterDraft.thinkingText,
              text: `Drafted "${branch.topic}" (${chapterWords.toLocaleString()} words) anchored to ${chapterEvidence.length} track sources.`,
            });
          }
          appendConversation(chapterPiece, {
            role: 'assistant',
            kind: 'handoff',
            title: `Submitted Chapter ${String(idx + 2).padStart(2, '0')} to ${leadAuthor.name}`,
            model: chapterDraft.usedModel,
            durationMs: chapterDraft.durationMs,
            handoffTarget: leadAuthor.name,
            handoffArtifactTitle: `Ch.${String(idx + 2).padStart(2, '0')}: ${branch.topic} (${chapterWords.toLocaleString()} words)`,
            handoffReportMarkdown: chapterDraft.markdown.slice(0, 1400),
            text: `Delivered ${chapterWords.toLocaleString()}-word chapter manuscript to ${leadAuthor.name} for monograph assembly.`,
          });
          postBoardInternal(
            session,
            chapterPiece.name,
            `@${leadAuthor.name} [done] Completed Chapter ${String(idx + 2).padStart(2, '0')} "${branch.topic}" (${chapterWords.toLocaleString()} words).`,
            'drafting',
            { skipWake: true },
          );
          recordLiveActivity(session, {
            agentName: chapterPiece.name,
            role: 'author',
            model: chapterDraft.usedModel,
            kind: 'handoff_report',
            status: 'done',
            title: `Submitted Chapter ${String(idx + 2).padStart(2, '0')} "${branch.topic}" to coordinator`,
            detail: `Drafted ${chapterWords.toLocaleString()} words anchored to ${chapterEvidence.length} primary sources.`,
            thoughtText: chapterDraft.thinkingText,
            targetAgent: 'coordinator',
            sectionSlug: validateSafeSlug(branch.topic) ?? `chapter-${idx + 2}`,
            wordCount: chapterWords,
            citationCount: chapterEvidence.length,
            durationMs: chapterDraft.durationMs,
          });

          return {
            chapterNumber: idx + 1,
            topic: branch.topic,
            authorName: chapterPiece.name,
            markdown: chapterDraft.markdown,
            wordCount: chapterWords,
            truncated: Boolean(chapterDraft.truncated),
          };
        }),
      );

      for (const ch of chapterResults) {
        if (!ch) continue;
        if (ch.truncated) anyChapterTruncated = true;
        chaptersDrafted += 1;
        draftedChapters.push({
          chapterNumber: ch.chapterNumber,
          topic: ch.topic,
          authorName: ch.authorName,
          markdown: ch.markdown,
        });
        const headingsInCh = extractMarkdownHeadings(ch.markdown)
          .slice(0, 6)
          .map((h) => h.text)
          .join(' · ');
        const citedInCh = Array.from(
          new Set((ch.markdown.match(/\[(ev-\d+)\]/g) ?? []).map((m) => m.slice(1, -1))),
        );
        chapterSummariesForEditor.push(
          `Chapter ${String(ch.chapterNumber + 1).padStart(2, '0')} — ${ch.topic} (${ch.wordCount.toLocaleString()} words | Subsections: ${headingsInCh || 'Deep analysis'} | Cited: ${citedInCh.slice(0, 14).map((id) => `[${id}]`).join(', ')})\nExcerpt: ${ch.markdown.slice(0, 520).replace(/\n+/g, ' ')}`,
        );
      }
      saveCouncilSession(session);
    }

    if (signal.aborted) {
      handleStopped();
      return;
    }

    leadAuthor.state = 'working';
    const assembleFromChapters = draftedChapters.length >= 2;
    const totalDraftedChapterWords = draftedChapters.reduce(
      (sum, ch) => sum + countMarkdownWords(ch.markdown),
      0,
    );

    appendConversation(leadAuthor, {
      role: 'user',
      kind: 'dispatch',
      title: assembleFromChapters
        ? `Received ${draftedChapters.length} specialist chapters (${totalDraftedChapterWords.toLocaleString()} words)`
        : 'Received evidence dossiers from coordinator',
      parentAgent: 'coordinator',
      model: leadAuthor.model,
      text: assembleFromChapters
        ? `Write Executive Summary & Synthesis Matrix, Counter-Evidence & Risks, Strategic Recommendations, and Grounded Reference Ledger to assemble "${polishedTitle}" around ${draftedChapters.length} completed chapters (${session.evidence.length} sources · ${academicPapersIndexed} papers).`
        : `Synthesize ${session.evidence.length} verified sources (${academicPapersIndexed} academic papers · ${totalDeepPagesRead} full pages read) across ${topicBranches.length} tracks into "${polishedTitle}" with grounded visuals and inline [ev-*] citations.`,
    });
    setStage(
      'synthesizing',
      assembleFromChapters
        ? `Drafted ${draftedChapters.length} specialist chapters (${totalDraftedChapterWords.toLocaleString()} words). ${leadAuthor.name} (${modelNameById.get(leadAuthor.model) || leadAuthor.model}) assembling executive synthesis & reference ledger...`
        : `Verified ${session.evidence.length} sources (${academicPapersIndexed} papers · ${totalDeepPagesRead} pages read). ${leadAuthor.name} (${modelNameById.get(leadAuthor.model) || leadAuthor.model}) synthesizing report...`,
    );
    const synthAct = recordLiveActivity(session, {
      agentName: 'coordinator',
      role: 'coordinator',
      model: leadAuthor.model || planRes.usedModel,
      kind: 'synthesis',
      status: 'running',
      title: assembleFromChapters
        ? `Integrating ${draftedChapters.length} specialist chapters into "${polishedTitle}"`
        : `Synthesizing ${session.evidence.length} grounded sources into "${polishedTitle}"`,
      citationCount: session.evidence.length,
    });

    let reportRes: Awaited<ReturnType<typeof callWithBoundedContinuation>>;
    let rawReport: string;

    if (assembleFromChapters) {
      const execVisualBlueprint =
        recommendedBlueprints.length > 0
          ? formatVisualBlueprintsForPrompt([recommendedBlueprints[0]])
          : '';
      const allChapterCitedIds = Array.from(
        new Set(
          draftedChapters.flatMap((c) =>
            (c.markdown.match(/\[(ev-\d+)\]/g) ?? []).map((m) => m.slice(1, -1)),
          ),
        ),
      );
      const ledgerIdsNeeded = Array.from(
        new Set([...allChapterCitedIds, ...synthesisEvidence.map((e) => e.id)]),
      );
      const fullLedgerMap = new Map(session.evidence.map((e) => [e.id, e]));
      const referenceLedgerHints = ledgerIdsNeeded
        .map((id) => fullLedgerMap.get(id))
        .filter((e): e is EvidenceRecord => e !== undefined && !e.isRetracted)
        .map((ev) => {
          const auth = ev.authors?.length ? `${ev.authors.slice(0, 3).join(', ')}` : '';
          const yr = ev.publicationYear ? ` (${ev.publicationYear})` : ev.publishedDate ? ` (${ev.publishedDate})` : '';
          const doiStr = ev.doi ? ` · DOI: https://doi.org/${ev.doi}` : '';
          return `- [${ev.id}] ${auth ? `${auth}${yr} — ` : ''}"${ev.title}"${ev.venue ? ` · *${ev.venue}*` : ''}${doiStr} — ${ev.url}`;
        })
        .join('\n');

      reportRes = await callWithBoundedContinuation({
        model: leadAuthor.model || planRes.usedModel,
        thinkingLevel: synthThinking,
        maxOutputTokens: modeProfile.maxOutputTokens,
        signal,
        isSubAgent: true,
        systemInstruction: `You are the Chief Editor of an institutional scientific research monograph ("${polishedTitle}").
Your ${draftedChapters.length} specialist chapter authors have ALREADY drafted Chapters 02–${String(draftedChapters.length + 1).padStart(2, '0')} (${totalDraftedChapterWords.toLocaleString()} words). DO NOT rewrite those chapters.
Your job is to output TWO crisp editorial sections separated by the exact line \`===CLOSING_SECTIONS===\`:

PART 1 (BEFORE \`===CLOSING_SECTIONS===\`) — Executive Opening (target 650–950 words, Nature / Brookings / McKinsey / IEEE editorial standard):
1. Start with \`# ${polishedTitle}\` followed immediately by a crisp \`> [!IMPORTANT]\` Key Quantitative Takeaways callout box summarizing the central thesis and top 3–4 retrieved figures with \`[ev-N]\` citations.
2. Write \`## 01. Executive Summary & Synthesis Matrix\`:
   - Synthesize decisive empirical findings, explicit **Evidence Reconciliation** where studies diverge (never smooth over contradictions), clean KaTeX equations (block \`$$...$$\` on own lines using standard \`\\mathrm{...}\`, inline \`$...$\`), and cross-track interactions with \`[ev-N]\` citations.
   - BANNED: "In conclusion", "delve into", "it is worth noting", "tapestry", "landscape", duplicate headings, or leaked agent chatter.
   - Include a rich **Executive Cross-Track Comparison Table** (GitHub-Flavored Markdown) comparing every track/region/method side by side with concrete numbers and citations.
   - ${execVisualBlueprint ? 'Include **1 executive-level `council-visual` JSON block** following the Executive Visual Blueprint below (NEVER emit `mermaid`).' : 'Keep prose crisp and quantitative.'}

Then output a single line containing ONLY:
===CLOSING_SECTIONS===

PART 2 (AFTER \`===CLOSING_SECTIONS===\`) — Closing Synthesis & Reference Ledger (target 700–1,000 words):
1. \`## Counter-Evidence, Methodological Limits & Structural Risks\`: Explicitly reconcile conflicting peer-reviewed studies, statistical/physical failure modes, citation-graph caveats, and what assumptions break first (cite \`[ev-N]\`).
2. \`## Decision-Ready Strategic Recommendations\`: Concrete horizon-segmented recommendations (Near-term, Medium-term, Long-term) with measurable quantitative triggers and citations.
3. \`## Grounded Reference Ledger\`: Clean scholarly bibliography listing every cited \`[ev-N]\` with authors, year, venue, DOI link (when available), and source URL matching ONLY the verified ledger below.
Output ONLY clean Markdown (never wrap your entire response in a \`\`\`markdown fence).
${execVisualBlueprint ? visualSchemaGuide : ''}`,
        contents: `Report Title: ${polishedTitle}
User Request: ${userPrompt}
Main Thesis Anchor: ${plan.mainThesis}

Completed Specialist Chapters Already Assembled (${draftedChapters.length} chapters · ${totalDraftedChapterWords.toLocaleString()} words):
${chapterSummariesForEditor.join('\n\n')}

Scout Track Briefs:
${scoutBriefsBlock || '(Included in chapters above)'}
${execVisualBlueprint ? `\nExecutive Visual Blueprint:\n${execVisualBlueprint}` : ''}

Top Evidence Ledger for Executive Synthesis (cite inline as [ev-N]):
${evidenceBlock}

Complete Verified Reference Entries for ## Grounded Reference Ledger:
${referenceLedgerHints}`,
      });

      if (signal.aborted) {
        handleStopped();
        return;
      }

      const cleanedFraming = reportRes.text
        .replace(/^```(?:markdown|md)?\s*\n/i, '')
        .replace(/\n```\s*$/i, '')
        .trim();

      let executiveSectionMarkdown = cleanedFraming;
      let closingSectionMarkdown = '';
      const markerIdx = cleanedFraming.indexOf('===CLOSING_SECTIONS===');
      if (markerIdx !== -1) {
        executiveSectionMarkdown = cleanedFraming.slice(0, markerIdx).trim();
        closingSectionMarkdown = cleanedFraming
          .slice(markerIdx + '===CLOSING_SECTIONS==='.length)
          .trim();
      } else {
        const counterIdx = cleanedFraming.search(/^##\s+(?:\d+\.\s+)?Counter-Evidence/im);
        if (counterIdx !== -1) {
          executiveSectionMarkdown = cleanedFraming.slice(0, counterIdx).trim();
          closingSectionMarkdown = cleanedFraming.slice(counterIdx).trim();
        }
      }

      rawReport = assembleMonographMarkdown({
        title: polishedTitle,
        mainThesis: plan.mainThesis,
        executiveSectionMarkdown,
        chapters: draftedChapters,
        closingSectionMarkdown,
      });
    } else {
      const synthPrompt =
        isFollowUp && session.report.markdown
          ? `Update and deepen the existing Markdown report (${modeProfile.label} mode · target ${targetRangeLabel}) based on the user's follow-up instruction while preserving the central thesis, existing verified evidence, and structured visual blocks.\n\nUser Follow-Up Instruction: ${userPrompt}\n\nMain Thesis Anchor: ${plan.mainThesis}\n\nNew/Updated Research Tracks & Questions:\n${branchesOutline}${scoutBriefsBlock}${visualBlueprintsGuide ? `\n\n${visualBlueprintsGuide}` : ''}\n\nExisting Report Markdown:\n${session.report.markdown}\n\nAll Indexed Evidence Ledger (cite inline strictly as [ev-N]):\n${evidenceBlock || '(No external evidence returned)'}`
          : `Write a sharp, institutional Markdown research report (**${modeProfile.label} mode · target length: ${targetRangeLabel}**) synthesizing ALL explored tracks, sub-topics, and explicit Research Questions without losing sight of the central thesis.\n\nReport Title: ${polishedTitle}\nUser Request: ${userPrompt}\nMain Thesis Anchor: ${plan.mainThesis}\n\nExplored Research Tracks, Sub-Topics & Research Questions:\n${branchesOutline}${scoutBriefsBlock}${visualBlueprintsGuide ? `\n\n${visualBlueprintsGuide}` : ''}\n\nAll Indexed Evidence Ledger (${synthesisEvidence.length} sources — cite inline strictly as [ev-N]):\n${evidenceBlock || '(No external evidence returned)'}`;

      reportRes = await callWithBoundedContinuation({
        model: leadAuthor.model || planRes.usedModel,
        thinkingLevel: synthThinking,
        maxOutputTokens: modeProfile.maxOutputTokens,
        signal,
        isSubAgent: true,
        systemInstruction: `You are the Chief Research Analyst of an institutional Swiss research lab writing a flagship, publication-grade Markdown intelligence dossier (${modeProfile.label} mode · target **${targetRangeLabel}**, Nature / Brookings / McKinsey / IEEE rigor).
Mandatory depth, structure & analytical rigor:
1. Begin with a crisp H1 title (# ${polishedTitle}) followed immediately by a \`> [!IMPORTANT]\` Key Quantitative Takeaways callout box summarizing the central thesis and top 3–4 retrieved figures with inline \`[ev-N]\` citations.
2. **## 01. Executive Summary & Synthesis Matrix**: Distill highest-signal empirical findings with concrete numbers, dates, and contrasts, plus a compact Executive Comparison Table with aligned columns, explicit units, years, and \`[ev-N]\` citations.
3. **Dedicated Deep-Dive Numbered H2 Sections (## 02., ## 03., ...)** — ONE full analytical chapter per explored track (**${chapterTargetLabel}**):
   - Break each chapter into structured H3 sub-analyses with logical transitions (no duplicate headings, no raw agent chatter), answering EVERY Research Question with primary empirical metrics, peer-reviewed findings (authors, years, citation counts, DOIs), and explicit **Evidence Reconciliation / Contradictions** whenever sources disagree.
   - For math and chemistry equations: ALWAYS put display equations on their own block lines wrapped in \`$$...$$\` using clean standard KaTeX LaTeX (e.g., \`$$\\mathrm{Li_2S + H_2O \\rightarrow 2\\,LiOH + H_2S\\uparrow}$$\`; prefer \`\\mathrm{...}\` over \`\\ce{...}\`, NEVER put unescaped \`$\` or Markdown bold inside math), and inline math in \`$...$\`.
   - Include at least **${researchMode === 'fast' ? '1' : '2'} aligned GitHub-Flavored Markdown comparison table${researchMode === 'fast' ? '' : 's'}** with explicit units and years.
4. **High-Craft Grounded Multi-Engine Visuals (Follow Tailored Visual Blueprints)**:
   - Follow the Tailored Visual Blueprints below to emit ${modeProfile.visualCountMax === 1 ? '1 high-impact' : `1 to ${modeProfile.visualCountMax} complementary`} \`\`\`council-visual JSON spec(s) (\`echarts\` / \`reactflow\` / \`markmap\`) populated strictly with retrieved numbers (NEVER emit \`\`\`mermaid, NEVER fabricate dummy data).
   - Optionally include 1 \`council-figure\` ONLY if a \`Verified Source Image URL\` is in the ledger.
5. **Counter-Evidence, Caveats & Structural Risks**: Explicitly reconcile where primary sources diverge, methodological limits, policy/supply-chain failure modes, and what assumptions break first.
6. **Decision-Ready Strategic Recommendations**: Concrete actions segmented by horizon with clear quantitative triggers.
7. **Inline Citations & Reference Ledger**: Cite verifiable facts inline using exact bracketed IDs like [ev-1], [ev-2] matching ONLY the provided Evidence Ledger. Never fabricate IDs, URLs, or numbers. End with \`## Grounded Reference Ledger\` listing every cited [ev-N].
8. BANNED PHRASING: Never use "In conclusion", "delve into", "it is worth noting", "tapestry", "landscape", or raw agent chatter. Output ONLY clean Markdown.
${visualSchemaGuide}`,
        contents: synthPrompt,
      });

      if (signal.aborted) {
        handleStopped();
        return;
      }

      rawReport = reportRes.text
        .replace(/^```(?:markdown|md)?\s*\n/i, '')
        .replace(/\n```\s*$/i, '')
        .trim();
    }

    const validEvidenceIds = new Set(session.evidence.map((e) => e.id));
    const allowedImageUrls = new Set(
      session.evidence.map((e) => e.imageUrl).filter((u): u is string => Boolean(u)),
    );
    const sanitized = sanitizeVisualBlocksInMarkdown(rawReport, validEvidenceIds, allowedImageUrls);
    const cleanedReport = polishAndVerifyReportMarkdown(sanitized.markdown, session.evidence.length);

    leadAuthor.state = 'waiting';
    const totalInteractiveVisuals =
      sanitized.keptVisuals + sanitized.keptCharts + sanitized.keptDiagrams;
    const wordCountCompiled = countMarkdownWords(cleanedReport);

    let reportTruncated = Boolean(reportRes.truncated || anyChapterTruncated);
    const buildTruncationWarning = () =>
      `Output reached model token limit (${reportRes.finishReason || 'MAX_TOKENS'}) even after ${reportRes.continuationsUsed} automatic continuation pass${reportRes.continuationsUsed === 1 ? '' : 'es'}; review the end of the manuscript for completeness.`;

    const extractedH1 = cleanedReport.match(/^#\s+(.+)$/m)?.[1]?.trim();
    const finalTitle = (extractedH1 || polishedTitle || session.title).slice(0, 120);
    session.title = finalTitle;
    session.report = {
      title: finalTitle,
      markdown: cleanedReport,
      updatedAt: nowIso(),
      revision: (session.report?.revision ?? 0) + 1,
      wordCount: wordCountCompiled,
      editedByUser: false,
      ...(reportTruncated
        ? { truncated: true, truncationWarning: buildTruncationWarning() }
        : {}),
    };
    try {
      const epistemicFiltered = filterEvidenceByEpistemicPolicy(
        session.evidence,
        Boolean(session.blockTier4Sources),
      );
      session.evidence = classifyCitationStanceAcrossCorpus(epistemicFiltered.all);
      saveReportRevisionSnapshot({
        councilId: session.id,
        revision: session.report.revision,
        markdown: cleanedReport,
        label: `Synthesis Complete (rev ${session.report.revision})`,
        author: leadAuthor.name,
        summary: `${wordCountCompiled.toLocaleString()} words synthesized from ${session.evidence.length} sources`,
      });
    } catch {
      // non-fatal epistemic/revision hook
    }

    const parsedSections = splitMarkdownIntoSections(cleanedReport, leadAuthor.name);
    if (parsedSections.length > 0) {
      session.sections = parsedSections;
      leadAuthor.ownedSections = parsedSections.map((s) => s.slug);
    }

    const citedIds = Array.from(
      new Set((cleanedReport.match(/\[(ev-\d+)\]/g) ?? []).map((m) => m.slice(1, -1))),
    );

    if (reportRes.thinkingText) {
      appendConversation(leadAuthor, {
        role: 'assistant',
        kind: 'thinking',
        title: 'Structured report & grounded visual design',
        model: reportRes.usedModel,
        durationMs: reportRes.durationMs,
        thinkingText: reportRes.thinkingText,
        text: `Planned ${parsedSections.length} sections and ${totalInteractiveVisuals} interactive data visuals anchored to ${citedIds.length} distinct inline citations.`,
      });
    }
    appendConversation(leadAuthor, {
      role: 'assistant',
      kind: 'processing',
      title: 'Sanitized visual specs & locked sections',
      model: reportRes.usedModel,
      durationMs: reportRes.durationMs,
      text: `Compiled ${wordCountCompiled.toLocaleString()} words across ${parsedSections.length} sections (${totalInteractiveVisuals} grounded interactive visuals, ${sanitized.keptFigures} source figure${sanitized.droppedBlocks > 0 ? `; stripped ${sanitized.droppedBlocks} ungrounded block(s)` : ''}).`,
    });
    appendConversation(leadAuthor, {
      role: 'assistant',
      kind: 'handoff',
      title: `Submitted manuscript to ${auditorPiece.name} & coordinator`,
      model: reportRes.usedModel,
      handoffTarget: auditorPiece.name,
      handoffArtifactTitle: `${finalTitle} (${wordCountCompiled.toLocaleString()} words)`,
      handoffReportMarkdown: parsedSections
        .slice(0, 6)
        .map((s) => `- **${s.title}** (${s.wordCount}w · ${s.evidenceIds.map((id) => `[${id}]`).join(' ')})`)
        .join('\n'),
      text: `Handed off ${wordCountCompiled.toLocaleString()}-word manuscript with ${citedIds.length} inline citations to ${auditorPiece.name} for adversarial verification.`,
    });

    postBoardInternal(
      session,
      leadAuthor.name,
      `@${auditorPiece.name} [done] Compiled full Markdown report "${finalTitle}" (${session.report.wordCount} words, ${citedIds.length} inline citations, ${totalInteractiveVisuals} interactive visuals). Ready for adversarial audit.`,
      'drafting',
      { skipWake: true },
    );
    updateLiveActivity(session, synthAct.id, {
      status: 'done',
      model: reportRes.usedModel,
      title: `Synthesized "${finalTitle}" (${wordCountCompiled.toLocaleString()} words)`,
      detail: `Integrated ${parsedSections.length} structured sections, ${citedIds.length} inline citations, and ${totalInteractiveVisuals} grounded visuals.`,
      thoughtText: reportRes.thinkingText,
      wordCount: wordCountCompiled,
      citationCount: citedIds.length,
      durationMs: reportRes.durationMs,
    });

    auditorPiece.state = 'working';
    const auditAct = recordLiveActivity(session, {
      agentName: auditorPiece.name,
      role: 'auditor',
      model: auditorPiece.model,
      kind: 'audit',
      status: 'running',
      title: `Auditing ${citedIds.length} inline citations against primary sources`,
      citationCount: citedIds.length,
    });
    appendConversation(auditorPiece, {
      role: 'user',
      kind: 'dispatch',
      title: `Audit request from coordinator & ${leadAuthor.name}`,
      parentAgent: 'coordinator',
      model: auditorPiece.model,
      text: `Adversarially verify all inline [ev-*] claims in "${finalTitle}" (${citedIds.length} cited sources) against verbatim retrieved snippets and deep-read page excerpts.`,
    });
    setStage(
      'auditing',
      `${auditorPiece.name} (${modelNameById.get(auditorPiece.model) || auditorPiece.model}) adversarially auditing ${citedIds.length} inline citations against primary sources...`,
    );

    const auditOutcome = await runAdversarialCitationAudit({
      session,
      reportMarkdown: cleanedReport,
      auditorName: auditorPiece.name,
      auditorModel: auditorPiece.model,
      signal,
    });
    let auditedCitations = auditOutcome.checks;

    auditorPiece.state = 'waiting';
    if (signal.aborted) {
      handleStopped();
      return;
    }

    session.citations = auditedCitations;
    const verifiedCount = auditedCitations.filter((c) => c.verdict === 'verified').length;
    const unauditedCount = auditedCitations.filter((c) => c.verdict === 'unaudited').length;
    const flaggedCount = auditedCitations.filter(
      (c) => c.verdict === 'unsupported' || c.verdict === 'contradicted',
    ).length;

    updateLiveActivity(session, auditAct.id, {
      status: 'done',
      model: auditOutcome.usedModel,
      title: `Audited ${auditedCitations.length} claims (${verifiedCount} verified${flaggedCount > 0 ? `, ${flaggedCount} flagged` : ''}${unauditedCount > 0 ? `, ${unauditedCount} unaudited` : ''})`,
      thoughtText: auditOutcome.thinkingText,
      citationCount: auditedCitations.length,
      durationMs: auditOutcome.durationMs,
    });

    for (const sec of session.sections) {
      sec.status = computeSectionStatusFromChecks(sec, auditedCitations);
    }

    appendConversation(auditorPiece, {
      role: 'assistant',
      kind: 'thinking',
      title: 'Cross-checked claims against primary evidence',
      model: auditOutcome.usedModel,
      durationMs: auditOutcome.durationMs,
      thinkingText:
        auditOutcome.thinkingText ||
        `Inspected ${auditedCitations.length} quantitative and directional claims in "${finalTitle}" against raw retrieved snippets and full-page excerpts. Confirmed ${verifiedCount} exact matches and flagged ${flaggedCount} claim(s) requiring narrower scoping or corroboration.`,
      text: `Completed adversarial verification in ${(auditOutcome.durationMs / 1000).toFixed(1)}s using ${modelNameById.get(auditOutcome.usedModel) || auditOutcome.usedModel}.`,
    });
    appendConversation(auditorPiece, {
      role: 'assistant',
      kind: 'audit_check',
      title: `Audited ${auditedCitations.length} claims (${verifiedCount} verified${flaggedCount > 0 ? `, ${flaggedCount} flagged` : ''})`,
      model: auditOutcome.usedModel,
      durationMs: auditOutcome.durationMs,
      auditItems: auditedCitations.map((c) => ({
        claimText: c.claimText,
        evidenceId: c.evidenceId,
        verdict: c.verdict,
        note: c.auditorNote,
      })),
      text: `Audited ${auditedCitations.length} inline claims: ${verifiedCount} verified, ${flaggedCount} flagged.`,
    });
    appendConversation(auditorPiece, {
      role: 'assistant',
      kind: 'handoff',
      title: 'Submitted audit verdict to coordinator',
      model: auditOutcome.usedModel,
      handoffTarget: 'coordinator',
      handoffArtifactTitle: `Citation Audit Ledger (${verifiedCount}/${auditedCitations.length} verified)`,
      handoffReportMarkdown: auditedCitations
        .slice(0, 8)
        .map((c) => `- **${c.verdict.toUpperCase()}** [${c.evidenceId}]: ${c.claimText} — *${c.auditorNote}*`)
        .join('\n'),
      text: `Returned final verification ledger to coordinator: ${verifiedCount}/${auditedCitations.length} claims verified${flaggedCount > 0 ? `, ${flaggedCount} flagged for scope/nuance review` : ''}.`,
    });

    postBoardInternal(
      session,
      auditorPiece.name,
      `@coordinator [done] Adversarially audited ${auditedCitations.length} claims: ${verifiedCount} verified${flaggedCount > 0 ? `, ${flaggedCount} flagged for closer review` : ''}.`,
      'verification',
      { skipWake: true },
    );

    const flaggedChecks = auditedCitations.filter(
      (c) => c.verdict === 'unsupported' || c.verdict === 'contradicted',
    );
    if (
      modeProfile.runAdversarialRemediation &&
      flaggedChecks.length > 0 &&
      flaggedChecks.length <= 5 &&
      !signal.aborted
    ) {
      leadAuthor.state = 'working';
      const flaggedBrief = flaggedChecks
        .map((c) => {
          const ev = session.evidence.find((e) => e.id === c.evidenceId);
          return `- [${c.evidenceId}] Verdict=${c.verdict.toUpperCase()} · Claim: "${c.claimText}" · Auditor Note: ${c.auditorNote} · Verbatim Source: ${(ev?.fullTextExcerpt || ev?.rawSnippet || 'Not found').slice(0, 260)}`;
        })
        .join('\n');

      appendConversation(leadAuthor, {
        role: 'user',
        kind: 'dispatch',
        title: `Remediation order (${flaggedChecks.length} flagged claim${flaggedChecks.length === 1 ? '' : 's'})`,
        parentAgent: 'coordinator',
        model: leadAuthor.model,
        text: `Surgically tighten or qualify ${flaggedChecks.length} claim(s) flagged by ${auditorPiece.name} so every number and scope matches the verbatim source excerpts.`,
      });
      setStage(
        'auditing',
        `Auditor flagged ${flaggedChecks.length} claim${flaggedChecks.length === 1 ? '' : 's'}. ${leadAuthor.name} applying surgical remediation pass...`,
      );

      try {
        const remediationRes = await callWithBoundedContinuation({
          model: leadAuthor.model || planRes.usedModel,
          thinkingLevel: 'LOW',
          maxOutputTokens: modeProfile.maxOutputTokens,
          signal,
          isSubAgent: true,
          systemInstruction:
            'You are the Chief Research Analyst executing a surgical citation remediation pass. Revise ONLY the specific sentences containing the flagged claims so they strictly match the verbatim evidence snippets (narrow scope, qualify ranges, or drop unsupported assertions). CRITICAL: Preserve ALL headings, ALL Markdown tables, ALL ```council-visual JSON blocks, ALL ```council-figure blocks, and ALL other verified prose unchanged. Return the complete clean Markdown report without wrapping in a ```markdown fence.',
          contents: `Flagged Claims to Remediate:\n${flaggedBrief}\n\nCurrent Report Markdown:\n${session.report.markdown}`,
        });

        const rawRemediated = remediationRes.text
          .replace(/^```(?:markdown|md)?\s*\n/i, '')
          .replace(/\n```\s*$/i, '')
          .trim();

        if (!signal.aborted && rawRemediated.length >= Math.floor(session.report.markdown.length * 0.65)) {
          const reSanitized = sanitizeVisualBlocksInMarkdown(
            rawRemediated,
            validEvidenceIds,
            allowedImageUrls,
          );
          const polishedRemediated = polishAndVerifyReportMarkdown(
            reSanitized.markdown,
            session.evidence.length,
          );
          const remediatedWords = countMarkdownWords(polishedRemediated);
          if (remediationRes.truncated) {
            reportTruncated = true;
          }
          session.report = {
            ...session.report,
            markdown: polishedRemediated,
            updatedAt: nowIso(),
            revision: session.report.revision + 1,
            wordCount: remediatedWords,
            ...(reportTruncated
              ? { truncated: true, truncationWarning: buildTruncationWarning() }
              : { truncated: false, truncationWarning: undefined }),
          };
          try {
            saveReportRevisionSnapshot({
              councilId: session.id,
              revision: session.report.revision,
              markdown: polishedRemediated,
              label: `Post-Remediation (rev ${session.report.revision})`,
              author: leadAuthor.name,
              summary: `Remediated ${flaggedChecks.length} flagged claim(s)`,
            });
          } catch {
            // non-fatal revision snapshot error
          }
          const reSections = splitMarkdownIntoSections(polishedRemediated, leadAuthor.name);
          if (reSections.length > 0) {
            session.sections = reSections;
          }
          remediationApplied = true;

          appendConversation(leadAuthor, {
            role: 'assistant',
            kind: 'handoff',
            title: `Remediated ${flaggedChecks.length} flagged claim${flaggedChecks.length === 1 ? '' : 's'}`,
            model: remediationRes.usedModel,
            durationMs: remediationRes.durationMs,
            handoffTarget: auditorPiece.name,
            handoffArtifactTitle: `Remediated Manuscript (${remediatedWords.toLocaleString()} words)`,
            handoffReportMarkdown: flaggedChecks
              .map((c) => `- Tightened **[${c.evidenceId}]**: ${c.claimText.slice(0, 140)}`)
              .join('\n'),
            text: `Applied surgical scope/citation remediation to ${flaggedChecks.length} claim(s) in ${(remediationRes.durationMs / 1000).toFixed(1)}s and submitted to ${auditorPiece.name} for genuine re-verification.`,
          });
          postBoardInternal(
            session,
            leadAuthor.name,
            `@${auditorPiece.name} [done] Applied surgical remediation to ${flaggedChecks.length} flagged citation(s) (${remediatedWords} words). Ready for re-audit.`,
            'drafting',
            { skipWake: true },
          );

          // Genuinely re-run adversarial citation audit on the remediated draft (never rubber-stamp)
          auditorPiece.state = 'working';
          setStage(
            'auditing',
            `${auditorPiece.name} re-auditing remediated manuscript to verify corrected claims...`,
          );
          try {
            const reAuditOutcome = await runAdversarialCitationAudit({
              session,
              reportMarkdown: polishedRemediated,
              auditorName: auditorPiece.name,
              auditorModel: auditorPiece.model,
              signal,
            });
            auditedCitations = reAuditOutcome.checks;
            session.citations = auditedCitations;
            for (const sec of session.sections) {
              sec.status = computeSectionStatusFromChecks(sec, auditedCitations);
            }
            const reVerified = auditedCitations.filter((c) => c.verdict === 'verified').length;
            const reUnaudited = auditedCitations.filter((c) => c.verdict === 'unaudited').length;
            const reFlagged = auditedCitations.filter(
              (c) => c.verdict === 'unsupported' || c.verdict === 'contradicted',
            ).length;
            appendConversation(auditorPiece, {
              role: 'assistant',
              kind: 'audit_check',
              title: `Post-remediation re-audit: ${reVerified}/${auditedCitations.length} verified${reFlagged > 0 ? `, ${reFlagged} flagged` : ''}${reUnaudited > 0 ? `, ${reUnaudited} unaudited` : ''}`,
              model: reAuditOutcome.usedModel,
              durationMs: reAuditOutcome.durationMs,
              auditItems: auditedCitations.map((c) => ({
                claimText: c.claimText,
                evidenceId: c.evidenceId,
                verdict: c.verdict,
                note: c.auditorNote,
              })),
              text: `Completed post-remediation adversarial re-audit: ${reVerified} verified, ${reFlagged} flagged, ${reUnaudited} unaudited.`,
            });
            postBoardInternal(
              session,
              auditorPiece.name,
              `@coordinator [done] Completed post-remediation re-audit: ${reVerified}/${auditedCitations.length} verified${reFlagged > 0 ? `, ${reFlagged} still flagged` : ''}${reUnaudited > 0 ? `, ${reUnaudited} unaudited` : ''}.`,
              'verification',
              { skipWake: true },
            );
          } finally {
            auditorPiece.state = 'waiting';
          }
        }
      } catch {

      } finally {
        leadAuthor.state = 'waiting';
      }
    }

    const finalVerifiedCount = session.citations.filter((c) => c.verdict === 'verified').length;
    const finalUnauditedCount = session.citations.filter((c) => c.verdict === 'unaudited').length;
    const elapsedMs = Date.now() - runStartMs;
    const scholarlyLine =
      academicPapersIndexed > 0
        ? ` · ${academicPapersIndexed} academic paper${academicPapersIndexed === 1 ? '' : 's'}${citationGraphExpanded > 0 ? ` (+${citationGraphExpanded} via 1-hop graph)` : ''}`
        : '';
    const chaptersLine =
      chaptersDrafted > 0
        ? ` · ${chaptersDrafted} parallel chapter${chaptersDrafted === 1 ? '' : 's'}`
        : '';
    const truncationNotice = reportTruncated
      ? `\n\n> [!WARNING]\n> **Truncation Warning:** ${session.report.truncationWarning}`
      : '';

    if (coordinator) {
      appendConversation(coordinator, {
        role: 'assistant',
        kind: 'handoff',
        title: reportTruncated
          ? 'Delivered manuscript with truncation warning'
          : 'Delivered audited publication to workspace',
        model: coordinator.model,
        durationMs: elapsedMs,
        handoffTarget: 'Report Studio',
        handoffArtifactTitle: `${finalTitle} (${session.report.wordCount.toLocaleString()} words)`,
        handoffReportMarkdown: `Mode: **${modeProfile.label}** (${scoutRoundsCompleted} scout round${scoutRoundsCompleted === 1 ? '' : 's'}) · Assembled by **${leadAuthor.name}** (${modelNameById.get(leadAuthor.model) || leadAuthor.model})${chaptersDrafted > 0 ? ` from ${chaptersDrafted} parallel chapter authors` : ''} and audited by **${auditorPiece.name}** (${modelNameById.get(auditorPiece.model) || auditorPiece.model}).\n- Sources indexed: ${session.evidence.length} (${academicPapersIndexed} academic papers${citationGraphExpanded > 0 ? `, +${citationGraphExpanded} 1-hop citation graph` : ''}, ${totalDeepPagesRead} pages deep-read)\n- Citations verified: ${finalVerifiedCount}/${auditedCitations.length}${finalUnauditedCount > 0 ? ` (${finalUnauditedCount} unaudited)` : ''}${remediationApplied ? ' (remediated & re-audited)' : ''}\n- Interactive visuals: ${totalInteractiveVisuals}${reportTruncated ? `\n- **Warning:** ${session.report.truncationWarning}` : ''}`,
        text: reportTruncated
          ? `Delivered report "${finalTitle}" in ${Math.round(elapsedMs / 1000)}s with truncation warning (hit token ceiling after continuation).`
          : `Delivered final audited report "${finalTitle}" in ${Math.round(elapsedMs / 1000)}s.`,
      });
    }

    postBoardInternal(
      session,
      'coordinator',
      reportTruncated
        ? `[warning] Report "${finalTitle}" reached output token limit even after bounded continuation (${session.report.wordCount} words, ${finalVerifiedCount}/${auditedCitations.length} verified). Manual review or follow-up continuation recommended.`
        : `[done] Delivered final report "${finalTitle}" (${modeProfile.label} · ${session.report.wordCount} words, ${session.evidence.length} sources${scholarlyLine}${chaptersLine}, ${totalDeepPagesRead} pages read, ${finalVerifiedCount}/${auditedCitations.length} audited claims verified${finalUnauditedCount > 0 ? `, ${finalUnauditedCount} unaudited` : ''}) in ${Math.round(elapsedMs / 1000)}s.`,
      'main',
      { skipWake: true },
    );

    logMonitor(
      `Run ${reportTruncated ? 'finished with truncation warning' : 'completed'} (${modeProfile.label}) in ${Math.round(elapsedMs / 1000)}s · ${scoutRoundsCompleted} rounds · ${session.evidence.length} sources (${academicPapersIndexed} papers, +${citationGraphExpanded} 1-hop) · ${totalDeepPagesRead} pages deep-read · ${chaptersDrafted} parallel chapters · ${finalVerifiedCount}/${auditedCitations.length} citations verified${finalUnauditedCount > 0 ? ` · ${finalUnauditedCount} unaudited` : ''}${remediationApplied ? ' · remediation re-audited' : ''}.`,
    );

    const fallbackNotice =
      planRes.fallbackNote || reportRes.fallbackNote
        ? `\n\n*Note: ${planRes.fallbackNote || reportRes.fallbackNote}*`
        : '';

    const visualsSummaryParts: string[] = [];
    if (sanitized.keptVisuals > 0) {
      visualsSummaryParts.push(
        `${sanitized.keptVisuals} interactive visual${sanitized.keptVisuals > 1 ? 's' : ''}`,
      );
    }
    if (sanitized.keptCharts > 0) {
      visualsSummaryParts.push(
        `${sanitized.keptCharts} interactive chart${sanitized.keptCharts > 1 ? 's' : ''}`,
      );
    }
    if (sanitized.keptDiagrams > 0) {
      visualsSummaryParts.push(
        `${sanitized.keptDiagrams} architecture diagram${sanitized.keptDiagrams > 1 ? 's' : ''}`,
      );
    }
    if (sanitized.keptFigures > 0) {
      visualsSummaryParts.push(
        `${sanitized.keptFigures} source figure${sanitized.keptFigures > 1 ? 's' : ''}`,
      );
    }
    const visualsLine =
      visualsSummaryParts.length > 0 ? ` · ${visualsSummaryParts.join(', ')}` : '';

    const completionText =
      `Your ${modeProfile.label.toLowerCase()} report **${finalTitle}** is ready on the right (${session.report.wordCount.toLocaleString()} words · ${session.evidence.length} sources${scholarlyLine} · ${totalDeepPagesRead} full pages read${chaptersLine} · ${finalVerifiedCount}/${auditedCitations.length} claims verified${finalUnauditedCount > 0 ? ` · ${finalUnauditedCount} unaudited` : ''}${remediationApplied ? ' · remediated & re-audited' : ''}${visualsLine}).${truncationNotice}\n\n` +
      `**Tracks covered (${scoutRoundsCompleted} scout round${scoutRoundsCompleted === 1 ? '' : 's'}):** ${topicBranches.map((b) => b.topic).join(' · ')}.\n\n` +
      `Switch between **Document**, **Matrix** (structured source comparison + custom AI columns), and **Review** (multi-perspective peer critique) in the studio bar, or export as \`.md\`, \`.tex\`, \`.bib\`, \`.csv\`, or Print/PDF.${fallbackNotice}`;

    if (assistantMsg) {
      assistantMsg.model = reportRes.usedModel;
      assistantMsg.thinkingLevel = normalizeThinkingLevel(reportRes.usedModel, thinkingLevel);
      assistantMsg.researchMode = researchMode;
      assistantMsg.reportUpdated = true;
      assistantMsg.researchStats = {
        sourcesIndexed: session.evidence.length,
        pagesDeepRead: totalDeepPagesRead,
        gapFillRuns,
        providersUsed: Array.from(providersUsedSet),
        imagesFound: totalImagesFound,
        elapsedMs,
        scoutBriefsCount,
        remediationApplied,
        academicPapersIndexed,
        citationGraphExpanded,
        scoutRoundsCompleted,
        chaptersDrafted,
        matrixRowsCount: session.extractionMatrix?.rows.length ?? 0,
        stormBlindSpotsCount: session.stormRoundtable?.blindSpots.length ?? 0,
      };
    }

    session.lastFailedPrompt = undefined;
    setStage('done', completionText, true);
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
    if (activeRunControllers.get(session.id) === controller) {
      activeRunControllers.delete(session.id);
    }
  }
}

const sessionScopedDocIdsMap = new Map<string, string[]>();
let pendingNextRunScopedDocIds: string[] | undefined;

export function setNextRunScopedDocIds(docIds?: string[]): void {
  const clean = Array.isArray(docIds)
    ? Array.from(new Set(docIds.map((s) => String(s).trim()).filter(Boolean)))
    : [];
  pendingNextRunScopedDocIds = clean.length > 0 ? clean : undefined;
}

export function setSessionScopedDocIds(councilId: string, docIds?: string[]): void {
  const clean = Array.isArray(docIds)
    ? Array.from(new Set(docIds.map((s) => String(s).trim()).filter(Boolean)))
    : [];
  if (clean.length > 0) {
    sessionScopedDocIdsMap.set(councilId, clean);
  } else {
    sessionScopedDocIdsMap.delete(councilId);
  }
}

function launchPipelineAsync(
  session: CouncilSession,
  prompt: string,
  assistantMsgId: string,
  model: string,
  thinkingLevel: ThinkingLevelOption,
  researchMode: ResearchMode,
  isFollowUp: boolean,
  scopedDocIds?: string[],
): void {
  abortActiveRun(session.id);
  const controller = new AbortController();
  activeRunControllers.set(session.id, controller);

  setTimeout(() => {
    runWithModelPolicy(session.modelPolicy, () =>
      runWithTelemetryContext(
        { session, agentName: 'coordinator', stage: 'research' },
        () =>
          executeChatResearchPipeline(
            session,
            prompt,
            assistantMsgId,
            model,
            thinkingLevel,
            researchMode,
            isFollowUp,
            controller,
            scopedDocIds,
          ),
      ),
    ).catch((err) => console.error('Chat research pipeline error:', err));
  }, 40);
}

export function startChatResearchCouncil(params: {
  prompt: string;
  model?: string;
  thinkingLevel?: ThinkingLevelOption;
  providerMode?: ProviderRoutingMode;
  researchMode?: ResearchMode;
  modelPolicy?: SessionModelPolicy;
  scopedDocIds?: string[];
}): CouncilSession {
  const prompt = params.prompt.trim();
  if (!prompt) {
    throw new Error('Please enter a research topic or prompt.');
  }

  const catalogIds = new Set(getModelCatalog().map((m) => m.id));
  const selectedModel = params.model && catalogIds.has(params.model) ? params.model : DEFAULT_MODEL;
  const selectedThinking = normalizeThinkingLevel(selectedModel, params.thinkingLevel);
  const selectedMode = normalizeResearchMode(params.researchMode);

  const initialTitle = deriveCleanTopicTitle(prompt);
  const session = createCouncilSession({
    title: initialTitle,
    researchBrief: prompt,
    model: selectedModel,
    thinkingLevel: selectedThinking,
    providerPolicy: {
      mode: params.providerMode ?? 'auto',
      enabledProviders: [...ALL_RESEARCH_PROVIDERS],
      fallbackToGoogleSearch: true,
    },
    autoRun: false,
    skipPresetWorkers: true,
  });
  session.researchMode = selectedMode;
  if (params.modelPolicy) {
    session.modelPolicy = params.modelPolicy;
  }

  const ts = nowIso();
  const userMsg: ChatMessage = {
    id: uid('chat'),
    role: 'user',
    text: prompt,
    timestamp: ts,
    model: selectedModel,
    thinkingLevel: selectedThinking,
    researchMode: selectedMode,
  };
  const assistantMsg: ChatMessage = {
    id: uid('chat'),
    role: 'assistant',
    text: `${getResearchModeProfile(selectedMode).label} mode · Council Chair is structuring research tracks and anchoring your thesis...`,
    timestamp: ts,
    model: selectedModel,
    thinkingLevel: selectedThinking,
    researchMode: selectedMode,
    stage: 'planning',
  };

  session.chat.push(userMsg, assistantMsg);
  session.orchestrationStage = 'planning';
  broadcastSession(session, { immediate: true });

  const effectiveScopedIds =
    params.scopedDocIds && params.scopedDocIds.length > 0
      ? params.scopedDocIds
      : pendingNextRunScopedDocIds;
  pendingNextRunScopedDocIds = undefined;
  if (effectiveScopedIds && effectiveScopedIds.length > 0) {
    sessionScopedDocIdsMap.set(session.id, effectiveScopedIds);
  }

  launchPipelineAsync(
    session,
    prompt,
    assistantMsg.id,
    selectedModel,
    selectedThinking,
    selectedMode,
    false,
    effectiveScopedIds,
  );
  return session;
}

export function continueChatResearch(
  session: CouncilSession,
  params: {
    prompt: string;
    model?: string;
    thinkingLevel?: ThinkingLevelOption;
    providerMode?: ProviderRoutingMode;
    researchMode?: ResearchMode;
    scopedDocIds?: string[];
  },
): CouncilSession {
  const prompt = params.prompt.trim();
  if (!prompt) {
    throw new Error('Message cannot be empty.');
  }

  const catalogIds = new Set(getModelCatalog().map((m) => m.id));
  const selectedModel = params.model && catalogIds.has(params.model) ? params.model : session.defaultModel;
  const selectedThinking = normalizeThinkingLevel(
    selectedModel,
    params.thinkingLevel ?? session.defaultThinkingLevel,
  );
  const selectedMode = normalizeResearchMode(params.researchMode ?? session.researchMode);

  session.defaultModel = selectedModel;
  session.defaultThinkingLevel = selectedThinking;
  session.researchMode = selectedMode;
  if (params.providerMode) {
    session.providerPolicy = {
      ...session.providerPolicy,
      mode: params.providerMode,
    };
  }
  session.status = 'active';
  session.orchestrationStage = 'planning';

  const ts = nowIso();
  const userMsg: ChatMessage = {
    id: uid('chat'),
    role: 'user',
    text: prompt,
    timestamp: ts,
    model: selectedModel,
    thinkingLevel: selectedThinking,
    researchMode: selectedMode,
  };
  const assistantMsg: ChatMessage = {
    id: uid('chat'),
    role: 'assistant',
    text: `${getResearchModeProfile(selectedMode).label} mode · Council Chair is analyzing your follow-up instruction and dispatching scouts...`,
    timestamp: ts,
    model: selectedModel,
    thinkingLevel: selectedThinking,
    researchMode: selectedMode,
    stage: 'planning',
  };

  session.chat.push(userMsg, assistantMsg);
  broadcastSession(session, { immediate: true });

  const effectiveScopedIds =
    params.scopedDocIds && params.scopedDocIds.length > 0
      ? params.scopedDocIds
      : sessionScopedDocIdsMap.get(session.id);
  if (params.scopedDocIds) {
    setSessionScopedDocIds(session.id, params.scopedDocIds);
  }

  launchPipelineAsync(
    session,
    prompt,
    assistantMsg.id,
    selectedModel,
    selectedThinking,
    selectedMode,
    true,
    effectiveScopedIds,
  );
  return session;
}

export function stopChatResearch(session: CouncilSession): CouncilSession {
  abortActiveRun(session.id);
  for (const m of session.members) {
    if (m.state === 'working') m.state = 'waiting';
  }
  const lastAssistant = [...session.chat].reverse().find((m) => m.role === 'assistant');
  if (
    lastAssistant &&
    (lastAssistant.stage === 'planning' ||
      lastAssistant.stage === 'researching' ||
      lastAssistant.stage === 'synthesizing' ||
      lastAssistant.stage === 'auditing')
  ) {
    lastAssistant.stage = 'stopped';
    lastAssistant.text =
      'Research run stopped. You can edit your message above and resend, or click Retry to resume.';
  }
  session.orchestrationStage = 'stopped';
  session.updatedAt = nowIso();
  rebuildNarratorView(session);
  broadcastSession(session, { immediate: true });
  return session;
}

export function editChatMessageAndResend(
  session: CouncilSession,
  messageId: string,
  params: {
    prompt: string;
    model?: string;
    thinkingLevel?: ThinkingLevelOption;
    providerMode?: ProviderRoutingMode;
    researchMode?: ResearchMode;
  },
): CouncilSession {
  const prompt = params.prompt.trim();
  if (!prompt) {
    throw new Error('Edited message cannot be empty.');
  }

  const idx = session.chat.findIndex((m) => m.id === messageId && m.role === 'user');
  if (idx === -1) {
    throw new Error('User message not found.');
  }

  abortActiveRun(session.id);

  const catalogIds = new Set(getModelCatalog().map((m) => m.id));
  const selectedModel = params.model && catalogIds.has(params.model) ? params.model : session.defaultModel;
  const selectedThinking = normalizeThinkingLevel(
    selectedModel,
    params.thinkingLevel ?? session.defaultThinkingLevel,
  );
  const selectedMode = normalizeResearchMode(
    params.researchMode ?? session.chat[idx]?.researchMode ?? session.researchMode,
  );

  session.defaultModel = selectedModel;
  session.defaultThinkingLevel = selectedThinking;
  session.researchMode = selectedMode;
  if (params.providerMode) {
    session.providerPolicy = {
      ...session.providerPolicy,
      mode: params.providerMode,
    };
  }

  const isFirstTurn = idx === 0;
  if (isFirstTurn) {
    session.researchBrief = prompt;
    session.title = deriveCleanTopicTitle(prompt);
  }

  const ts = nowIso();
  const updatedUserMsg: ChatMessage = {
    ...session.chat[idx],
    text: prompt,
    timestamp: ts,
    model: selectedModel,
    thinkingLevel: selectedThinking,
    researchMode: selectedMode,
  };
  const newAssistantMsg: ChatMessage = {
    id: uid('chat'),
    role: 'assistant',
    text: `${getResearchModeProfile(selectedMode).label} mode · Re-planning research tracks with your updated prompt...`,
    timestamp: ts,
    model: selectedModel,
    thinkingLevel: selectedThinking,
    researchMode: selectedMode,
    stage: 'planning',
  };

  session.chat = [...session.chat.slice(0, idx), updatedUserMsg, newAssistantMsg];
  session.status = 'active';
  session.orchestrationStage = 'planning';
  session.updatedAt = ts;
  rebuildNarratorView(session);
  broadcastSession(session, { immediate: true });

  launchPipelineAsync(
    session,
    prompt,
    newAssistantMsg.id,
    selectedModel,
    selectedThinking,
    selectedMode,
    !isFirstTurn,
  );
  return session;
}

export function retryChatMessage(
  session: CouncilSession,
  messageId: string,
  params?: {
    model?: string;
    thinkingLevel?: ThinkingLevelOption;
    providerMode?: ProviderRoutingMode;
    researchMode?: ResearchMode;
  },
): CouncilSession {
  let userIdx = session.chat.findIndex((m) => m.id === messageId && m.role === 'user');
  if (userIdx === -1) {
    const assistIdx = session.chat.findIndex((m) => m.id === messageId && m.role === 'assistant');
    if (assistIdx > 0 && session.chat[assistIdx - 1]?.role === 'user') {
      userIdx = assistIdx - 1;
    }
  }
  if (userIdx === -1) {
    throw new Error('Message to retry was not found.');
  }

  const userMsg = session.chat[userIdx];
  return editChatMessageAndResend(session, userMsg.id, {
    prompt: userMsg.text,
    model: params?.model ?? session.defaultModel,
    thinkingLevel: params?.thinkingLevel ?? session.defaultThinkingLevel,
    providerMode: params?.providerMode ?? session.providerPolicy.mode,
    researchMode: params?.researchMode ?? userMsg.researchMode ?? session.researchMode,
  });
}

export function exportManuscriptMarkdown(session: CouncilSession): string {
  if (session.report?.markdown?.trim()) {
    return session.report.markdown.endsWith('\n') ? session.report.markdown : `${session.report.markdown}\n`;
  }
  const ordered = [...session.sections].sort((a, b) => a.order - b.order);
  const header = `# ${session.title}\n\n> Generated by \`/council\` · ${session.sections.length} sections · ${session.evidence.length} grounded sources · ${session.citations.filter((c) => c.verdict === 'verified').length}/${session.citations.length} citations verified\n\n---\n\n`;
  const body = ordered.map((s) => s.content.trim()).join('\n\n---\n\n');
  const refsHeader = `\n\n---\n\n## Grounded Reference Ledger\n\n`;
  const refsBody = session.evidence
    .map(
      (e) =>
        `- **[${e.id}]** ${e.title} (${e.provider}) — ${e.url}${e.publishedDate ? ` · ${e.publishedDate}` : ''}`,
    )
    .join('\n');
  return header + body + refsHeader + refsBody + '\n';
}

export async function wakeAllCouncilPieces(
  session: CouncilSession,
  directive?: string,
): Promise<{ woken: string[]; session: CouncilSession }> {
  const targets = session.members.filter(
    (m) =>
      m.state !== 'killed' &&
      m.state !== 'working' &&
      !isSystemObserver(m.name) &&
      m.name !== 'coordinator',
  );

  if (targets.length === 0) {
    return { woken: [], session };
  }

  const mentions = targets.map((m) => `@${m.name}`).join(' ');
  const body =
    directive?.trim() ||
    'Coordinate parallel status check: verify your assigned track evidence, reconcile any open citation flags, and post [done].';

  postBoardInternal(session, 'coordinator', `${mentions} ${body}`, 'main', {
    skipWake: true,
  });

  const wokenNames = targets.map((m) => m.name);
  for (const name of wokenNames) {
    triggerManualMemberRun(session.id, name);
  }

  rebuildNarratorView(session);
  saveCouncilSession(session);
  broadcastSession(session);
  return { woken: wokenNames, session };
}

export async function runManualCitationAuditPass(session: CouncilSession): Promise<{
  checkedCount: number;
  verifiedCount: number;
  flaggedCount: number;
  session: CouncilSession;
}> {
  const reportMarkdown = session.report?.markdown?.trim() ?? '';
  if (!reportMarkdown) {
    throw new Error('No report content available to audit yet.');
  }

  let auditorPiece = session.members.find((m) => m.role === 'auditor' && m.state !== 'killed');
  if (!auditorPiece) {
    auditorPiece = addPieceToCouncil(session, {
      name: 'auditor-chief',
      role: 'auditor',
      title: 'Citation Auditor',
      brief:
        'Adversarially verify inline [ev-*] citations against raw retrieved web and Knowledge Vault evidence.',
      model: FAST_MODEL,
      channels: ['verification', 'drafting'],
      addedBy: 'coordinator',
      skipWake: true,
    })[0];
  }

  auditorPiece.state = 'working';
  appendConversation(auditorPiece, {
    role: 'user',
    kind: 'dispatch',
    title: 'On-demand citation audit from coordinator',
    parentAgent: 'coordinator',
    model: auditorPiece.model,
    text: `Run full adversarial citation verification pass across "${session.title}" against ${session.evidence.length} indexed sources.`,
  });
  broadcastSession(session);

  try {
    const controller = new AbortController();
    const auditOutcome = await runWithTelemetryContext(
      { session, agentName: auditorPiece.name, stage: 'citation_audit' },
      () =>
        runAdversarialCitationAudit({
          session,
          reportMarkdown,
          auditorName: auditorPiece.name,
          auditorModel: auditorPiece.model,
          signal: controller.signal,
        }),
    );
    const audited = auditOutcome.checks;
    session.citations = audited;

    const verifiedCount = audited.filter((c) => c.verdict === 'verified').length;
    const flaggedCount = audited.filter(
      (c) => c.verdict === 'unsupported' || c.verdict === 'contradicted',
    ).length;

    for (const sec of session.sections) {
      sec.status = computeSectionStatusFromChecks(sec, audited);
    }

    appendConversation(auditorPiece, {
      role: 'assistant',
      kind: 'thinking',
      title: 'Cross-checked manuscript claims',
      model: auditOutcome.usedModel,
      durationMs: auditOutcome.durationMs,
      thinkingText:
        auditOutcome.thinkingText ||
        `Audited ${audited.length} inline citations against retrieved snippets and deep-read excerpts (${verifiedCount} verified, ${flaggedCount} flagged).`,
      text: `Completed adversarial verification in ${(auditOutcome.durationMs / 1000).toFixed(1)}s.`,
    });
    appendConversation(auditorPiece, {
      role: 'assistant',
      kind: 'audit_check',
      title: `Audited ${audited.length} claims (${verifiedCount} verified${flaggedCount > 0 ? `, ${flaggedCount} flagged` : ''})`,
      model: auditOutcome.usedModel,
      durationMs: auditOutcome.durationMs,
      auditItems: audited.map((c) => ({
        claimText: c.claimText,
        evidenceId: c.evidenceId,
        verdict: c.verdict,
        note: c.auditorNote,
      })),
      text: `On-demand adversarial citation audit complete: ${verifiedCount}/${audited.length} verified${flaggedCount > 0 ? `, ${flaggedCount} flagged for closer review` : ''}.`,
    });
    appendConversation(auditorPiece, {
      role: 'assistant',
      kind: 'handoff',
      title: 'Submitted audit verdict to coordinator',
      model: auditOutcome.usedModel,
      handoffTarget: 'coordinator',
      handoffArtifactTitle: `On-Demand Audit Ledger (${verifiedCount}/${audited.length} verified)`,
      handoffReportMarkdown: audited
        .slice(0, 8)
        .map((c) => `- **${c.verdict.toUpperCase()}** [${c.evidenceId}]: ${c.claimText} — *${c.auditorNote}*`)
        .join('\n'),
      text: `Submitted updated verification ledger (${verifiedCount}/${audited.length} verified) to coordinator.`,
    });

    postBoardInternal(
      session,
      auditorPiece.name,
      `@coordinator [done] Completed on-demand adversarial audit across ${audited.length} claims: ${verifiedCount} verified${flaggedCount > 0 ? `, ${flaggedCount} flagged for nuance/corroboration` : ''}.`,
      'verification',
      { skipWake: true },
    );

    return {
      checkedCount: audited.length,
      verifiedCount,
      flaggedCount,
      session,
    };
  } finally {
    auditorPiece.state = 'waiting';
    rebuildNarratorView(session);
    saveCouncilSession(session);
    broadcastSession(session);
  }
}

export async function reallocateCouncilSubAgentModels(
  session: CouncilSession,
  preferredModel?: string,
): Promise<{
  plan: SubAgentAllocationPlan;
  session: CouncilSession;
}> {
  const liveCatalog = await refreshLiveModelCatalog();
  const exhaustedIds = liveCatalog.models
    .filter((m) => isGeminiModelExhausted(m.id))
    .map((m) => m.id);

  const activeMembers = session.members.filter((m) => m.state !== 'killed');
  const plan = allocateSubAgentModels({
    catalog: liveCatalog.models,
    geminiConfigured: liveCatalog.geminiConfigured,
    subqConfigured: liveCatalog.subqConfigured,
    coarenaConfigured: liveCatalog.coarenaConfigured,
    crowllmConfigured: liveCatalog.crowllmConfigured,
    preferredCoordinatorModel: preferredModel || session.defaultModel,
    exhaustedModelIds: exhaustedIds,
    modelPolicy: session.modelPolicy,
    subAgents: activeMembers.map((m) => ({
      name: m.name,
      role: m.role,
      title: m.title,
    })),
  });

  if (plan.availablePool.length > 0) {
    const byAgent = new Map(plan.assignmentList.map((a) => [a.agentName, a]));
    for (const m of activeMembers) {
      const assigned = byAgent.get(m.name);
      if (assigned) {
        m.model = assigned.model;
        m.modelRationale = assigned.rationale;
      }
      if (m.name !== 'coordinator' && !m.parentAgent) {
        m.parentAgent = m.addedBy && m.addedBy !== 'user' ? m.addedBy : 'coordinator';
      }
    }

    const coordinator = session.members.find((m) => m.name === 'coordinator');
    if (coordinator) {
      appendConversation(coordinator, {
        role: 'assistant',
        kind: 'model_selection',
        title: `Re-allocated sub-agent models (${plan.availablePool.length} configured)`,
        model: coordinator.model,
        text: plan.summary,
        modelPool: plan.availablePool.map((m) => ({
          id: m.id,
          shortLabel: m.shortLabel,
          provider: m.provider,
          tier: m.tier,
        })),
        modelAssignments: plan.assignmentList.map((a) => ({
          agentName: a.agentName,
          role: a.role,
          model: a.model,
          shortLabel: a.shortLabel,
          provider: a.provider,
          rationale: a.rationale,
        })),
      });
    }
    session.updatedAt = nowIso();
    rebuildNarratorView(session);
    saveCouncilSession(session);
    broadcastSession(session);
  }

  return { plan, session };
}

export function exportSessionScholarly(
  session: CouncilSession,
  format: 'md' | 'bib' | 'tex' | 'csv',
): { content: string; contentType: string; filename: string } {
  const safeId = validateSafeSlug(session.id) || 'council-report';
  if (format === 'bib') {
    const { bibtex } = exportEvidenceToBibTeX(session.evidence, session.report.title || session.title);
    return {
      content: bibtex,
      contentType: 'application/x-bibtex; charset=utf-8',
      filename: `${safeId}-references.bib`,
    };
  }
  if (format === 'tex') {
    const tex = exportReportToLaTeX(session);
    return {
      content: tex,
      contentType: 'application/x-tex; charset=utf-8',
      filename: `${safeId}-manuscript.tex`,
    };
  }
  if (format === 'csv') {
    const matrix =
      session.extractionMatrix && session.extractionMatrix.rows.length > 0
        ? session.extractionMatrix
        : buildFallbackExtractionMatrix(session.evidence);
    const csv = exportExtractionMatrixToCsv(matrix, session.evidence);
    return {
      content: csv,
      contentType: 'text/csv; charset=utf-8',
      filename: `${safeId}-evidence-matrix.csv`,
    };
  }
  return {
    content: exportManuscriptMarkdown(session),
    contentType: 'text/markdown; charset=utf-8',
    filename: `${safeId}-report.md`,
  };
}

export async function runSessionMatrixExtraction(
  session: CouncilSession,
  customColumns?: Array<{ id?: string; label: string; description?: string; isCustom?: boolean }>,
): Promise<{ matrix: import('../src/council/types').EvidenceExtractionMatrix; session: CouncilSession }> {
  const liveCatalog = await refreshLiveModelCatalog();
  const preferredModel =
    liveCatalog.models.find((m) => m.id === FAST_MODEL && m.available)?.id ||
    session.defaultModel ||
    DEFAULT_MODEL;

  const formattedCols =
    customColumns && customColumns.length > 0
      ? customColumns.map((c, idx) => ({
          id:
            (c.id || c.label)
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '_')
              .replace(/^_|_$/g, '') || `col_${idx + 1}`,
          label: c.label.trim().slice(0, 64),
          description: (c.description || `Extract ${c.label.trim()}`).trim().slice(0, 180),
          isCustom: Boolean(c.isCustom),
        }))
      : session.extractionMatrix?.columns;

  const matrix = await runWithTelemetryContext(
    { session, agentName: 'extractor', stage: 'matrix_extraction' },
    () =>
      extractEvidenceMatrixWithLLM({
        topic: session.title,
        mainThesis: session.view?.goal?.line,
        evidence: session.evidence,
        columns: formattedCols,
        existingMatrix: session.extractionMatrix,
        model: preferredModel,
        callModel: (p) => callGeminiWithThinkingFallback(p),
      }),
  );

  session.extractionMatrix = matrix;
  session.updatedAt = nowIso();
  saveCouncilSession(session);
  broadcastSession(session);
  return { matrix, session };
}

export async function addSessionMatrixCustomColumn(
  session: CouncilSession,
  column: { label: string; description?: string },
): Promise<{ matrix: import('../src/council/types').EvidenceExtractionMatrix; session: CouncilSession }> {
  const liveCatalog = await refreshLiveModelCatalog();
  const preferredModel =
    liveCatalog.models.find((m) => m.id === FAST_MODEL && m.available)?.id ||
    session.defaultModel ||
    DEFAULT_MODEL;

  const matrix = await runWithTelemetryContext(
    { session, agentName: 'extractor', stage: 'matrix_column' },
    () =>
      addCustomColumnWithLLM({
        existingMatrix: session.extractionMatrix,
        topic: session.title,
        evidence: session.evidence,
        label: column.label,
        description: column.description,
        model: preferredModel,
        callModel: (p) => callGeminiWithThinkingFallback(p),
      }),
  );

  session.extractionMatrix = matrix;
  session.updatedAt = nowIso();
  saveCouncilSession(session);
  broadcastSession(session);
  return { matrix, session };
}

export async function runSessionStormRoundtable(
  session: CouncilSession,
  focusPrompt?: string,
  customPersonas?: import('../src/council/types').CustomStormPersona[],
): Promise<{ roundtable: import('../src/council/types').StormRoundtableData; session: CouncilSession }> {
  const liveCatalog = await refreshLiveModelCatalog();
  const exhaustedIds = liveCatalog.models
    .filter((m) => isGeminiModelExhausted(m.id))
    .map((m) => m.id);
  const alloc = allocateSubAgentModels({
    catalog: liveCatalog.models,
    geminiConfigured: liveCatalog.geminiConfigured,
    subqConfigured: liveCatalog.subqConfigured,
    coarenaConfigured: liveCatalog.coarenaConfigured,
    crowllmConfigured: liveCatalog.crowllmConfigured,
    preferredCoordinatorModel: session.defaultModel,
    exhaustedModelIds: exhaustedIds,
    modelPolicy: session.modelPolicy,
    subAgents: [
      { name: 'critic-1', role: 'auditor', title: 'Critic 1' },
      { name: 'critic-2', role: 'auditor', title: 'Critic 2' },
      { name: 'critic-3', role: 'auditor', title: 'Critic 3' },
    ],
  });

  const personaModels = Array.from(
    new Set(
      [
        ...alloc.availablePool.map((m) => m.id),
        session.defaultModel || DEFAULT_MODEL,
      ].filter(Boolean),
    ),
  );
  const synthesisModel =
    liveCatalog.models.find((m) => m.id === FAST_MODEL && m.available)?.id ||
    session.defaultModel ||
    DEFAULT_MODEL;

  const lastTopicPlan = [...session.chat]
    .reverse()
    .find((m) => m.topicPlan?.branches?.length)?.topicPlan;

  const roundtable = await runWithTelemetryContext(
    { session, agentName: 'storm-panel', stage: 'storm_roundtable' },
    () =>
      runStormPeerReviewWithLLM({
        topic: session.title,
        mainThesis: lastTopicPlan?.mainThesis || session.view?.goal?.line || session.researchBrief,
        branches: lastTopicPlan?.branches ?? [],
        reportExcerpt: session.report.markdown,
        evidence: session.evidence,
        focusPrompt,
        personaModels,
        synthesisModel,
        customPersonas: customPersonas && customPersonas.length > 0 ? customPersonas : session.customStormPersonas,
        callModel: (p) => callGeminiWithThinkingFallback(p),
      }),
  );

  session.stormRoundtable = roundtable;
  session.updatedAt = nowIso();
  postBoardInternal(
    session,
    'coordinator',
    `Completed on-demand STORM peer-review roundtable (${roundtable.personas.length} expert critics → ${roundtable.blindSpots.length} blind spots, ${roundtable.unresolvedTensions.length} tensions).`,
    'verification',
    { skipWake: true },
  );
  saveCouncilSession(session);
  broadcastSession(session);
  return { roundtable, session };
}

/**
 * Shared telemetry-tracked model caller for Phase 2 routes (Epistemic Auditor, PRISMA, Matrix, STORM, Copilot).
 */
export async function callCouncilStructuredModel(
  session: CouncilSession,
  params: StructuredModelCallParams,
  agentName = 'phase2-agent',
  stage = 'phase2',
): Promise<StructuredModelCallResult> {
  return runWithModelPolicy(session.modelPolicy, () =>
    runWithTelemetryContext({ session, agentName, stage }, () =>
      callGeminiWithThinkingFallback(params),
    ),
  );
}

/**
 * Persists a mutated CouncilSession and broadcasts it to all SSE subscribers.
 */
export function persistAndBroadcastSession(session: CouncilSession, immediate = true): CouncilSession {
  session.updatedAt = nowIso();
  rebuildNarratorView(session);
  saveCouncilSession(session);
  broadcastSession(session, { immediate });
  return session;
}

/**
 * Runs Phase 2 Epistemic Enrichment (Source Tiering, Crossmark/OpenAlex Retraction Check, Citation Stance) on a session.
 */
export async function enrichSessionEpistemicMetadata(
  session: CouncilSession,
  options?: { checkRetractions?: boolean; classifyStance?: boolean },
): Promise<{
  session: CouncilSession;
  enrichedCount: number;
  retractedCount: number;
  tierBreakdown: Record<1 | 2 | 3 | 4, number>;
}> {
  let records = [...session.evidence];

  if (options?.checkRetractions !== false) {
    const ret = await verifyRetractionsForEvidence(records);
    records = ret.evidence;
  }

  const filtered = filterEvidenceByEpistemicPolicy(records, Boolean(session.blockTier4Sources));
  records = filtered.all;

  if (options?.classifyStance !== false) {
    records = classifyCitationStanceAcrossCorpus(records);
  }

  session.evidence = records;
  persistAndBroadcastSession(session, true);
  return {
    session,
    enrichedCount: records.length,
    retractedCount: records.filter((e) => e.isRetracted).length,
    tierBreakdown: filtered.tierBreakdown,
  };
}

/**
 * Runs Phase 2 Full-Manuscript Claim-Level NLI Audit across 100% of the report.
 */
export async function runSessionFullNliAudit(
  session: CouncilSession,
  modelOverride?: string,
): Promise<{
  session: CouncilSession;
  checks: import('../src/council/types').CitationCheck[];
  summary: import('./epistemicEngine').FullManuscriptAuditSummary;
}> {
  const markdown = session.report?.markdown?.trim() ?? '';
  if (!markdown) {
    throw new Error('No report content available to audit yet.');
  }

  const liveCatalog = await refreshLiveModelCatalog();
  const preferredModel =
    modelOverride ||
    liveCatalog.models.find((m) => m.id === FAST_MODEL && m.available)?.id ||
    session.defaultModel ||
    DEFAULT_MODEL;

  const result = await runFullManuscriptClaimAudit({
    markdown,
    evidence: session.evidence,
    model: preferredModel,
    blockTier4Sources: Boolean(session.blockTier4Sources),
    callModel: (p) => callCouncilStructuredModel(session, p, 'epistemic-auditor', 'full_nli_audit'),
  });

  session.citations = result.checks;
  postBoardInternal(
    session,
    'auditor-chief',
    `Completed Full-Manuscript NLI Audit (${result.summary.total} claims: ${result.summary.verified} verified, ${result.summary.partiallySupported} partial, ${result.summary.contradicted} contradicted, ${result.summary.unsupported} unsupported, ${result.summary.unaudited} unaudited).`,
    'verification',
    { skipWake: true },
  );
  persistAndBroadcastSession(session, true);

  return {
    session,
    checks: result.checks,
    summary: result.summary,
  };
}

