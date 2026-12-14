import type { Response } from 'express';
import type {
  AgentTurnEntry,
  BoardMessage,
  ChatMessage,
  CouncilMember,
  CouncilSession,
  CouncilSummary,
  CustomStormPersona,
  MemberRole,
  ModelCatalogEntry,
  ProviderRoutingMode,
  ProviderRoutingPolicy,
  ResearchMode,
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
  listCouncilSummaries,
  loadCouncilSession,
  loadDefaultPrefs,
  saveCouncilSession,
  scheduleCouncilSessionSave,
} from './workspaceStore';
import { isProviderConfigured } from './researchMesh';
import {
  getResearchModeProfile,
  normalizeResearchMode,
} from '../src/council/researchMode';
import { getCachedModelCatalog } from './modelCatalog';
import {
  deleteCouncilRevisions,
  saveReportRevisionSnapshot,
} from './revisionsDb';
import { runWithModelPolicy } from './coarenaFetchInterceptor';
import { isLlmProviderConfigured } from './llmProviderClient';
import {
  clearSessionUsageCache,
  getSessionUsageSummary,
  setSessionBudgetCap,
} from './costLedger';
import type { StructuredModelCallParams } from './scholarlyPipeline';
import { createSseSessionHub } from './engine/sseDiff';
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
import {
  executeChatResearchPipeline,
  type ChatResearchPipelineOptions,
} from './engine/chatResearchPipeline';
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
  persistAndBroadcastSession as persistAndBroadcastSessionImpl,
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
export {
  parseAndEnsureResearchPlan,
  type ResearchPlanSchemaOutput,
} from './engine/researchPlan';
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

const sessions = new Map<string, CouncilSession>();
const sseHub = createSseSessionHub();
const activeTurnLocks = new Set<string>();
const monitorTimers = new Map<string, NodeJS.Timeout>();
const pendingWakeQueues = new Map<string, Set<string>>();
const activeRunControllers = new Map<string, AbortController>();
const sessionScopedDocIdsMap = new Map<string, string[]>();
let pendingNextRunScopedDocIds: string[] | undefined;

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

export function broadcastSession(
  session: CouncilSession,
  options?: { immediate?: boolean },
): void {
  if (!sessions.has(session.id)) {
    return;
  }
  sseHub.scheduleBroadcast(session, { immediate: options?.immediate, debounceMs: 120 });
  scheduleCouncilSessionSave(session, options);
}

export function subscribeToCouncilStream(
  councilId: string,
  res: Response,
  options?: { legacy?: boolean },
): () => void {
  const session = getCouncilSession(councilId);
  if (!session) {
    return () => {};
  }
  return sseHub.registerClient(session, res, options);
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

function abortActiveRun(councilId: string): void {
  const existing = activeRunControllers.get(councilId);
  if (existing) {
    existing.abort();
    activeRunControllers.delete(councilId);
  }
}

export function removeCouncilSession(councilId: string): boolean {
  abortActiveRun(councilId);
  stopMonitorTimer(councilId);
  pendingWakeQueues.delete(councilId);
  sessions.delete(councilId);
  sessionScopedDocIdsMap.delete(councilId);
  try {
    deleteCouncilRevisions(councilId);
  } catch {}
  clearSessionUsageCache(councilId);
  sseHub.closeCouncilClients(councilId);
  cancelPendingWorkspaceSave(councilId);
  return deleteCouncilWorkspace(councilId);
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

export async function runMemberTurn(councilId: string, memberName: string): Promise<void> {
  return runMemberTurnWithDeps(councilId, memberName, {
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
  });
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
  } catch {}
  rebuildNarratorView(session);
  broadcastSession(session);
  return session;
}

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
  pipelineOptions?: ChatResearchPipelineOptions,
): void {
  abortActiveRun(session.id);
  const controller = new AbortController();
  activeRunControllers.set(session.id, controller);

  setTimeout(() => {
    runWithModelPolicy(session.modelPolicy, () =>
      runWithTelemetryContext(
        { session, agentName: 'coordinator', stage: 'research' },
        async () => {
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
            },
            scopedDocIds,
            pipelineOptions,
          );
          const msg = session.chat.find((m) => m.id === assistantMsgId) as
            | ChatMessageWithRoutingMeta
            | undefined;
          if (msg && !msg.routingMeta) {
            const subAgentsUsed = Math.max(
              pipelineOptions?.subAgentCount ?? 0,
              session.members.filter(
                (m) => m.state !== 'killed' && !isSystemObserver(m.name) && m.role !== 'coordinator',
              ).length,
            );
            const partsCompleted = Math.max(
              1,
              msg.researchStats?.chaptersDrafted ?? session.sections.length ?? 1,
            );
            attachRoutingMeta(msg, {
              intent: pipelineOptions?.targetedResearchMode
                ? 'targeted_research_append'
                : 'full_deep_research',
              updatedReport: Boolean(msg.reportUpdated || session.report.markdown.trim().length > 0),
              subAgentsUsed,
              partsCompleted: msg.stage === 'done' ? partsCompleted : 0,
            });
            broadcastSession(session, { immediate: true });
          }
        },
      ),
    ).catch((err) => console.error('Chat research pipeline error:', err));
  }, 40);
}

function launchChatIntentAsync(
  session: CouncilSession,
  prompt: string,
  assistantMsgId: string,
  model: string,
  thinkingLevel: ThinkingLevelOption,
  classification: ClassifiedChatIntent,
  depsOverride?: ReportUpdateDeps,
): void {
  abortActiveRun(session.id);
  const controller = new AbortController();
  activeRunControllers.set(session.id, controller);

  const deps: ReportUpdateDeps = {
    broadcastSession,
    getModelCatalog,
    ...depsOverride,
  };

  setTimeout(() => {
    runWithModelPolicy(session.modelPolicy, () =>
      runWithTelemetryContext(
        { session, agentName: 'coordinator', stage: classification.intent },
        async () => {
          try {
            if (classification.intent === 'chat_qa') {
              await handleChatQa({
                session,
                prompt,
                assistantMsgId,
                model,
                thinkingLevel,
                classification,
                signal: controller.signal,
                deps,
              });
            } else if (classification.intent === 'report_edit') {
              await handleReportEdit({
                session,
                prompt,
                assistantMsgId,
                model,
                thinkingLevel,
                classification,
                signal: controller.signal,
                deps,
              });
            } else if (classification.intent === 'targeted_research_append') {
              await handleTargetedResearchAppend({
                session,
                prompt,
                assistantMsgId,
                model,
                thinkingLevel,
                classification,
                signal: controller.signal,
                deps,
              });
            }
          } finally {
            if (activeRunControllers.get(session.id) === controller) {
              activeRunControllers.delete(session.id);
            }
          }
        },
      ),
    ).catch((err) => console.error('Chat intent handler error:', err));
  }, 20);
}

function getInitialStatusTextForIntent(
  classification: ClassifiedChatIntent,
  selectedMode: ResearchMode,
  isFollowUp: boolean,
): string {
  if (classification.intent === 'chat_qa') {
    return 'Council Chair is replying...';
  }
  if (classification.intent === 'report_edit') {
    return 'Chief Editor is applying your update to the report...';
  }
  if (classification.intent === 'targeted_research_append') {
    return classification.targetedKind === 'recheck_verify'
      ? 'Dispatching focused verification scouts to recheck and update the target section...'
      : 'Dispatching focused research scouts to investigate and append the new section...';
  }
  return isFollowUp
    ? `${getResearchModeProfile(selectedMode).label} mode · Council Chair is analyzing your research directive and dispatching sub-agents...`
    : `${getResearchModeProfile(selectedMode).label} mode · Council Chair is structuring research tracks and anchoring your thesis...`;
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
  depsOverride?: ReportUpdateDeps;
}): CouncilSession {
  const prompt = params.prompt.trim();
  if (!prompt) {
    throw new Error('Please enter a research topic or prompt.');
  }

  const catalogIds = new Set(getModelCatalog().map((m) => m.id));
  const selectedModel = params.model && catalogIds.has(params.model) ? params.model : DEFAULT_MODEL;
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

  const initialTitle =
    classification.intent === 'chat_qa' ? 'New Council Chat' : deriveCleanTopicTitle(prompt);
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
  const userMsg: ChatMessageWithRoutingMeta = {
    id: uid('chat'),
    role: 'user',
    text: prompt,
    timestamp: ts,
    model: selectedModel,
    thinkingLevel: selectedThinking,
    researchMode: selectedMode,
    chatMode,
  };
  const assistantMsg: ChatMessageWithRoutingMeta = {
    id: uid('chat'),
    role: 'assistant',
    text: getInitialStatusTextForIntent(classification, selectedMode, false),
    timestamp: ts,
    model: selectedModel,
    thinkingLevel: selectedThinking,
    researchMode: selectedMode,
    stage: 'planning',
    reportUpdated: false,
    routingMeta: {
      intent: classification.intent,
      updatedReport: false,
      subAgentsUsed: 0,
      partsCompleted: 0,
    },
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

  if (classification.intent === 'chat_qa') {
    launchChatIntentAsync(
      session,
      prompt,
      assistantMsg.id,
      selectedModel,
      selectedThinking,
      classification,
      params.depsOverride,
    );
    return session;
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
    {
      targetedResearchMode: false,
      subAgentCount: classification.requestedSubAgentCount ?? params.subAgentCount,
      pinnedModel: classification.requestedPinnedModel ?? params.pinnedModel,
    },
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
    chatMode?: ChatRoutingMode;
    subAgentCount?: number;
    pinnedModel?: string;
    depsOverride?: ReportUpdateDeps;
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
  const chatMode = normalizeChatRoutingMode(params.chatMode);
  const hasExistingReport = session.report.markdown.trim().length > 80;

  const classification = classifyChatIntent({
    prompt,
    hasExistingReport,
    explicitMode: chatMode,
    messageHistory: session.chat.map((m) => ({ role: m.role, text: m.text })),
    subAgentCount: params.subAgentCount,
    pinnedModel: params.pinnedModel,
  });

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
  const userMsg: ChatMessageWithRoutingMeta = {
    id: uid('chat'),
    role: 'user',
    text: prompt,
    timestamp: ts,
    model: selectedModel,
    thinkingLevel: selectedThinking,
    researchMode: selectedMode,
    chatMode,
  };
  const assistantMsg: ChatMessageWithRoutingMeta = {
    id: uid('chat'),
    role: 'assistant',
    text: getInitialStatusTextForIntent(classification, selectedMode, true),
    timestamp: ts,
    model: selectedModel,
    thinkingLevel: selectedThinking,
    researchMode: selectedMode,
    stage: 'planning',
    reportUpdated: false,
    routingMeta: {
      intent: classification.intent,
      updatedReport: false,
      subAgentsUsed: 0,
      partsCompleted: 0,
    },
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

  if (
    classification.intent === 'chat_qa' ||
    classification.intent === 'report_edit' ||
    classification.intent === 'targeted_research_append'
  ) {
    launchChatIntentAsync(
      session,
      prompt,
      assistantMsg.id,
      selectedModel,
      selectedThinking,
      classification,
      params.depsOverride,
    );
    return session;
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
    {
      targetedResearchMode: false,
      subAgentCount: classification.requestedSubAgentCount ?? params.subAgentCount,
      pinnedModel: classification.requestedPinnedModel ?? params.pinnedModel,
    },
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

export async function wakeAllCouncilPieces(
  session: CouncilSession,
  directive?: string,
) {
  return wakeAllCouncilPiecesImpl(
    session,
    { broadcastSession, triggerManualMemberRun },
    directive,
  );
}

export async function runManualCitationAuditPass(session: CouncilSession) {
  return runManualCitationAuditPassImpl(session, {
    broadcastSession,
    addPieceToCouncil,
  });
}

export async function reallocateCouncilSubAgentModels(
  session: CouncilSession,
  preferredModel?: string,
) {
  return reallocateCouncilSubAgentModelsImpl(session, broadcastSession, preferredModel);
}

export async function runSessionMatrixExtraction(
  session: CouncilSession,
  customColumns?: Array<{ id?: string; label: string; description?: string; isCustom?: boolean }>,
) {
  return runSessionMatrixExtractionImpl(session, broadcastSession, customColumns);
}

export async function addSessionMatrixCustomColumn(
  session: CouncilSession,
  column: { label: string; description?: string },
) {
  return addSessionMatrixCustomColumnImpl(session, broadcastSession, column);
}

export async function runSessionStormRoundtable(
  session: CouncilSession,
  focusPrompt?: string,
  customPersonas?: CustomStormPersona[],
) {
  return runSessionStormRoundtableImpl(session, broadcastSession, focusPrompt, customPersonas);
}

export function persistAndBroadcastSession(session: CouncilSession, immediate = true): CouncilSession {
  return persistAndBroadcastSessionImpl(session, broadcastSession, immediate);
}

export async function enrichSessionEpistemicMetadata(
  session: CouncilSession,
  options?: { checkRetractions?: boolean; classifyStance?: boolean },
) {
  return enrichSessionEpistemicMetadataImpl(session, broadcastSession, options);
}

export async function runSessionFullNliAudit(
  session: CouncilSession,
  modelOverride?: string,
) {
  return runSessionFullNliAuditImpl(session, broadcastSession, modelOverride);
}

setTelemetryBroadcastCallback((session) => broadcastSession(session));
setBoardRuntimeCallbacks({
  broadcastSession,
  ensureMonitorTimer,
  stopMonitorTimer,
  scheduleMemberWake,
});
