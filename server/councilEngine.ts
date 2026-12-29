import type { Response } from 'express';
import type {
  AgentTurnEntry,
  BoardMessage,
  ChatMessage,
  CouncilMember,
  CouncilSession,
  CouncilSummary,
  CustomStormPersona,
  EvidenceRecord,
  MemberRole,
  ModelCatalogEntry,
  ProviderRoutingMode,
  ProviderRoutingPolicy,
  ResearchMode,
  RoutingPresetId,
  SessionModelPolicy,
  SessionUsageSummary,
  ThinkingLevelOption,
} from '../src/council/types';
import {
  countMarkdownWords,
  deriveCleanTopicTitle,
  evaluateMonitorTick,
  isMonitorName,
  isSystemObserver,
  normalizeThinkingLevel,
  roleToChessPiece,
  validateSafeSlug,
} from '../src/council/protocol';
import {
  cancelPendingWorkspaceSave,
  deleteCouncilWorkspace,
  ensureSeedCouncil,
  getWorkspacesRoot,
  listCouncilSummaries,
  loadCouncilSession,
  loadDefaultPrefs,
  saveCouncilSession,
  scheduleCouncilSessionSave,
  scheduleSaveCouncilSession,
} from './workspaceStore';
import {
  forkChatBranchFromMessage,
  generateUniqueCouncilId,
  getRunCheckpoint,
  getSessionStreamSeqFromDb,
  hasCouncilSessionInDb,
  listActiveMonitorCouncilIds,
  recoverInterruptedRunsOnStartup,
  saveCouncilSessionToDb,
  setCouncilBudgetCapInDb,
  setSessionStreamSeqInDb,
  upsertRunCheckpoint,
  type CrashRecoveryReport,
} from './chatsDb';
import { pruneExpiredStepTraces } from './engine/runObserver';
import { structuredLogger } from './structuredLogger';
import { migrateLegacyWorkspacesOnStartup } from './legacySessionMigrator';
import { getExtractionQueueStore } from './extractionQueue';
import { deleteDiscoveryRunsForCouncil } from './discoveryAuditLog';
import { isProviderConfigured } from './researchMesh';
import { getResearchModeProfile, normalizeResearchMode } from '../src/council/researchMode';
import { getProviderFromModelId, isNonGeminiModelId } from '../src/council/modelCapabilities';
import { sanitizeChatOutput, sanitizeReportMarkdown } from '../src/council/outputSanitizer';
import { getCachedModelCatalog } from './modelCatalog';
import { deleteCouncilRevisions, saveReportRevisionSnapshot } from './revisionsDb';
import { runWithModelPolicy } from './coarenaFetchInterceptor';
import {
  getSameProviderChatFallbackModels,
  isKnownNonChatModelId,
  isLlmProviderConfigured,
} from './llmProviderClient';
import { clearSessionUsageCache, getCouncilUsageSummary, getSessionUsageSummary, setSessionBudgetCap } from './costLedger';
import { normalizeRoutingPreset } from './engine/costQualityRouter';
import { createSseSessionHub } from './engine/sseDiff';
import type { LibraryDocumentDetailFull } from './libraryDb';
import {
  ALL_RESEARCH_PROVIDERS,
  DEFAULT_MODEL,
  FAST_MODEL,
  hydrateSessionUsage,
  nowIso,
  runWithTelemetryContext,
  setTelemetryBroadcastCallback,
  uid,
} from './engine/engineUtils';
import {
  appendConversation,
  postBoardInternal,
  rebuildNarratorView,
  recordLiveActivity,
  setBoardRuntimeCallbacks,
  updateLiveActivity,
} from './engine/narratorAndActivity';
import { runMemberTurnWithDeps } from './engine/memberTools';
import { executeChatResearchPipeline, type ChatResearchPipelineOptions } from './engine/chatResearchPipeline';
import {
  classifyChatIntent,
  normalizeChatRoutingMode,
  type ChatMessageRoutingMeta,
  type ChatRouteIntent,
  type ChatRoutingMode,
  type ClassifiedChatIntent,
} from './engine/chatIntentRouter';
import {
  applySurgicalSectionUpdate,
  attachRoutingMeta,
  handleChatQa,
  handleReportEdit,
  handleTargetedResearchAppend,
  validateAndNormalizeVisualBlock,
  type ChatMessageWithRoutingMeta,
  type ReportUpdateDeps,
} from './engine/reportUpdateHandler';
import {
  addSessionMatrixCustomColumn as addSessionMatrixCustomColumnImpl,
  callCouncilStructuredModel,
  enrichSessionEpistemicMetadata as enrichSessionEpistemicMetadataImpl,
  exportManuscriptMarkdown,
  exportSessionScholarly,
  reallocateCouncilSubAgentModels as reallocateCouncilSubAgentModelsImpl,
  runManualCitationAuditPass as runManualCitationAuditPassImpl,
  runSessionFullNliAudit as runSessionFullNliAuditImpl,
  runSessionMatrixExtraction as runSessionMatrixExtractionImpl,
  runSessionStormRoundtable as runSessionStormRoundtableImpl,
  wakeAllCouncilPieces as wakeAllCouncilPiecesImpl,
} from './engine/scholarlyOps';

export {
  recordLiveActivity,
  updateLiveActivity,
  rebuildNarratorView,
  exportManuscriptMarkdown,
  exportSessionScholarly,
  callCouncilStructuredModel,
  classifyChatIntent,
  normalizeChatRoutingMode,
  applySurgicalSectionUpdate,
  validateAndNormalizeVisualBlock,
  handleChatQa,
  handleReportEdit,
  handleTargetedResearchAppend,
  type ChatMessageRoutingMeta,
  type ChatRouteIntent,
  type ChatRoutingMode,
  type ClassifiedChatIntent,
  type ChatMessageWithRoutingMeta,
  type ReportUpdateDeps,
};
export { parseAndEnsureResearchPlan, type ResearchPlanSchemaOutput } from './engine/researchPlan';
export {
  stitchContinuationText,
  callWithBoundedContinuation,
  type ModelGenerationParams,
  type ModelGenerationResult,
} from './engine/modelGateway';
export {
  polishAndVerifyReportMarkdown,
  extractCitedEvidenceIds,
  splitReportIntoAuditChunks,
  runAdversarialCitationAudit,
} from './engine/auditAndPolish';

export const DEFAULT_MAX_HOT_SESSIONS = 16;
let maxHotSessions = DEFAULT_MAX_HOT_SESSIONS;

const sessionsMap = new Map<string, CouncilSession>();
const sseHub = createSseSessionHub({
  onSeqAdvance: (councilId, seq) => {
    try {
      setSessionStreamSeqInDb(councilId, seq);
    } catch {}
  },
});
const activeTurnLocks = new Set<string>();
const monitorTimers = new Map<string, NodeJS.Timeout>();
const pendingWakeQueues = new Map<string, Set<string>>();
const activeRunControllers = new Map<string, AbortController>();
const activeRuns = new Map<string, { runId: string; controller: AbortController }>();
const sessionTimers = new Map<string, Set<NodeJS.Timeout>>();
const sessionLocks = new Map<string, Promise<unknown>>();
const sessionAuxControllers = new Map<string, Set<AbortController>>();
const sessionScopedDocIdsMap = new Map<string, string[]>();
let pendingNextRunScopedDocIds: string[] | undefined;

export function isActiveRun(councilId: string, runId: string): boolean {
  const active = activeRuns.get(councilId);
  return Boolean(active && active.runId === runId && !active.controller.signal.aborted);
}

export async function withSessionLock<T>(
  councilId: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  const prev = sessionLocks.get(councilId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate);
  sessionLocks.set(councilId, tail);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (sessionLocks.get(councilId) === tail) {
      sessionLocks.delete(councilId);
    }
  }
}

function trackSessionTimer(councilId: string, timer: NodeJS.Timeout): NodeJS.Timeout {
  let set = sessionTimers.get(councilId);
  if (!set) {
    set = new Set();
    sessionTimers.set(councilId, set);
  }
  set.add(timer);
  return timer;
}

function untrackSessionTimer(councilId: string, timer: NodeJS.Timeout): void {
  const set = sessionTimers.get(councilId);
  if (set) {
    set.delete(timer);
    if (set.size === 0) sessionTimers.delete(councilId);
  }
}

function clearSessionTimers(councilId: string): void {
  const set = sessionTimers.get(councilId);
  if (!set) return;
  for (const timer of Array.from(set)) {
    clearTimeout(timer);
  }
  set.clear();
  sessionTimers.delete(councilId);
}

function isActiveOrchestrationStage(stage: CouncilSession['orchestrationStage'] | undefined): boolean {
  return (
    stage === 'planning' ||
    stage === 'researching' ||
    stage === 'synthesizing' ||
    stage === 'auditing'
  );
}

function isSessionHotPinned(councilId: string, session?: CouncilSession): boolean {
  if (activeRunControllers.has(councilId)) return true;
  const aux = sessionAuxControllers.get(councilId);
  if (aux && aux.size > 0) return true;
  const lockPrefix = `${councilId}:`;
  for (const key of activeTurnLocks) {
    if (key.startsWith(lockPrefix)) return true;
  }
  if (session && isActiveOrchestrationStage(session.orchestrationStage)) return true;
  return false;
}

function evictLruSessionsIfNeeded(): void {
  if (sessionsMap.size <= maxHotSessions) return;
  for (const [id, candidate] of Array.from(sessionsMap.entries())) {
    if (sessionsMap.size <= maxHotSessions) break;
    if (isSessionHotPinned(id, candidate)) continue;
    try {
      saveCouncilSessionToDb(candidate);
    } catch (err) {
      console.error(`Failed to flush evicted session ${id} to chats.db:`, err);
    }
    sessionsMap.delete(id);
  }
}

const sessions = {
  get(id: string): CouncilSession | undefined {
    const val = sessionsMap.get(id);
    if (!val) return undefined;
    // Refresh MRU position
    sessionsMap.delete(id);
    sessionsMap.set(id, val);
    return val;
  },
  peek(id: string): CouncilSession | undefined {
    return sessionsMap.get(id);
  },
  has(id: string): boolean {
    return sessionsMap.has(id);
  },
  set(id: string, session: CouncilSession): void {
    if (sessionsMap.has(id)) {
      sessionsMap.delete(id);
    }
    sessionsMap.set(id, session);
    evictLruSessionsIfNeeded();
  },
  delete(id: string): boolean {
    return sessionsMap.delete(id);
  },
  get size(): number {
    return sessionsMap.size;
  },
};

export function getHotSessionCacheSize(): number {
  return sessionsMap.size;
}

export function setMaxHotSessionsForTests(limit: number | null): void {
  maxHotSessions = limit && limit > 0 ? Math.floor(limit) : DEFAULT_MAX_HOT_SESSIONS;
  evictLruSessionsIfNeeded();
}

export function evictIdleHotSessions(): number {
  const before = sessionsMap.size;
  evictLruSessionsIfNeeded();
  return before - sessionsMap.size;
}

const DEFAULT_CHANNELS = ['main', 'sources', 'drafting', 'verification'] as const;

const lastSanitizedReportBySession = new WeakMap<CouncilSession, string>();
const lastSanitizedChatText = new WeakMap<ChatMessage, string>();

export function sanitizeSessionOutputs(session: CouncilSession): void {
  if (session.report && typeof session.report.markdown === 'string' && session.report.markdown.length > 0) {
    if (lastSanitizedReportBySession.get(session) !== session.report.markdown) {
      const cleanedReport = sanitizeReportMarkdown(session.report.markdown);
      if (cleanedReport !== session.report.markdown) {
        session.report.markdown = cleanedReport;
        session.report.wordCount = countMarkdownWords(cleanedReport);
      }
      lastSanitizedReportBySession.set(session, session.report.markdown);
    }
  }
  if (Array.isArray(session.chat)) {
    for (const msg of session.chat) {
      if (msg.role !== 'assistant' || typeof msg.text !== 'string' || !msg.text) continue;
      if (lastSanitizedChatText.get(msg) !== msg.text) {
        const cleaned = sanitizeChatOutput(msg.text);
        if (cleaned !== msg.text) {
          msg.text = cleaned;
        }
        lastSanitizedChatText.set(msg, msg.text);
      }
    }
  }
}

function upgradeIfNonChatModel(modelId: string, fallback: string): string {
  if (!isKnownNonChatModelId(modelId)) return modelId;
  const prov = getProviderFromModelId(modelId);
  const fallbacks = getSameProviderChatFallbackModels(prov, modelId);
  if (fallbacks.length > 0) return `${prov}:${fallbacks[0]}`;
  return !isKnownNonChatModelId(fallback) ? fallback : DEFAULT_MODEL;
}

export function getModelCatalog(): ModelCatalogEntry[] {
  return getCachedModelCatalog().models.filter((m) => !isKnownNonChatModelId(m.id));
}

export function resolveCatalogModel(model: string | undefined, fallback: string): string {
  const safeFallback = upgradeIfNonChatModel(fallback || DEFAULT_MODEL, DEFAULT_MODEL);
  const requested = String(model ?? '').trim();
  if (!requested) return safeFallback;
  if (isKnownNonChatModelId(requested)) {
    return upgradeIfNonChatModel(requested, safeFallback);
  }
  if (getModelCatalog().some((m) => m.id === requested)) return requested;
  if (isNonGeminiModelId(requested) && requested.includes(':')) return requested;
  return safeFallback;
}

function cleanDocIds(docIds?: string[]): string[] {
  return Array.isArray(docIds) ? Array.from(new Set(docIds.map((s) => String(s).trim()).filter(Boolean))) : [];
}

function makeSystemMember(
  name: string,
  chessPiece: CouncilMember['chessPiece'],
  role: MemberRole,
  title: string,
  brief: string,
  model: string,
  ts: string,
  addedBy: string,
  wakeMode: CouncilMember['wakeMode'],
  conversation: AgentTurnEntry[] = [],
): CouncilMember {
  return {
    name,
    chessPiece,
    role,
    title,
    brief,
    state: 'waiting',
    model,
    channels: [...DEFAULT_CHANNELS],
    ownedSections: [],
    workspace: 'inherit',
    wakeMode,
    waitSince: 0,
    lastReadSeq: 0,
    lastPostSeq: null,
    lastPostTime: null,
    addedBy,
    addedAt: ts,
    turnCount: 0,
    conversation,
  };
}

export function initCouncilEngine(): CrashRecoveryReport & { recoveredExtractionCells: number } {
  ensureSeedCouncil();
  migrateLegacyWorkspacesOnStartup(getWorkspacesRoot());
  const dbRecovery = recoverInterruptedRunsOnStartup();

  let recoveredExtractionCells = 0;
  try {
    recoveredExtractionCells = getExtractionQueueStore().recoverStaleRunningCells();
  } catch (err) {
    console.error('Failed to recover stale extraction queue cells on startup:', err);
  }

  // Only inspect lightweight monitor metadata; never eagerly load all sessions into RAM (A-04, C-04).
  for (const councilId of listActiveMonitorCouncilIds()) {
    ensureMonitorTimer(councilId);
  }

  const prunedTraces = pruneExpiredStepTraces();
  if (prunedTraces > 0) {
    structuredLogger.info('run-observer', `Pruned ${prunedTraces} expired step trace record(s) on startup.`);
  }
  const tracePruneTimer = setInterval(() => {
    try {
      const removed = pruneExpiredStepTraces();
      if (removed > 0) {
        structuredLogger.info('run-observer', `Periodic TTL cleanup pruned ${removed} expired step trace record(s).`);
      }
    } catch {
      // ignore if DB closed during shutdown
    }
  }, 6 * 60 * 60 * 1000);
  tracePruneTimer.unref?.();

  if (
    dbRecovery.recoveredCheckpoints > 0 ||
    dbRecovery.recoveredMessages > 0 ||
    dbRecovery.recoveredSessions > 0 ||
    recoveredExtractionCells > 0
  ) {
    console.log(
      `/council crash recovery: checkpoints=${dbRecovery.recoveredCheckpoints}, messages=${dbRecovery.recoveredMessages}, sessions=${dbRecovery.recoveredSessions}, members=${dbRecovery.recoveredMembers}, extractionCells=${recoveredExtractionCells}`,
    );
  }

  return { ...dbRecovery, recoveredExtractionCells };
}

export function broadcastSession(session: CouncilSession, options?: { immediate?: boolean }): void {
  sanitizeSessionOutputs(session);
  if (!sessions.has(session.id)) return;
  sseHub.scheduleBroadcast(session, { immediate: options?.immediate, debounceMs: 120 });
  scheduleCouncilSessionSave(session, options);
}

export function getSessionStreamSeq(councilId: string): number {
  const hubSeq = sseHub.getSeq(councilId);
  let dbSeq = 0;
  try {
    if (hasCouncilSessionInDb(councilId)) {
      dbSeq = getSessionStreamSeqFromDb(councilId);
    }
  } catch {}
  return Math.max(hubSeq, dbSeq);
}

export function subscribeToCouncilStream(
  councilId: string,
  res: Response,
  options?: { legacy?: boolean; lastEventId?: number | string | null },
): () => void {
  const session = getCouncilSession(councilId);
  if (!session) return () => {};
  const initialSeq = getSessionStreamSeq(councilId);
  return sseHub.registerClient(session, res, { ...options, initialSeq });
}

export function clearCouncilSessionCache(): void {
  sessionsMap.clear();
}

export function getCouncilSession(councilId: string): CouncilSession | null {
  const cached = sessions.get(councilId);
  if (cached) {
    if (!cached.usageSummary) hydrateSessionUsage(cached);
    return cached;
  }
  const loaded = loadCouncilSession(councilId);
  if (!loaded) return null;
  hydrateSessionUsage(loaded);
  sessions.set(councilId, loaded);
  return loaded;
}

export function getAllCouncilSummaries(): CouncilSummary[] {
  return listCouncilSummaries().map((s) => {
    const usage = getCouncilUsageSummary(s.id, { knownDbBudgetCapUsd: s.budgetCapUsd ?? null });
    return { ...s, totalCostUsd: usage.totalCostUsd, totalTokens: usage.totalTokens, budgetCapUsd: usage.budgetCapUsd };
  });
}

export function renameCouncilSession(
  councilId: string,
  rawTitle: string,
): { session: CouncilSession; summary: CouncilSummary } | null {
  const session = getCouncilSession(councilId);
  if (!session) return null;
  const cleaned = rawTitle.trim().replace(/\s+/g, ' ').slice(0, 160);
  if (!cleaned) throw new Error('Title cannot be empty.');
  const prevTitle = session.title;
  session.title = cleaned;
  if (session.report && (!session.report.title || session.report.title === prevTitle)) session.report.title = cleaned;
  if (session.view?.goal) session.view.goal.title = cleaned;
  session.updatedAt = nowIso();
  saveCouncilSession(session);
  broadcastSession(session, { immediate: true });

  const usage = getSessionUsageSummary(session.id, session.budgetCapUsd);
  return {
    session,
    summary: {
      id: session.id,
      title: session.title,
      status: session.status,
      orchestrationStage: session.orchestrationStage,
      updatedAt: session.updatedAt,
      memberCount: session.members.length,
      boardSeq: session.boardSeq,
      sectionCount: session.sections.length,
      wordCount: session.report?.wordCount ?? countMarkdownWords(session.report?.markdown ?? ''),
      verifiedCitations: session.citations.filter((c) => c.verdict === 'verified').length,
      totalCitations: session.citations.length,
      totalCostUsd: usage.totalCostUsd,
      totalTokens: usage.totalTokens,
      budgetCapUsd: usage.budgetCapUsd,
    },
  };
}

export function getCouncilUsage(councilId: string): SessionUsageSummary | null {
  const session = getCouncilSession(councilId);
  if (!session) return null;
  const summary = getSessionUsageSummary(session.id, session.budgetCapUsd);
  session.usageSummary = summary;
  session.budgetCapUsd = summary.budgetCapUsd;
  return summary;
}

export function updateCouncilBudgetCap(councilId: string, budgetCapUsd: number | null): SessionUsageSummary | null {
  const session = getCouncilSession(councilId);
  if (!session) return null;
  const summary = setSessionBudgetCap(session.id, budgetCapUsd);
  session.budgetCapUsd = summary.budgetCapUsd;
  session.usageSummary = summary;
  session.updatedAt = nowIso();
  setCouncilBudgetCapInDb(session.id, summary.budgetCapUsd ?? null);
  broadcastSession(session, { immediate: true });
  return summary;
}

export function updateCouncilRoutingPreset(
  councilId: string,
  preset: RoutingPresetId | null,
): CouncilSession | null {
  const session = getCouncilSession(councilId);
  if (!session) return null;
  if (preset === null) {
    delete session.routingPreset;
    if (session.modelPolicy) {
      const nextPolicy = { ...session.modelPolicy };
      delete nextPolicy.routingPreset;
      session.modelPolicy = Object.keys(nextPolicy).length > 0 ? nextPolicy : undefined;
    }
  } else {
    const normalized = normalizeRoutingPreset(preset);
    session.routingPreset = normalized;
    session.modelPolicy = {
      ...(session.modelPolicy ?? {}),
      routingPreset: normalized,
    };
  }
  session.updatedAt = nowIso();
  broadcastSession(session, { immediate: true });
  return session;
}

export function performCouncilBudgetAction(
  councilId: string,
  params: {
    action: 'downgrade_fast' | 'raise_cap' | 'stop';
    newCapUsd?: number | null;
    raiseByPct?: number;
  },
): {
  ok: boolean;
  action: 'downgrade_fast' | 'raise_cap' | 'stop';
  session: CouncilSession;
  usage: SessionUsageSummary;
  message: string;
} | null {
  const session = getCouncilSession(councilId);
  if (!session) return null;

  if (params.action === 'downgrade_fast') {
    updateCouncilRoutingPreset(councilId, 'fast');
    const note =
      'Budget burn-down action: switched session routing preset to Fast for subsequent stages and calls.';
    postBoardInternal(session, 'monitor-watchdog', `@all [budget] ${note}`, 'main', {
      skipWake: true,
    });
    const usage = getCouncilUsage(councilId)!;
    broadcastSession(session, { immediate: true });
    return { ok: true, action: 'downgrade_fast', session, usage, message: note };
  }

  if (params.action === 'raise_cap') {
    const current = getSessionUsageSummary(session.id, session.budgetCapUsd);
    const currentCap = current.budgetCapUsd ?? Math.max(0.5, current.totalCostUsd);
    let nextCap: number | null;
    if (params.newCapUsd === null) {
      nextCap = null;
    } else if (typeof params.newCapUsd === 'number' && Number.isFinite(params.newCapUsd) && params.newCapUsd > 0) {
      nextCap = Math.round(params.newCapUsd * 10_000) / 10_000;
    } else {
      const pct = typeof params.raiseByPct === 'number' && Number.isFinite(params.raiseByPct) && params.raiseByPct > 0
        ? params.raiseByPct
        : 0.5;
      nextCap = Math.round(Math.max(currentCap * (1 + pct), currentCap + 0.25) * 100) / 100;
    }
    const usage = updateCouncilBudgetCap(councilId, nextCap)!;
    const msg =
      nextCap === null
        ? 'Budget cap cleared (unlimited).'
        : `Budget cap raised to $${nextCap.toFixed(2)}.`;
    postBoardInternal(session, 'monitor-watchdog', `@all [budget] ${msg}`, 'main', {
      skipWake: true,
    });
    broadcastSession(session, { immediate: true });
    return { ok: true, action: 'raise_cap', session, usage, message: msg };
  }

  stopChatResearch(session);
  const usage = getCouncilUsage(councilId)!;
  return {
    ok: true,
    action: 'stop',
    session,
    usage,
    message: 'Active research run stopped cleanly to preserve remaining budget.',
  };
}

export function registerSessionAbortController(
  councilId: string,
  externalSignal?: AbortSignal,
): { controller: AbortController; release: () => void } {
  const controller = new AbortController();
  let set = sessionAuxControllers.get(councilId);
  if (!set) {
    set = new Set<AbortController>();
    sessionAuxControllers.set(councilId, set);
  }
  set.add(controller);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };
  if (externalSignal?.aborted) {
    controller.abort(externalSignal.reason);
  } else {
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  }

  const release = () => {
    externalSignal?.removeEventListener('abort', onExternalAbort);
    const cur = sessionAuxControllers.get(councilId);
    if (cur) {
      cur.delete(controller);
      if (cur.size === 0) sessionAuxControllers.delete(councilId);
    }
  };
  return { controller, release };
}

function abortActiveRun(councilId: string): void {
  clearSessionTimers(councilId);
  const existingRun = activeRuns.get(councilId);
  if (existingRun) {
    activeRuns.delete(councilId);
    existingRun.controller.abort();
  }
  const existing = activeRunControllers.get(councilId);
  if (existing) {
    activeRunControllers.delete(councilId);
    existing.abort();
  }
  const auxSet = sessionAuxControllers.get(councilId);
  if (auxSet) {
    for (const ctrl of Array.from(auxSet)) {
      ctrl.abort();
    }
    sessionAuxControllers.delete(councilId);
  }
}

export function abortAllActiveRuns(): void {
  const ids = new Set<string>([
    ...activeRuns.keys(),
    ...activeRunControllers.keys(),
    ...sessionAuxControllers.keys(),
    ...sessionTimers.keys(),
    ...monitorTimers.keys(),
  ]);
  for (const id of ids) {
    abortActiveRun(id);
    stopMonitorTimer(id);
  }
}

export function removeCouncilSession(councilId: string): boolean {
  abortActiveRun(councilId);
  stopMonitorTimer(councilId);
  pendingWakeQueues.delete(councilId);
  sessions.delete(councilId);
  sessionScopedDocIdsMap.delete(councilId);
  sessionLocks.delete(councilId);
  try {
    deleteCouncilRevisions(councilId);
  } catch {}
  try {
    getExtractionQueueStore().deleteJobsForCouncil(councilId);
  } catch {}
  try {
    deleteDiscoveryRunsForCouncil(councilId);
  } catch {}
  clearSessionUsageCache(councilId);
  sseHub.closeCouncilClients(councilId);
  cancelPendingWorkspaceSave(councilId);
  return deleteCouncilWorkspace(councilId);
}

export function createCouncilSession(params: {
  title: string;
  researchBrief: string;
  preset?: 'fast' | 'balanced' | 'max_rigor' | 'deep_investigation' | 'rapid_brief';
  providerPolicy?: ProviderRoutingPolicy;
  autoRun?: boolean;
  model?: string;
  thinkingLevel?: ThinkingLevelOption;
  skipPresetWorkers?: boolean;
}): CouncilSession {
  const title = params.title.trim();
  const researchBrief = params.researchBrief.trim();
  if (!title || !researchBrief) throw new Error('Title and research brief are required.');

  const id = generateUniqueCouncilId(title);
  const ts = nowIso();
  const selectedModel = resolveCatalogModel(params.model, DEFAULT_MODEL);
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
    ...(params.preset ? { routingPreset: normalizeRoutingPreset(params.preset) } : {}),
    boardSeq: 0,
    channels: [
      { name: 'main', topic: 'Council decisions, cross-area asks, and final publication sign-off', createdBy: 'coordinator', createdAt: ts, archived: false },
      { name: 'sources', topic: 'Primary web search and evidence extraction', createdBy: 'coordinator', createdAt: ts, archived: false },
      { name: 'drafting', topic: 'Isolated section authoring', createdBy: 'coordinator', createdAt: ts, archived: false },
      { name: 'verification', topic: 'Citation verification and defect reports', createdBy: 'coordinator', createdAt: ts, archived: false },
    ],
    members: [
      makeSystemMember(
        'coordinator',
        'king',
        'coordinator',
        'Council Chair',
        'Decompose the research brief into isolated workstreams and oversee completion.',
        selectedModel,
        ts,
        'user',
        'mentions',
        [{ id: uid('turn'), timestamp: ts, role: 'user', text: `New Council Brief: ${researchBrief}` }],
      ),
      makeSystemMember(
        'narrator',
        'scribe',
        'narrator',
        'Overview Narrator',
        'Maintain atomic view.json and prefs.md from the shared board. Never call post_message.',
        FAST_MODEL,
        ts,
        'coordinator',
        'any',
      ),
      makeSystemMember(
        'monitor',
        'sentinel',
        'monitor',
        'Stall Monitor',
        'Watch the council on a daemon timer and post only to break a stall.',
        FAST_MODEL,
        ts,
        'coordinator',
        'mentions',
        [{ id: uid('turn'), timestamp: ts, role: 'system', text: 'Daemon timer armed (*/3 * * * *). Monitoring board health.' }],
      ),
    ],
    board: [],
    sections: [],
    evidence: [],
    citations: [],
    chat: [],
    report: { title, markdown: '', updatedAt: ts, revision: 0, wordCount: 0, editedByUser: false },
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
      now: { coordinator: 'Decomposing research brief', monitor: 'Timer armed (180s)', narrator: 'Standing by at #0' },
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
    activeBranchId: 'main',
  };

  saveCouncilSessionToDb(session);
  sessions.set(session.id, session);
  ensureMonitorTimer(session.id);

  postBoardInternal(session, 'coordinator', '@narrator You are this council narrator. Never call post_message. Maintain view.json and prefs.md.', 'main', { skipWake: true });
  postBoardInternal(session, 'coordinator', '@monitor You are this council stall monitor. Run on a daemon timer and post only to break a stall.', 'main', { skipWake: true });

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
    scheduleMemberWake(session.id, 'scout-primary');
    if ((params.preset ?? 'balanced') === 'deep_investigation') scheduleMemberWake(session.id, 'scout-counter');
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
  const channels = params.channels?.length
    ? params.channels.map((c) => validateSafeSlug(c) ?? 'main')
    : adderMember && adder !== 'coordinator'
      ? [...adderMember.channels]
      : ['main'];

  const normalizedOwned = (params.ownedSections ?? []).map((s) => validateSafeSlug(s)).filter((s): s is string => Boolean(s));
  for (const slug of normalizedOwned) {
    const existingOwner = session.members.find((m) => m.state !== 'killed' && m.ownedSections.includes(slug));
    if (existingOwner) {
      throw new Error(`Section "${slug}" is already owned by "${existingOwner.name}". Keep section ownership disjoint.`);
    }
  }

  const forkedSource = params.fork ? session.members.find((m) => m.name === params.fork) : undefined;
  const forkedHistory: AgentTurnEntry[] = forkedSource
    ? forkedSource.conversation.slice(-12).map((e) => ({ ...e, id: uid('fork') }))
    : [];

  const spawnSpecs: Array<{ name: string; groupPrefix?: string; brief: string }> = params.tasks?.length
    ? params.tasks.map((taskSlice, idx) => ({
        name: `${baseName}-${idx + 1}`,
        groupPrefix: baseName,
        brief: `${params.brief}\nAssigned slice: ${taskSlice}`,
      }))
    : params.n && params.n > 1
      ? Array.from({ length: Math.min(params.n, 6) }, (_, idx) => ({
          name: `${baseName}-${idx + 1}`,
          groupPrefix: baseName,
          brief: `${params.brief} (Shard ${idx + 1} of ${Math.min(params.n!, 6)})`,
        }))
      : [{ name: baseName, brief: params.brief }];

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
    postBoardInternal(session, adder, `@${member.name} ${spec.brief}`, channels[0], { skipWake: params.skipWake });
    member.waitSince = session.boardSeq;
    member.lastReadSeq = session.boardSeq;
  }

  return created;
}

export function killPiece(session: CouncilSession, targetName: string): CouncilMember[] {
  const matched = session.members.filter((m) => m.state !== 'killed' && (m.name === targetName || m.groupPrefix === targetName));
  if (matched.length === 0) throw new Error(`No live piece named "${targetName}".`);
  for (const m of matched) {
    if (m.name === 'coordinator') throw new Error('Cannot kill the Council Chair (coordinator).');
    m.state = 'killed';
    appendConversation(m, { role: 'system', text: 'Piece permanently retired via council{action:"kill"}.' });
  }
  rebuildNarratorView(session);
  broadcastSession(session);
  return matched;
}

export function switchPieceModel(session: CouncilSession, targetName: string, newModel: string): CouncilMember {
  const member = session.members.find((m) => m.name === targetName);
  if (!member || member.state === 'killed') throw new Error(`Piece "${targetName}" not found or already killed.`);
  if (member.state === 'working') throw new Error(`Wait for "${targetName}" to finish its current turn before switching model.`);
  const valid = getModelCatalog().find((c) => c.id === newModel);
  if (!valid) throw new Error(`Unsupported model "${newModel}".`);
  member.model = valid.id;
  member.quotaWarning = undefined;
  member.lastError = undefined;
  appendConversation(member, { role: 'system', text: `Model switched to ${valid.id}. Conversation history preserved.` });
  rebuildNarratorView(session);
  broadcastSession(session);
  return member;
}

export function manageCouncilChannel(
  session: CouncilSession,
  params: { op: 'create' | 'list' | 'subscribe' | 'unsubscribe' | 'archive'; channel?: string; topic?: string; name?: string; actor?: string },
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
    if (session.channels.some((c) => c.name === chName)) throw new Error(`Channel #${chName} already exists.`);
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
  return postBoardInternal(session, params.asAuthor || 'coordinator', text, params.channel);
}

export function relayOverviewFeedback(session: CouncilSession, feedback: string, isDefault: boolean): BoardMessage {
  const cleaned = feedback.trim().replace(/@([a-z0-9-]+)/gi, '$1');
  if (!cleaned) throw new Error('Feedback text is required.');
  const prefix = isDefault ? '@narrator user feedback (default):' : '@narrator user feedback:';
  return postBoardInternal(session, 'coordinator', `${prefix} ${cleaned}`, 'main', { skipWake: true });
}

export function updateCouncilProviderPolicy(session: CouncilSession, policy: ProviderRoutingPolicy): CouncilSession {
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
    if (monitorMember) appendConversation(monitorMember, { role: 'assistant', text: `Going dormant: ${decision.reason}` });
  } else if (decision.action === 'post_alert' && decision.message && decision.target) {
    const sameSig = session.monitor.lastStallSignature === decision.stallSignature;
    session.monitor.lastStallSignature = decision.stallSignature ?? null;
    session.monitor.alertsForCurrentStall = sameSig ? session.monitor.alertsForCurrentStall + 1 : 1;
    session.monitor.ticksSinceLastAlert = 0;
    if (decision.repingedMember && !session.monitor.repingedMembers.includes(decision.repingedMember)) {
      session.monitor.repingedMembers.push(decision.repingedMember);
    }
    const targetMember = session.members.find((m) => m.name === decision.target);
    if (targetMember && targetMember.name !== 'coordinator') targetMember.state = 'stalled';
    session.status = 'stalled';
    if (monitorMember) {
      appendConversation(monitorMember, { role: 'assistant', text: `Alert posted to ${decision.target}: ${decision.message}` });
    }
    alertPost = postBoardInternal(session, monitorMember?.name || 'monitor', decision.message, 'main', {
      skipWake: !isProviderConfigured('google_search'),
    });
  } else {
    if (session.boardSeq === lastSeqAtTick) session.monitor.quietTicks += 1;
    if (monitorMember) {
      appendConversation(monitorMember, { role: 'system', text: `Tick #${session.monitor.tickCount}: ${decision.reason}` });
    }
  }

  rebuildNarratorView(session);
  broadcastSession(session);
  return { decision, alertPost };
}

function ensureMonitorTimer(councilId: string): void {
  if (monitorTimers.has(councilId)) return;
  const timer = setInterval(() => {
    const session = sessions.peek(councilId);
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
  if (!(['gemini', 'subq', 'coarena', 'crowllm'] as const).some((p) => isLlmProviderConfigured(p))) return;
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
  const timer = setTimeout(() => {
    untrackSessionTimer(councilId, timer);
    const { controller, release } = registerSessionAbortController(councilId);
    runMemberTurn(councilId, memberName, controller.signal)
      .catch((err) => console.error(`Agent turn error [${councilId}/${memberName}]:`, err))
      .finally(release);
  }, 120);
  timer.unref?.();
  trackSessionTimer(councilId, timer);
}

export async function runMemberTurn(
  councilId: string,
  memberName: string,
  signal?: AbortSignal,
): Promise<void> {
  return runMemberTurnWithDeps(
    councilId,
    memberName,
    {
      getSession: (id) => sessions.get(id),
      broadcastSession,
      getModelCatalog,
      addPieceToCouncil,
      killPiece,
      switchPieceModel,
      manageCouncilChannel,
      scheduleMemberWake,
      activeTurnLocks,
      pendingWakeQueues,
    },
    { signal },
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
  const validModel = resolveCatalogModel(model, session.defaultModel);
  session.defaultModel = validModel;
  session.defaultThinkingLevel = normalizeThinkingLevel(validModel, thinkingLevel ?? session.defaultThinkingLevel);
  for (const m of session.members) {
    if (m.state !== 'killed' && !isSystemObserver(m.name)) m.model = validModel;
  }
  session.updatedAt = nowIso();
  broadcastSession(session);
  return session;
}

export function updateReportMarkdown(session: CouncilSession, markdown: string, title?: string, options?: { skipRevisionSnapshot?: boolean }): CouncilSession {
  const sanitizedMarkdown = sanitizeReportMarkdown(markdown);
  const firstH1 = sanitizedMarkdown.match(/^#\s+(.+)$/m)?.[1]?.trim();
  const nextTitle = (title?.trim() || firstH1 || session.report.title || session.title).slice(0, 140);
  session.report = {
    title: nextTitle,
    markdown: sanitizedMarkdown,
    updatedAt: nowIso(),
    revision: (session.report?.revision ?? 0) + 1,
    wordCount: countMarkdownWords(sanitizedMarkdown),
    editedByUser: true,
  };
  session.title = nextTitle;
  session.updatedAt = session.report.updatedAt;
  if (!options?.skipRevisionSnapshot) {
    try {
      saveReportRevisionSnapshot({
        councilId: session.id,
        revision: session.report.revision,
        markdown: sanitizedMarkdown,
        label: `Manual Edit (rev ${session.report.revision})`,
        author: 'user',
      });
    } catch {}
  }
  rebuildNarratorView(session);
  broadcastSession(session);
  return session;
}

function nextEvidenceId(existing: EvidenceRecord[]): string {
  let maxNum = 0;
  for (const item of existing) {
    const match = String(item.id || '').match(/^ev-(\d+)$/i);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `ev-${maxNum + 1}`;
}

function normalizeMatchDoi(raw?: string | null): string {
  return (raw || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '');
}

export function linkLibraryDocumentToSessionEvidence(
  session: CouncilSession,
  doc: LibraryDocumentDetailFull,
  options?: {
    pageNumber?: number;
    excerpt?: string;
    skipBroadcast?: boolean;
  },
): { session: CouncilSession; evidence: EvidenceRecord; created: boolean } {
  const existingEvidence = Array.isArray(session.evidence) ? session.evidence : [];
  const docDoi = normalizeMatchDoi(doc.doi);
  const docTitleNorm = (doc.title || doc.filename || '').trim().toLowerCase();

  const existingMatch = existingEvidence.find((ev) => {
    if (ev.vaultDocId && ev.vaultDocId === doc.id) return true;
    const evDoi = normalizeMatchDoi(ev.doi);
    if (docDoi && evDoi && docDoi === evDoi) return true;
    if (docTitleNorm && (ev.title || '').trim().toLowerCase() === docTitleNorm) return true;
    return false;
  });

  if (existingMatch) {
    return { session, evidence: existingMatch, created: false };
  }

  const pageNumber =
    typeof options?.pageNumber === 'number' && Number.isFinite(options.pageNumber) && options.pageNumber >= 1
      ? Math.floor(options.pageNumber)
      : 1;
  const pageText =
    doc.pages?.find((p) => p.pageNumber === pageNumber)?.text ||
    doc.pages?.[0]?.text ||
    doc.chunks?.[0]?.text ||
    '';
  const snippetSource = (
    options?.excerpt?.trim() ||
    doc.executiveSummary?.trim() ||
    pageText.trim() ||
    doc.title ||
    doc.filename
  ).replace(/\s+/g, ' ');
  const rawSnippet = snippetSource.slice(0, 600);
  const fullTextExcerpt = (options?.excerpt?.trim() || pageText.trim() || rawSnippet).slice(0, 2400);
  const resolvedUrl =
    doc.sourceUrl?.trim() ||
    (doc.doi?.trim() ? `https://doi.org/${doc.doi.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')}` : `library://${encodeURIComponent(doc.id)}`);

  const newEvidence: EvidenceRecord = {
    id: nextEvidenceId(existingEvidence),
    provider: 'vault_rag',
    query: 'Cited from Library',
    url: resolvedUrl,
    title: (doc.title || doc.filename || 'Library Document').trim(),
    rawSnippet,
    fullTextExcerpt,
    extractedFacts: Array.isArray(doc.keyPoints) ? doc.keyPoints.slice(0, 5) : [],
    retrievedBy: 'Author',
    retrievedAt: nowIso(),
    publishedDate: typeof doc.year === 'number' && Number.isFinite(doc.year) ? String(doc.year) : undefined,
    vaultDocId: doc.id,
    vaultPageNumber: pageNumber,
    doi: doc.doi || undefined,
    authors: Array.isArray(doc.authors) && doc.authors.length > 0 ? doc.authors : undefined,
    venue: doc.venue || undefined,
    publicationYear: typeof doc.year === 'number' && Number.isFinite(doc.year) ? doc.year : undefined,
    arxivId: doc.arxivId || undefined,
    pmid: doc.pmid || undefined,
    identificationSource: 'library',
  };

  session.evidence = [...existingEvidence, newEvidence];
  session.updatedAt = nowIso();
  try {
    saveCouncilSessionToDb(session);
  } catch {
    scheduleCouncilSessionSave(session);
  }
  if (!options?.skipBroadcast) {
    broadcastSession(session);
  }
  return { session, evidence: newEvidence, created: true };
}

export function setNextRunScopedDocIds(docIds?: string[]): void {
  const clean = cleanDocIds(docIds);
  pendingNextRunScopedDocIds = clean.length > 0 ? clean : undefined;
}

export function setSessionScopedDocIds(councilId: string, docIds?: string[]): void {
  const clean = cleanDocIds(docIds);
  if (clean.length > 0) sessionScopedDocIdsMap.set(councilId, clean);
  else sessionScopedDocIdsMap.delete(councilId);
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
  pipelineOptions?: ChatResearchPipelineOptions,
): string {
  abortActiveRun(session.id);
  const controller = new AbortController();
  const runId = pipelineOptions?.runId || pipelineOptions?.resumeCheckpoint?.runId || uid('run');
  activeRuns.set(session.id, { runId, controller });
  activeRunControllers.set(session.id, controller);

  const timer = setTimeout(() => {
    untrackSessionTimer(session.id, timer);
    if (!isActiveRun(session.id, runId)) return;
    runWithModelPolicy(session.modelPolicy, () =>
      runWithTelemetryContext({ session, runId, agentName: 'coordinator', stage: 'research' }, async () => {
        try {
          await executeChatResearchPipeline(
            session,
            prompt,
            assistantMsgId,
            model,
            thinkingLevel,
            researchMode,
            isFollowUp,
            controller,
            {
              broadcastSession,
              addPieceToCouncil,
              getScopedDocIds: (id) => sessionScopedDocIdsMap.get(id),
              activeRunControllers,
              isActiveRun,
              emitTokenDelta: (ev) => {
                sseHub.emitTokenDelta(ev);
              },
            },
            scopedDocIds,
            { ...pipelineOptions, runId },
          );
          if (!isActiveRun(session.id, runId)) return;
          sanitizeSessionOutputs(session);
          const msg = session.chat.find((m) => m.id === assistantMsgId) as ChatMessageWithRoutingMeta | undefined;
          if (msg && (!msg.routingMeta || (!msg.routingMeta.updatedReport && msg.routingMeta.partsCompleted === 0))) {
            const subAgentsUsed = Math.max(
              pipelineOptions?.subAgentCount ?? 0,
              session.members.filter((m) => m.state !== 'killed' && !isSystemObserver(m.name) && m.role !== 'coordinator').length,
            );
            const partsCompleted = Math.max(1, msg.researchStats?.chaptersDrafted ?? session.sections.length ?? 1);
            const isStoppedOrError = msg.stage === 'error' || msg.stage === 'stopped' || controller.signal.aborted;
            attachRoutingMeta(msg, {
              intent: pipelineOptions?.targetedResearchMode ? 'targeted_research_append' : 'full_deep_research',
              updatedReport: isStoppedOrError ? Boolean(msg.reportUpdated) : Boolean(msg.reportUpdated || session.report.markdown.trim().length > 0),
              subAgentsUsed,
              partsCompleted: msg.stage === 'done' ? partsCompleted : 0,
            });
            broadcastSession(session, { immediate: true });
          }
        } finally {
          if (activeRuns.get(session.id)?.runId === runId) {
            activeRuns.delete(session.id);
          }
          if (activeRunControllers.get(session.id) === controller) {
            activeRunControllers.delete(session.id);
          }
        }
      }),
    ).catch((err) => console.error('Chat research pipeline error:', err));
  }, 40);
  timer.unref?.();
  trackSessionTimer(session.id, timer);
  return runId;
}

const INTENT_HANDLERS = {
  chat_qa: handleChatQa,
  report_edit: handleReportEdit,
  targeted_research_append: handleTargetedResearchAppend,
} as const;

function launchChatIntentAsync(
  session: CouncilSession,
  prompt: string,
  assistantMsgId: string,
  model: string,
  thinkingLevel: ThinkingLevelOption,
  classification: ClassifiedChatIntent,
  depsOverride?: ReportUpdateDeps,
): string {
  abortActiveRun(session.id);
  const controller = new AbortController();
  const runId = depsOverride?.runId || uid('run');
  activeRuns.set(session.id, { runId, controller });
  activeRunControllers.set(session.id, controller);
  const deps: ReportUpdateDeps = {
    broadcastSession,
    getModelCatalog,
    runId,
    isActiveRun: () => isActiveRun(session.id, runId),
    emitTokenDelta: (ev) => {
      sseHub.emitTokenDelta(ev);
    },
    ...depsOverride,
  };

  const timer = setTimeout(() => {
    untrackSessionTimer(session.id, timer);
    if (!isActiveRun(session.id, runId)) return;
    runWithModelPolicy(session.modelPolicy, () =>
      runWithTelemetryContext({ session, runId, agentName: 'coordinator', stage: classification.intent }, async () => {
        try {
          const handler = INTENT_HANDLERS[classification.intent as keyof typeof INTENT_HANDLERS];
          if (handler) {
            await handler({ session, prompt, assistantMsgId, model, thinkingLevel, classification, signal: controller.signal, deps });
          }
        } finally {
          if (activeRuns.get(session.id)?.runId === runId) activeRuns.delete(session.id);
          if (activeRunControllers.get(session.id) === controller) activeRunControllers.delete(session.id);
        }
      }),
    ).catch((err) => console.error('Chat intent handler error:', err));
  }, 20);
  timer.unref?.();
  trackSessionTimer(session.id, timer);
  return runId;
}

export const RERUNNABLE_PIPELINE_STAGES = [
  'planning',
  'scout',
  'critique_matrix',
  'synthesis',
  'audit',
] as const;

export type RerunnableStage = (typeof RERUNNABLE_PIPELINE_STAGES)[number] | 'storm';

export function getActiveRunsSnapshot(): Array<{ councilId: string; runId: string }> {
  return Array.from(activeRuns.entries()).map(([councilId, entry]) => ({
    councilId,
    runId: entry.runId,
  }));
}

export function isCouncilRunActive(councilId: string, runId: string): boolean {
  return isActiveRun(councilId, runId);
}

export function cancelCouncilRun(
  councilId: string,
  runId: string,
): { ok: boolean; runId: string; status: string; session: CouncilSession } {
  const session = getCouncilSession(councilId);
  if (!session) {
    throw new Error('Council session not found.');
  }
  const checkpoint = getRunCheckpoint(runId);
  if (!checkpoint || checkpoint.councilId !== councilId) {
    throw new Error(`Run checkpoint "${runId}" not found for council "${councilId}".`);
  }
  if (isActiveRun(councilId, runId)) {
    stopChatResearch(session);
  } else {
    for (const m of session.members) {
      if (m.state === 'working') m.state = 'waiting';
    }
  }
  const now = nowIso();
  const nextStatus = checkpoint.status === 'completed' ? 'completed' : 'cancelled';
  upsertRunCheckpoint({
    runId: checkpoint.runId,
    councilId: checkpoint.councilId,
    branchId: checkpoint.branchId,
    assistantMsgId: checkpoint.assistantMsgId,
    kind: checkpoint.kind,
    status: nextStatus,
    currentStage: checkpoint.currentStage,
    completedStages: checkpoint.completedStages,
    checkpoint: checkpoint.checkpoint,
    model: checkpoint.model,
    errorMessage:
      nextStatus === 'cancelled'
        ? 'Run cancelled by user.'
        : checkpoint.errorMessage,
    attempts: checkpoint.attempts,
    startedAt: checkpoint.startedAt,
    heartbeatAt: now,
    completedAt: nextStatus === 'cancelled' ? now : checkpoint.completedAt,
  });
  structuredLogger.warn('runs', `Cancelled run ${runId} (status=${nextStatus})`, {
    runId,
    councilId,
    stage: checkpoint.currentStage,
  });
  return { ok: true, runId, status: nextStatus, session };
}

export function pruneCheckpointForRerunFrom(
  completedStages: string[],
  checkpointData: Record<string, unknown>,
  targetStage: Exclude<RerunnableStage, 'storm'>,
): { completedStages: string[]; checkpointData: Record<string, unknown> } {
  const targetIdx = RERUNNABLE_PIPELINE_STAGES.indexOf(targetStage);
  if (targetIdx < 0) {
    throw new Error(`Unsupported rerun stage "${targetStage}".`);
  }
  const allowedPrior = new Set<string>(RERUNNABLE_PIPELINE_STAGES.slice(0, targetIdx));
  const keptStages = completedStages.filter((s) => allowedPrior.has(s));
  const nextData: Record<string, unknown> = { ...checkpointData };

  if (targetIdx <= 0) {
    delete nextData.planning;
    delete nextData.scout;
    delete nextData.scoutRoundsCompleted;
    delete nextData.scoutBriefsCount;
    delete nextData.academicPapersIndexed;
    delete nextData.citationGraphExpanded;
    delete nextData.totalDeepPagesRead;
    delete nextData.totalImagesFound;
    delete nextData.gapFillRuns;
    delete nextData.chapterWaves;
    delete nextData.chaptersDrafted;
    delete nextData.reportRevision;
    delete nextData.remediationApplied;
  } else if (targetIdx === 1) {
    delete nextData.scout;
    delete nextData.scoutRoundsCompleted;
    delete nextData.scoutBriefsCount;
    delete nextData.academicPapersIndexed;
    delete nextData.citationGraphExpanded;
    delete nextData.totalDeepPagesRead;
    delete nextData.totalImagesFound;
    delete nextData.gapFillRuns;
    delete nextData.chapterWaves;
    delete nextData.chaptersDrafted;
    delete nextData.reportRevision;
    delete nextData.remediationApplied;
  } else if (targetIdx === 2) {
    delete nextData.gapFillRuns;
    delete nextData.chapterWaves;
    delete nextData.chaptersDrafted;
    delete nextData.reportRevision;
    delete nextData.remediationApplied;
  } else if (targetIdx === 3) {
    delete nextData.chapterWaves;
    delete nextData.chaptersDrafted;
    delete nextData.reportRevision;
    delete nextData.remediationApplied;
  } else if (targetIdx === 4) {
    delete nextData.remediationApplied;
  }

  return { completedStages: keptStages, checkpointData: nextData };
}

export function replayCouncilRun(
  councilId: string,
  sourceRunId: string,
): { runId: string; replayedFromRunId: string; session: CouncilSession; kind: string } {
  const session = getCouncilSession(councilId);
  if (!session) {
    throw new Error('Council session not found.');
  }
  const source = getRunCheckpoint(sourceRunId);
  if (!source || source.councilId !== councilId) {
    throw new Error(`Run checkpoint "${sourceRunId}" not found for council "${councilId}".`);
  }
  const cpData = source.checkpoint ?? {};
  const prompt =
    typeof cpData.userPrompt === 'string' && cpData.userPrompt.trim()
      ? cpData.userPrompt
      : session.researchBrief;
  const model = resolveCatalogModel(
    typeof cpData.model === 'string' ? cpData.model : source.model,
    session.defaultModel,
  );
  const thinkingLevel = normalizeThinkingLevel(
    model,
    typeof cpData.thinkingLevel === 'string'
      ? (cpData.thinkingLevel as ThinkingLevelOption)
      : session.defaultThinkingLevel,
  );
  const researchMode = normalizeResearchMode(
    typeof cpData.researchMode === 'string'
      ? (cpData.researchMode as ResearchMode)
      : session.researchMode,
  );
  const newRunId = uid('run');

  if (source.kind === 'storm') {
    const focusPrompt =
      typeof cpData.focusPrompt === 'string' && cpData.focusPrompt.trim()
        ? cpData.focusPrompt.trim()
        : undefined;
    const customPersonas = Array.isArray(cpData.customPersonas)
      ? (cpData.customPersonas as CustomStormPersona[])
      : undefined;
    const now = nowIso();
    upsertRunCheckpoint({
      runId: newRunId,
      councilId,
      branchId: source.branchId || session.activeBranchId || 'main',
      kind: 'storm',
      status: 'queued',
      currentStage: 'storm_init',
      completedStages: [],
      checkpoint: {
        focusPrompt: focusPrompt ?? '',
        userPrompt: prompt,
        model,
        replayedFromRunId: sourceRunId,
      },
      model,
      attempts: 1,
      startedAt: now,
      heartbeatAt: now,
      completedAt: null,
    });
    const timer = setTimeout(() => {
      untrackSessionTimer(councilId, timer);
      void runSessionStormRoundtable(session, focusPrompt, customPersonas, undefined, {
        runId: newRunId,
      }).catch((err) => {
        structuredLogger.error('storm', `Replayed STORM run failed: ${err instanceof Error ? err.message : String(err)}`, {
          runId: newRunId,
          councilId,
          stage: 'storm',
        });
      });
    }, 20);
    timer.unref?.();
    trackSessionTimer(councilId, timer);
    return { runId: newRunId, replayedFromRunId: sourceRunId, session, kind: 'storm' };
  }

  const now = nowIso();
  const assistantMsg: ChatMessage = {
    id: uid('chat'),
    role: 'assistant',
    text: `Replaying run ${sourceRunId} with fresh run ${newRunId}...`,
    timestamp: now,
    startedAt: now,
    updatedAt: now,
    branchId: source.branchId || session.activeBranchId || 'main',
    status: 'streaming',
    model,
    thinkingLevel,
    researchMode,
    stage: 'planning',
    runId: newRunId,
  };
  session.chat.push(assistantMsg);
  session.status = 'active';
  session.orchestrationStage = 'planning';
  session.updatedAt = now;
  rebuildNarratorView(session);
  broadcastSession(session, { immediate: true });

  const replayCp = upsertRunCheckpoint({
    runId: newRunId,
    councilId,
    branchId: source.branchId || session.activeBranchId || 'main',
    assistantMsgId: assistantMsg.id,
    kind: source.kind,
    status: 'queued',
    currentStage: 'planning',
    completedStages: [],
    checkpoint: {
      userPrompt: prompt,
      model,
      thinkingLevel,
      researchMode,
      isFollowUp: Boolean(cpData.isFollowUp),
      targetedResearchMode: Boolean(cpData.targetedResearchMode),
      replayedFromRunId: sourceRunId,
    },
    model,
    attempts: 1,
    startedAt: now,
    heartbeatAt: now,
    completedAt: null,
  });

  const scopedDocIds = sessionScopedDocIdsMap.get(session.id);
  launchPipelineAsync(
    session,
    prompt,
    assistantMsg.id,
    model,
    thinkingLevel,
    researchMode,
    Boolean(cpData.isFollowUp),
    scopedDocIds,
    {
      runId: newRunId,
      targetedResearchMode: Boolean(cpData.targetedResearchMode),
      resumeCheckpoint: replayCp,
    },
  );
  structuredLogger.info('runs', `Replayed ${sourceRunId} -> ${newRunId}`, {
    runId: newRunId,
    councilId,
    stage: 'planning',
    meta: { replayedFromRunId: sourceRunId },
  });
  return { runId: newRunId, replayedFromRunId: sourceRunId, session, kind: source.kind };
}

export function rerunCouncilRunFromStage(
  councilId: string,
  sourceRunId: string,
  stage: RerunnableStage,
): { runId: string; rerunFromRunId: string; stage: RerunnableStage; session: CouncilSession; kind: string } {
  const session = getCouncilSession(councilId);
  if (!session) {
    throw new Error('Council session not found.');
  }
  const source = getRunCheckpoint(sourceRunId);
  if (!source || source.councilId !== councilId) {
    throw new Error(`Run checkpoint "${sourceRunId}" not found for council "${councilId}".`);
  }

  const cpData = source.checkpoint ?? {};
  const prompt =
    typeof cpData.userPrompt === 'string' && cpData.userPrompt.trim()
      ? cpData.userPrompt
      : session.researchBrief;
  const model = resolveCatalogModel(
    typeof cpData.model === 'string' ? cpData.model : source.model,
    session.defaultModel,
  );
  const newRunId = uid('run');
  const now = nowIso();

  if (stage === 'storm') {
    const focusPrompt =
      typeof cpData.focusPrompt === 'string' && cpData.focusPrompt.trim()
        ? cpData.focusPrompt.trim()
        : undefined;
    const customPersonas = Array.isArray(cpData.customPersonas)
      ? (cpData.customPersonas as CustomStormPersona[])
      : undefined;
    upsertRunCheckpoint({
      runId: newRunId,
      councilId,
      branchId: source.branchId || session.activeBranchId || 'main',
      kind: 'storm',
      status: 'queued',
      currentStage: 'storm_init',
      completedStages: [],
      checkpoint: {
        focusPrompt: focusPrompt ?? '',
        userPrompt: prompt,
        model,
        rerunFromRunId: sourceRunId,
        rerunFromStage: 'storm',
      },
      model,
      attempts: 1,
      startedAt: now,
      heartbeatAt: now,
      completedAt: null,
    });
    const timer = setTimeout(() => {
      untrackSessionTimer(councilId, timer);
      void runSessionStormRoundtable(session, focusPrompt, customPersonas, undefined, {
        runId: newRunId,
      }).catch((err) => {
        structuredLogger.error('storm', `Rerun STORM failed: ${err instanceof Error ? err.message : String(err)}`, {
          runId: newRunId,
          councilId,
          stage: 'storm',
        });
      });
    }, 20);
    timer.unref?.();
    trackSessionTimer(councilId, timer);
    return { runId: newRunId, rerunFromRunId: sourceRunId, stage, session, kind: 'storm' };
  }

  const pruned = pruneCheckpointForRerunFrom(source.completedStages, cpData, stage);
  const thinkingLevel = normalizeThinkingLevel(
    model,
    typeof cpData.thinkingLevel === 'string'
      ? (cpData.thinkingLevel as ThinkingLevelOption)
      : session.defaultThinkingLevel,
  );
  const researchMode = normalizeResearchMode(
    typeof cpData.researchMode === 'string'
      ? (cpData.researchMode as ResearchMode)
      : session.researchMode,
  );

  const assistantMsg: ChatMessage = {
    id: uid('chat'),
    role: 'assistant',
    text: `Re-running from stage "${stage}" (forked from ${sourceRunId})...`,
    timestamp: now,
    startedAt: now,
    updatedAt: now,
    branchId: source.branchId || session.activeBranchId || 'main',
    status: 'streaming',
    model,
    thinkingLevel,
    researchMode,
    stage:
      stage === 'planning'
        ? 'planning'
        : stage === 'scout' || stage === 'critique_matrix'
          ? 'researching'
          : stage === 'synthesis'
            ? 'synthesizing'
            : 'auditing',
    runId: newRunId,
  };
  session.chat.push(assistantMsg);
  session.status = 'active';
  session.orchestrationStage = assistantMsg.stage ?? 'planning';
  session.updatedAt = now;
  rebuildNarratorView(session);
  broadcastSession(session, { immediate: true });

  const clonedCp = upsertRunCheckpoint({
    runId: newRunId,
    councilId,
    branchId: source.branchId || session.activeBranchId || 'main',
    assistantMsgId: assistantMsg.id,
    kind: source.kind === 'storm' ? 'full_deep_research' : source.kind,
    status: 'queued',
    currentStage: stage,
    completedStages: pruned.completedStages,
    checkpoint: {
      ...pruned.checkpointData,
      userPrompt: prompt,
      model,
      thinkingLevel,
      researchMode,
      rerunFromRunId: sourceRunId,
      rerunFromStage: stage,
    },
    model,
    attempts: 1,
    startedAt: now,
    heartbeatAt: now,
    completedAt: null,
  });

  const scopedDocIds = sessionScopedDocIdsMap.get(session.id);
  launchPipelineAsync(
    session,
    prompt,
    assistantMsg.id,
    model,
    thinkingLevel,
    researchMode,
    Boolean(cpData.isFollowUp),
    scopedDocIds,
    {
      runId: newRunId,
      targetedResearchMode: Boolean(cpData.targetedResearchMode),
      resumeCheckpoint: clonedCp,
    },
  );
  structuredLogger.info('runs', `Re-running ${sourceRunId} -> ${newRunId} from stage "${stage}"`, {
    runId: newRunId,
    councilId,
    stage,
    meta: { rerunFromRunId: sourceRunId, keptStages: pruned.completedStages },
  });
  return { runId: newRunId, rerunFromRunId: sourceRunId, stage, session, kind: clonedCp.kind };
}

export function resumeInterruptedRun(
  councilId: string,
  runId: string,
): { runId: string; session: CouncilSession } {
  const session = getCouncilSession(councilId);
  if (!session) {
    throw new Error('Council session not found.');
  }
  const checkpoint = getRunCheckpoint(runId);
  if (!checkpoint || checkpoint.councilId !== councilId) {
    throw new Error(`Run checkpoint "${runId}" not found for council "${councilId}".`);
  }
  if (checkpoint.status === 'completed') {
    throw new Error(`Run "${runId}" is already completed.`);
  }
  if (checkpoint.status === 'running' && isActiveRun(councilId, runId)) {
    throw new Error(`Run "${runId}" is currently running.`);
  }

  const cpData = checkpoint.checkpoint ?? {};
  const prompt = typeof cpData.userPrompt === 'string' && cpData.userPrompt.trim()
    ? cpData.userPrompt
    : session.researchBrief;
  const model = resolveCatalogModel(
    typeof cpData.model === 'string' ? cpData.model : checkpoint.model,
    session.defaultModel,
  );
  const thinkingLevel = normalizeThinkingLevel(
    model,
    typeof cpData.thinkingLevel === 'string'
      ? (cpData.thinkingLevel as ThinkingLevelOption)
      : session.defaultThinkingLevel,
  );
  const researchMode = normalizeResearchMode(
    typeof cpData.researchMode === 'string'
      ? (cpData.researchMode as ResearchMode)
      : session.researchMode,
  );
  const isFollowUp = Boolean(cpData.isFollowUp);
  const targetedResearchMode = Boolean(cpData.targetedResearchMode);

  let assistantMsgId = checkpoint.assistantMsgId || '';
  const existingMsg = assistantMsgId ? session.chat.find((m) => m.id === assistantMsgId) : undefined;
  if (existingMsg) {
    existingMsg.stage = 'planning';
    existingMsg.status = 'streaming';
    existingMsg.runId = runId;
    existingMsg.updatedAt = nowIso();
    existingMsg.errorMessage = undefined;
  } else {
    const newAssistant: ChatMessage = {
      id: uid('chat'),
      role: 'assistant',
      text: `Resuming interrupted run from stage "${checkpoint.currentStage}"...`,
      timestamp: nowIso(),
      startedAt: nowIso(),
      updatedAt: nowIso(),
      branchId: checkpoint.branchId || session.activeBranchId || 'main',
      status: 'streaming',
      model,
      thinkingLevel,
      researchMode,
      stage: 'planning',
      runId,
    };
    session.chat.push(newAssistant);
    assistantMsgId = newAssistant.id;
  }

  session.status = 'active';
  session.orchestrationStage = 'planning';
  session.updatedAt = nowIso();
  rebuildNarratorView(session);
  broadcastSession(session, { immediate: true });

  const scopedDocIds = sessionScopedDocIdsMap.get(session.id);
  launchPipelineAsync(
    session,
    prompt,
    assistantMsgId,
    model,
    thinkingLevel,
    researchMode,
    isFollowUp,
    scopedDocIds,
    {
      runId,
      targetedResearchMode,
      resumeCheckpoint: checkpoint,
    },
  );
  return { runId, session };
}

function getInitialStatusTextForIntent(
  classification: ClassifiedChatIntent,
  selectedMode: ResearchMode,
  isFollowUp: boolean,
): string {
  if (classification.intent === 'chat_qa') return 'Council Chair is replying...';
  if (classification.intent === 'report_edit') return 'Chief Editor is applying your update to the report...';
  if (classification.intent === 'targeted_research_append') {
    return classification.targetedKind === 'recheck_verify'
      ? 'Dispatching focused verification scouts to recheck and update the target section...'
      : 'Dispatching focused research scouts to investigate and append the new section...';
  }
  return isFollowUp
    ? `${getResearchModeProfile(selectedMode).label} mode · Council Chair is analyzing your research directive and dispatching sub-agents...`
    : `${getResearchModeProfile(selectedMode).label} mode · Council Chair is structuring research tracks and anchoring your thesis...`;
}

function createChatTurnMessages(
  prompt: string,
  model: string,
  thinkingLevel: ThinkingLevelOption,
  researchMode: ResearchMode,
  chatMode: ChatRoutingMode,
  classification: ClassifiedChatIntent,
  isFollowUp: boolean,
  branchId = 'main',
): [ChatMessageWithRoutingMeta, ChatMessageWithRoutingMeta] {
  const ts = nowIso();
  return [
    {
      id: uid('chat'),
      role: 'user',
      text: prompt,
      timestamp: ts,
      startedAt: ts,
      updatedAt: ts,
      branchId,
      status: 'complete',
      model,
      thinkingLevel,
      researchMode,
      chatMode,
    },
    {
      id: uid('chat'),
      role: 'assistant',
      text: getInitialStatusTextForIntent(classification, researchMode, isFollowUp),
      timestamp: ts,
      startedAt: ts,
      updatedAt: ts,
      branchId,
      status: 'streaming',
      model,
      thinkingLevel,
      researchMode,
      stage: 'planning',
      reportUpdated: false,
      routingMeta: { intent: classification.intent, updatedReport: false, subAgentsUsed: 0, partsCompleted: 0 },
    },
  ];
}

export function startChatResearchCouncil(params: {
  prompt: string;
  model?: string;
  thinkingLevel?: ThinkingLevelOption;
  providerMode?: ProviderRoutingMode;
  researchMode?: ResearchMode;
  modelPolicy?: SessionModelPolicy;
  scopedDocIds?: string[];
  chatMode?: ChatRoutingMode;
  subAgentCount?: number;
  pinnedModel?: string;
  budgetCapUsd?: number;
  depsOverride?: ReportUpdateDeps;
}): CouncilSession {
  const prompt = params.prompt.trim();
  if (!prompt) throw new Error('Please enter a research topic or prompt.');

  const selectedModel = resolveCatalogModel(params.model, DEFAULT_MODEL);
  const selectedThinking = normalizeThinkingLevel(selectedModel, params.thinkingLevel);
  const selectedMode = normalizeResearchMode(params.researchMode);
  const chatMode = normalizeChatRoutingMode(params.chatMode);

  const classification = classifyChatIntent({
    prompt,
    hasExistingReport: false,
    explicitMode: chatMode,
    subAgentCount: params.subAgentCount,
    pinnedModel: params.pinnedModel,
  });

  const session = createCouncilSession({
    title: classification.intent === 'chat_qa' ? 'New Council Chat' : deriveCleanTopicTitle(prompt),
    researchBrief: prompt,
    model: selectedModel,
    thinkingLevel: selectedThinking,
    providerPolicy: { mode: params.providerMode ?? 'auto', enabledProviders: [...ALL_RESEARCH_PROVIDERS], fallbackToGoogleSearch: true },
    autoRun: false,
    skipPresetWorkers: true,
  });
  session.researchMode = selectedMode;
  if (params.modelPolicy) session.modelPolicy = params.modelPolicy;
  if (typeof params.budgetCapUsd === 'number' && Number.isFinite(params.budgetCapUsd) && params.budgetCapUsd > 0) {
    const summary = setSessionBudgetCap(session.id, params.budgetCapUsd);
    session.budgetCapUsd = summary.budgetCapUsd;
    session.usageSummary = summary;
    setCouncilBudgetCapInDb(session.id, summary.budgetCapUsd ?? null);
  }

  const [userMsg, assistantMsg] = createChatTurnMessages(
    prompt,
    selectedModel,
    selectedThinking,
    selectedMode,
    chatMode,
    classification,
    false,
    session.activeBranchId ?? 'main',
  );
  session.chat.push(userMsg, assistantMsg);
  session.orchestrationStage = 'planning';
  broadcastSession(session, { immediate: true });

  const effectiveScopedIds = params.scopedDocIds?.length ? params.scopedDocIds : pendingNextRunScopedDocIds;
  pendingNextRunScopedDocIds = undefined;
  if (effectiveScopedIds?.length) sessionScopedDocIdsMap.set(session.id, effectiveScopedIds);

  if (classification.intent in INTENT_HANDLERS) {
    launchChatIntentAsync(session, prompt, assistantMsg.id, selectedModel, selectedThinking, classification, params.depsOverride);
    return session;
  }

  launchPipelineAsync(session, prompt, assistantMsg.id, selectedModel, selectedThinking, selectedMode, false, effectiveScopedIds, {
    targetedResearchMode: false,
    subAgentCount: classification.requestedSubAgentCount ?? params.subAgentCount,
    pinnedModel: classification.requestedPinnedModel ?? params.pinnedModel,
  });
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
    chatMode?: ChatRoutingMode;
    subAgentCount?: number;
    pinnedModel?: string;
    depsOverride?: ReportUpdateDeps;
  },
): CouncilSession {
  const prompt = params.prompt.trim();
  if (!prompt) throw new Error('Message cannot be empty.');

  const selectedModel = resolveCatalogModel(params.model, session.defaultModel);
  const selectedThinking = normalizeThinkingLevel(selectedModel, params.thinkingLevel ?? session.defaultThinkingLevel);
  const selectedMode = normalizeResearchMode(params.researchMode ?? session.researchMode);
  const chatMode = normalizeChatRoutingMode(params.chatMode);

  const classification = classifyChatIntent({
    prompt,
    hasExistingReport: session.report.markdown.trim().length > 80,
    explicitMode: chatMode,
    messageHistory: session.chat.map((m) => ({ role: m.role, text: m.text })),
    subAgentCount: params.subAgentCount,
    pinnedModel: params.pinnedModel,
  });

  session.defaultModel = selectedModel;
  session.defaultThinkingLevel = selectedThinking;
  session.researchMode = selectedMode;
  if (params.providerMode) session.providerPolicy = { ...session.providerPolicy, mode: params.providerMode };
  session.status = 'active';
  session.orchestrationStage = 'planning';

  for (const m of session.chat) {
    if (m.role === 'assistant' && m.status === 'streaming') {
      m.status = 'stopped';
      m.stage = 'stopped';
      m.updatedAt = nowIso();
      if (!m.text.trim() && m.partialText?.trim()) {
        m.text = m.partialText;
      }
    }
  }

  const [userMsg, assistantMsg] = createChatTurnMessages(
    prompt,
    selectedModel,
    selectedThinking,
    selectedMode,
    chatMode,
    classification,
    true,
    session.activeBranchId ?? 'main',
  );
  session.chat.push(userMsg, assistantMsg);
  broadcastSession(session, { immediate: true });

  const effectiveScopedIds = params.scopedDocIds?.length ? params.scopedDocIds : sessionScopedDocIdsMap.get(session.id);
  if (params.scopedDocIds) setSessionScopedDocIds(session.id, params.scopedDocIds);

  if (classification.intent in INTENT_HANDLERS) {
    launchChatIntentAsync(session, prompt, assistantMsg.id, selectedModel, selectedThinking, classification, params.depsOverride);
    return session;
  }

  launchPipelineAsync(session, prompt, assistantMsg.id, selectedModel, selectedThinking, selectedMode, true, effectiveScopedIds, {
    targetedResearchMode: false,
    subAgentCount: classification.requestedSubAgentCount ?? params.subAgentCount,
    pinnedModel: classification.requestedPinnedModel ?? params.pinnedModel,
  });
  return session;
}

export function stopChatResearch(session: CouncilSession): CouncilSession {
  abortActiveRun(session.id);
  for (const m of session.members) if (m.state === 'working') m.state = 'waiting';
  const lastAssistant = [...session.chat].reverse().find((m) => m.role === 'assistant');
  if (lastAssistant && (lastAssistant.stage === 'planning' || lastAssistant.stage === 'researching' || lastAssistant.stage === 'synthesizing' || lastAssistant.stage === 'auditing')) {
    const hasPartial = Boolean(lastAssistant.partialText && lastAssistant.partialText.trim().length > 0);
    lastAssistant.stage = 'stopped';
    lastAssistant.status = hasPartial ? 'partial' : 'stopped';
    lastAssistant.updatedAt = nowIso();
    if (!hasPartial) {
      lastAssistant.text = 'Research run stopped. You can edit your message above and resend, or click Retry to resume.';
    }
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
    chatMode?: ChatRoutingMode;
    depsOverride?: ReportUpdateDeps;
  },
): CouncilSession {
  const prompt = params.prompt.trim();
  if (!prompt) throw new Error('Edited message cannot be empty.');
  const idx = session.chat.findIndex((m) => m.id === messageId && m.role === 'user');
  if (idx === -1) throw new Error('User message not found.');

  abortActiveRun(session.id);
  const selectedModel = resolveCatalogModel(params.model, session.defaultModel);
  const selectedThinking = normalizeThinkingLevel(selectedModel, params.thinkingLevel ?? session.defaultThinkingLevel);
  const selectedMode = normalizeResearchMode(params.researchMode ?? session.chat[idx]?.researchMode ?? session.researchMode);
  const chatMode = normalizeChatRoutingMode(params.chatMode ?? session.chat[idx]?.chatMode);

  const priorHistory = session.chat.slice(0, idx).map((m) => ({ role: m.role, text: m.text }));
  const classification = classifyChatIntent({
    prompt,
    hasExistingReport: session.report.markdown.trim().length > 80,
    explicitMode: chatMode,
    messageHistory: priorHistory,
  });

  session.defaultModel = selectedModel;
  session.defaultThinkingLevel = selectedThinking;
  session.researchMode = selectedMode;
  if (params.providerMode) session.providerPolicy = { ...session.providerPolicy, mode: params.providerMode };

  const isFirstTurn = idx === 0;
  if (isFirstTurn && classification.intent !== 'chat_qa' && classification.intent !== 'report_edit') {
    session.researchBrief = prompt;
    session.title = deriveCleanTopicTitle(prompt);
  }

  // Persist current session state before branching so the original branch is guaranteed durable in chats.db (C-02).
  saveCouncilSessionToDb(session);

  const targetUserMsg = session.chat[idx];
  const ts = nowIso();
  const updatedUserMsg: ChatMessage = {
    id: uid('chat'),
    role: 'user',
    text: prompt,
    timestamp: ts,
    startedAt: ts,
    updatedAt: ts,
    status: 'complete',
    model: selectedModel,
    thinkingLevel: selectedThinking,
    researchMode: selectedMode,
    chatMode,
  };
  const newAssistantMsg: ChatMessage = {
    id: uid('chat'),
    role: 'assistant',
    text: getInitialStatusTextForIntent(classification, selectedMode, !isFirstTurn),
    timestamp: ts,
    startedAt: ts,
    updatedAt: ts,
    status: 'streaming',
    model: selectedModel,
    thinkingLevel: selectedThinking,
    researchMode: selectedMode,
    stage: 'planning',
    reportUpdated: false,
    routingMeta: { intent: classification.intent, updatedReport: false, subAgentsUsed: 0, partsCompleted: 0 },
  };

  const forked = forkChatBranchFromMessage({
    councilId: session.id,
    targetMessageId: targetUserMsg.id,
    updatedUserMsg,
    newAssistantMsg,
    label: `Branch from #${targetUserMsg.seq ?? idx + 1}`,
    newTitle: session.title,
    newBrief: session.researchBrief,
  });

  session.activeBranchId = forked.branch.branchId;
  session.chat = forked.messages;
  session.status = 'active';
  session.orchestrationStage = 'planning';
  session.updatedAt = ts;
  rebuildNarratorView(session);
  broadcastSession(session, { immediate: true });

  const launchedAssistantId = forked.newAssistantMsg.id;
  if (classification.intent in INTENT_HANDLERS) {
    launchChatIntentAsync(
      session,
      prompt,
      launchedAssistantId,
      selectedModel,
      selectedThinking,
      classification,
      params.depsOverride,
    );
    return session;
  }

  const effectiveScopedIds = sessionScopedDocIdsMap.get(session.id);
  launchPipelineAsync(session, prompt, launchedAssistantId, selectedModel, selectedThinking, selectedMode, !isFirstTurn, effectiveScopedIds, {
    targetedResearchMode: false,
    subAgentCount: classification.requestedSubAgentCount,
    pinnedModel: classification.requestedPinnedModel,
  });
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
    chatMode?: ChatRoutingMode;
    depsOverride?: ReportUpdateDeps;
  },
): CouncilSession {
  let userIdx = session.chat.findIndex((m) => m.id === messageId && m.role === 'user');
  if (userIdx === -1) {
    const assistIdx = session.chat.findIndex((m) => m.id === messageId && m.role === 'assistant');
    if (assistIdx > 0 && session.chat[assistIdx - 1]?.role === 'user') userIdx = assistIdx - 1;
  }
  if (userIdx === -1) throw new Error('Message to retry was not found.');

  const userMsg = session.chat[userIdx];
  return editChatMessageAndResend(session, userMsg.id, {
    prompt: userMsg.text,
    model: params?.model ?? session.defaultModel,
    thinkingLevel: params?.thinkingLevel ?? session.defaultThinkingLevel,
    providerMode: params?.providerMode ?? session.providerPolicy.mode,
    researchMode: params?.researchMode ?? userMsg.researchMode ?? session.researchMode,
    chatMode: params?.chatMode ?? userMsg.chatMode,
    depsOverride: params?.depsOverride,
  });
}

export const wakeAllCouncilPieces = async (
  session: CouncilSession,
  directive?: string,
  externalSignal?: AbortSignal,
) => {
  const { controller, release } = registerSessionAbortController(session.id, externalSignal);
  try {
    return await wakeAllCouncilPiecesImpl(
      session,
      { broadcastSession, triggerManualMemberRun },
      directive,
      controller.signal,
    );
  } finally {
    release();
  }
};

export const runManualCitationAuditPass = async (
  session: CouncilSession,
  externalSignal?: AbortSignal,
) => {
  const { controller, release } = registerSessionAbortController(session.id, externalSignal);
  try {
    return await runManualCitationAuditPassImpl(
      session,
      { broadcastSession, addPieceToCouncil },
      controller.signal,
    );
  } finally {
    release();
  }
};

export const reallocateCouncilSubAgentModels = (session: CouncilSession, preferredModel?: string) =>
  reallocateCouncilSubAgentModelsImpl(session, broadcastSession, preferredModel);

export const runSessionMatrixExtraction = async (
  session: CouncilSession,
  customColumns?: Array<{ id?: string; label: string; description?: string; isCustom?: boolean }>,
  externalSignal?: AbortSignal,
) => {
  const { controller, release } = registerSessionAbortController(session.id, externalSignal);
  try {
    return await runSessionMatrixExtractionImpl(
      session,
      broadcastSession,
      customColumns,
      controller.signal,
    );
  } finally {
    release();
  }
};

export const addSessionMatrixCustomColumn = async (
  session: CouncilSession,
  column: { label: string; description?: string },
  externalSignal?: AbortSignal,
) => {
  const { controller, release } = registerSessionAbortController(session.id, externalSignal);
  try {
    return await addSessionMatrixCustomColumnImpl(
      session,
      broadcastSession,
      column,
      controller.signal,
    );
  } finally {
    release();
  }
};

export const runSessionStormRoundtable = async (
  session: CouncilSession,
  focusPrompt?: string,
  customPersonas?: CustomStormPersona[],
  externalSignal?: AbortSignal,
  options?: { runId?: string; resumeRunId?: string },
) => {
  const { controller, release } = registerSessionAbortController(session.id, externalSignal);
  try {
    return await runSessionStormRoundtableImpl(
      session,
      broadcastSession,
      focusPrompt,
      customPersonas,
      controller.signal,
      options,
    );
  } finally {
    release();
  }
};

export function persistAndBroadcastSession(session: CouncilSession, immediate = true): CouncilSession {
  session.updatedAt = nowIso();
  rebuildNarratorView(session);
  if (immediate) saveCouncilSession(session);
  else scheduleSaveCouncilSession(session);
  broadcastSession(session, { immediate });
  return session;
}

export const enrichSessionEpistemicMetadata = async (
  session: CouncilSession,
  options?: { checkRetractions?: boolean; classifyStance?: boolean },
  externalSignal?: AbortSignal,
) => {
  const { controller, release } = registerSessionAbortController(session.id, externalSignal);
  try {
    return await enrichSessionEpistemicMetadataImpl(
      session,
      broadcastSession,
      options,
      controller.signal,
    );
  } finally {
    release();
  }
};

export const runSessionFullNliAudit = async (
  session: CouncilSession,
  modelOverride?: string,
  externalSignal?: AbortSignal,
) => {
  const { controller, release } = registerSessionAbortController(session.id, externalSignal);
  try {
    return await runSessionFullNliAuditImpl(
      session,
      broadcastSession,
      modelOverride,
      controller.signal,
    );
  } finally {
    release();
  }
};

setTelemetryBroadcastCallback((session) => broadcastSession(session));
setBoardRuntimeCallbacks({ broadcastSession, ensureMonitorTimer, stopMonitorTimer, scheduleMemberWake });
