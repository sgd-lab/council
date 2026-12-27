import { Type } from '../../genaiTypes';
import type {
  CouncilMember,
  EvidenceRecord,
  ResearchProviderId,
  ResearchTopicBranch,
} from '../../../src/council/types';
import {
  deriveCleanTopicTitle,
  isNarratorName,
  validateSafeSlug,
} from '../../../src/council/protocol';
import { retrieveVaultEvidenceForCouncil } from '../../ragVault';
import {
  isGeminiModelExhausted,
  type ParallelBatchTask,
} from '../../researchMesh';
import {
  allocateSubAgentModels,
  type SubAgentAllocationPlan,
} from '../../../src/council/subAgentAllocator';
import { stripModelDirectivesFromPrompt } from '../../../src/council/intentRouter';
import { calibrateThinkingForMode } from '../../../src/council/researchMode';
import { isAcademicProvider } from '../../../src/council/academicGraph';
import {
  getCachedModelCatalog,
  refreshLiveModelCatalog,
} from '../../modelCatalog';
import { buildSessionRoutingAllocationParams } from '../costQualityRouter';
import { BudgetExceededError } from '../../costLedger';
import {
  allocateSessionEvidenceId,
  hasCouncilSessionInDb,
  listPinnedMemory,
  peekNextEvidenceNum,
  upsertResearchLedgerEntry,
} from '../../chatsDb';
import {
  ALL_RESEARCH_PROVIDERS,
  formatCurrentUtcDate,
} from '../engineUtils';
import { parseAndEnsureResearchPlan } from '../researchPlan';
import {
  callGeminiWithThinkingFallback,
  type ModelGenerationResult,
} from '../modelGateway';
import { buildMultiPartResearchPlan } from '../multiPartPlanner';
import {
  buildSubAgentRoster,
  parseSubAgentDirective,
} from '../swarmAllocation';
import {
  appendConversation,
  postBoardInternal,
  recordLiveActivity,
  updateLiveActivity,
} from '../narratorAndActivity';
import {
  emitSubagentWorkSafe,
  registerPipelineSubagent,
  rootThreadIdForCouncil,
} from '../../orchestration/subagentBridge';
import type {
  PipelineContext,
  PlanningStageResult,
} from './types';

export async function runPlanningStage(
  ctx: PipelineContext,
): Promise<PlanningStageResult | null> {
  const {
    session,
    userPrompt,
    assistantMsg,
    model,
    thinkingLevel,
    researchMode,
    modeProfile,
    isFollowUp,
    signal,
    scopedDocIds,
    coordinator,
    monitor,
    activePool,
    academicEngines,
    deps,
    logMonitor,
    setStage,
    handleStopped,
  } = ctx;

  const cleanResearchPrompt = stripModelDirectivesFromPrompt(userPrompt) || userPrompt;
  const subAgentDirective = parseSubAgentDirective(userPrompt, {
    requestedCount: ctx.explicitSubAgentCount,
    pinnedModel: ctx.explicitPinnedModel,
  });

  const liveCatalog = await refreshLiveModelCatalog().catch(() => getCachedModelCatalog());
  const multiPartPlan = buildMultiPartResearchPlan({
    prompt: cleanResearchPrompt,
    availableModels: liveCatalog.models,
    explicitDirective: {
      requestedCount: ctx.explicitSubAgentCount,
      pinnedModel: ctx.explicitPinnedModel,
    },
    researchMode,
    targetedResearchMode: ctx.targetedResearchMode,
  });

  const effectiveMaxTracks = ctx.targetedResearchMode
    ? Math.max(1, Math.min(3, modeProfile.maxTracks))
    : researchMode === 'deep'
      ? isFollowUp
        ? Math.max(modeProfile.maxTracks, 5)
        : multiPartPlan.isMultiPart
          ? Math.max(6, Math.min(10, multiPartPlan.parts.length))
          : Math.max(6, Math.min(10, Math.max(modeProfile.maxTracks + 3, 8)))
      : multiPartPlan.isMultiPart
        ? Math.max(modeProfile.maxTracks, Math.min(12, multiPartPlan.parts.length))
        : modeProfile.maxTracks;

  const deepMinTracks = researchMode === 'deep' && !ctx.targetedResearchMode && !isFollowUp
    ? Math.min(6, effectiveMaxTracks)
    : Math.min(4, effectiveMaxTracks);

  if (coordinator) coordinator.state = 'working';
  const planThinking = calibrateThinkingForMode(researchMode, thinkingLevel, 'plan');
  const planAct = recordLiveActivity(session, {
    agentName: 'coordinator',
    role: 'coordinator',
    model,
    kind: 'thinking',
    status: 'running',
    title: `Structuring ${effectiveMaxTracks} research tracks & thesis`,
    detail: `Planning ${modeProfile.label} investigation (${multiPartPlan.parts.length} part${multiPartPlan.parts.length === 1 ? '' : 's'} · ${subAgentDirective.requestedCount} sub-agents) across web [${activePool.join(', ')}] + academic [${academicEngines.join(', ')}].`,
  });
  logMonitor(
    `Phase 1 (${modeProfile.label}): Coordinator planning ${effectiveMaxTracks} tracks × ${modeProfile.questionsPerTrack} questions (${multiPartPlan.parts.length} part(s), ${subAgentDirective.requestedCount} sub-agents) with ${model} (${planThinking}). Engines: web [${activePool.join(', ')}] + academic [${academicEngines.join(', ')}].`,
  );
  setStage(
    'planning',
    `${modeProfile.label} mode (${modeProfile.estimatedTurnaround}) · Council Chair decomposing brief into ${effectiveMaxTracks} sub-topics & ${effectiveMaxTracks * modeProfile.questionsPerTrack} research questions...`,
  );

  const existingReportContext =
    isFollowUp && session.report.markdown
      ? `\nExisting Report Context (preserve coherence with the core publication and expand/update as requested):\n${session.report.markdown.slice(0, 3400)}`
      : '';

  const trackCountInstruction =
    researchMode === 'fast'
      ? `Decompose the user request into exactly ${effectiveMaxTracks} crisp, disjoint high-signal sub-topic tracks. Each track MUST specify: (a) ${modeProfile.questionsPerTrack} concrete, falsifiable \`researchQuestions\` that scouts must answer, (b) ${modeProfile.queriesPerTrack} precision web \`searchQueries\`, and (c) ${modeProfile.academicQueriesPerTrack} concise scholarly keyword \`academicQueries\` for OpenAlex/arXiv/PubMed/Crossref.`
      : `Decompose the user request into ${deepMinTracks} to ${effectiveMaxTracks} sharply scoped, disjoint deep-research tracks suitable for a comprehensive 8,000–15,000+ word multi-chapter scientific/analytical monograph (each chapter targeting 1,200–2,000+ words). Each track MUST specify: (a) ${modeProfile.questionsPerTrack} concrete, falsifiable \`researchQuestions\` (covering quantitative benchmarks, theoretical/mathematical mechanics, empirical comparisons, methodological critiques, trade-off analyses, and failure modes/counter-evidence), (b) ${modeProfile.queriesPerTrack} distinct precision web \`searchQueries\`, and (c) ${modeProfile.academicQueriesPerTrack} clean scholarly \`academicQueries\` optimized for OpenAlex, arXiv, PubMed, and Crossref.`;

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
    `The "branches" array MUST contain ${researchMode === 'fast' ? effectiveMaxTracks : `between ${deepMinTracks} and ${effectiveMaxTracks}`} non-empty objects.`,
  ].join('\n');

  const pinnedGoalContext = hasCouncilSessionInDb(session.id)
    ? listPinnedMemory(session.id, { activeOnly: true })
        .filter((p) => p.kind === 'goal' || p.kind === 'constraint' || p.kind === 'research_ledger' || p.kind === 'decision')
        .slice(0, 8)
        .map((p) => `- [${p.kind}] ${p.title}: ${p.content.slice(0, 220)}`)
        .join('\n')
    : '';

  const [planRes, vaultEvidencePreload] = await Promise.all([
    callGeminiWithThinkingFallback({
      model,
      thinkingLevel: planThinking,
      timeoutMs: 60_000,
      signal,
      agentName: 'coordinator',
      stage: 'planning',
      systemInstruction: `You are the Council Chair (King) of an elite scientific & institutional deep-research laboratory running in ${modeProfile.label.toUpperCase()} mode (${modeProfile.scoutRounds}-round iterative scout architecture). ${trackCountInstruction} CRITICAL TITLE RULE: \`reportTitle\` MUST be a concise, clean, publication-grade 3–8 word editorial title naming the core subject (e.g. "Solid-State EV Battery Manufacturing Readiness (2026)"). NEVER echo conversational filler, commands, model instructions, or the raw prompt. Anchor every track to ONE \`mainThesis\`. Today is ${formatCurrentUtcDate()}.`,
      contents: `User Request: ${cleanResearchPrompt}${pinnedGoalContext ? `\n\nPinned Memory Subset:\n${pinnedGoalContext}` : ''}${existingReportContext}\n\n${planJsonTemplate}`,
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
    }).catch((err): ModelGenerationResult => {
      if (err instanceof BudgetExceededError || signal.aborted) throw err;
      const errMsg = err instanceof Error ? err.message : String(err);
      console.warn(`[planning] Planner LLM call failed for ${model}: ${errMsg}`);
      logMonitor(`Planner warning (${model}): ${errMsg}. Falling back to deterministic multi-topic decomposition.`);
      return {
        text: '',
        usedModel: model,
        durationMs: 0,
        truncated: false,
        fallbackNote: `Used deterministic multi-topic decomposition after planner error: ${errMsg}`,
      };
    }),
    retrieveVaultEvidenceForCouncil(
      session.id,
      [userPrompt],
      peekNextEvidenceNum(session),
      12,
      scopedDocIds && scopedDocIds.length > 0 ? scopedDocIds : deps.getScopedDocIds(session.id),
    ).catch((err) => {
      const errMsg = err instanceof Error ? err.message : String(err);
      logMonitor(`Vault retrieval warning during planning: ${errMsg}. Continuing with web/academic discovery.`);
      return [] as EvidenceRecord[];
    }),
  ]);

  if (signal.aborted || !ctx.isRunOwner()) {
    handleStopped();
    return null;
  }

  let vaultInjectedCount = 0;
  const existingVaultChunkIds = new Set(
    session.evidence.map((e) => e.vaultChunkId).filter((id): id is string => Boolean(id)),
  );
  const inDb = hasCouncilSessionInDb(session.id);
  for (const vRec of vaultEvidencePreload) {
    if (vRec.vaultChunkId && existingVaultChunkIds.has(vRec.vaultChunkId)) continue;
    if (vRec.vaultChunkId) existingVaultChunkIds.add(vRec.vaultChunkId);
    const assignedId = allocateSessionEvidenceId(session);
    const storedEv = { ...vRec, id: assignedId };
    session.evidence.push(storedEv);
    if (inDb) {
      try {
        upsertResearchLedgerEntry(session.id, storedEv);
      } catch {}
    }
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
    effectiveMaxTracks,
    modeProfile.questionsPerTrack,
  );

  const validBranches = plan.branches.slice(0, effectiveMaxTracks);
  const polishedTitle =
    plan.reportTitle?.trim() && plan.reportTitle.trim().length >= 4
      ? plan.reportTitle.trim().replace(/^["']|["']$/g, '').slice(0, 100)
      : deriveCleanTopicTitle(userPrompt);

  if (!isFollowUp && !ctx.targetedResearchMode) {
    session.title = polishedTitle;
    session.report.title = polishedTitle;
  }

  const runSuffix = `${Date.now().toString(36).slice(-3)}${Math.floor(Math.random() * 36).toString(36)}`;
  const usedScoutSlugs = new Set<string>();
  const topicBranches: ResearchTopicBranch[] = validBranches.map((b, i) => {
    const safeSlug = validateSafeSlug(b.slug)?.slice(0, 14) ?? `track-${i + 1}`;
    let scoutSlug = `scout-${safeSlug}-${runSuffix}`;
    if (usedScoutSlugs.has(scoutSlug)) {
      scoutSlug = `scout-${safeSlug.slice(0, 11)}-${i + 1}-${runSuffix}`;
    }
    usedScoutSlugs.add(scoutSlug);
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

  const exhaustedIds = liveCatalog.models
    .filter((m) => isGeminiModelExhausted(m.id))
    .map((m) => m.id);

  const plannedRoster = buildSubAgentRoster({
    directive: subAgentDirective,
    availableModels: liveCatalog.models.filter((m) => !exhaustedIds.includes(m.id)),
    topics: validBranches.map((b) => b.topic),
  });

  const existingAuthor = session.members.find((m) => m.role === 'author' && m.state !== 'killed');
  const existingAuditor = session.members.find((m) => m.role === 'auditor' && m.state !== 'killed');
  const plannedAuthorName = existingAuthor?.name ?? 'author-chief';
  const plannedAuditorName = existingAuditor?.name ?? 'auditor-chief';

  const useChapterAuthors =
    modeProfile.useParallelChapterAuthors &&
    !isFollowUp &&
    !ctx.targetedResearchMode &&
    validBranches.length >= 2;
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
    ...buildSessionRoutingAllocationParams(liveCatalog, session),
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
  const researcherRoster = plannedRoster.filter((r) => r.role === 'researcher');
  if (subAgentDirective.modelPolicy === 'pinned_single' && subAgentDirective.pinnedModel) {
    for (const [agentName, entry] of assignmentByAgent.entries()) {
      assignmentByAgent.set(agentName, {
        ...entry,
        model: subAgentDirective.pinnedModel,
        rationale: `Pinned single-model directive (${subAgentDirective.pinnedModel})`,
      });
    }
  } else if (researcherRoster.length > 0) {
    topicBranches.forEach((tb, idx) => {
      const planned = researcherRoster[idx % researcherRoster.length];
      const existing = assignmentByAgent.get(tb.assignedScout);
      if (existing && planned?.model) {
        assignmentByAgent.set(tb.assignedScout, {
          ...existing,
          model: planned.model,
          rationale: planned.cycled
            ? `Round-robin scarcity cycling (${planned.model})`
            : existing.rationale,
        });
      }
    });
  }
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
      modelAssignments: Array.from(assignmentByAgent.values()).map((a) => ({
        agentName: a.agentName,
        role: a.role,
        model: a.model,
        shortLabel: modelNameById.get(a.model) ?? a.shortLabel,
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
  const scoutThreadIds = new Map<string, string>();
  const scoutRegPromises: Promise<void>[] = [];
  const branchCollectedIds = new Map<string, string[]>();
  const referencedWorkIdsByEvId = new Map<string, string[]>();
  const round1Tasks: ParallelBatchTask[] = [];
  const allowedProviders = new Set<ResearchProviderId>(ALL_RESEARCH_PROVIDERS);
  const rootThreadId = rootThreadIdForCouncil(session.id);
  const subagentSource = researchMode === 'deep' ? 'deep_research' : 'fast_research';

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

    const created = deps.addPieceToCouncil(session, {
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

    const delegationPrompt = `Investigate "${branch.topic}" across ${modeProfile.scoutRounds} iterative rounds.\nResearch Questions:\n${(tb.researchQuestions ?? []).map((q, qi) => `Q${qi + 1}: ${q}`).join('\n')}\nPlanned Web Queries: ${webQueries.join('; ')}\nPlanned Academic Queries (${academicEngines.join(', ')}): ${academicQueries.join('; ')}`;
    scoutRegPromises.push(
      registerPipelineSubagent({
        councilId: session.id,
        parentThreadId: rootThreadId,
        parentTitle: polishedTitle || session.title,
        agentKey: scoutMember.name,
        title: `${branch.topic.slice(0, 48)} Scout`,
        role: 'scout',
        wavePhase: 'Scout',
        source: subagentSource,
        model: scoutModel,
        modelLabel: modelNameById.get(scoutModel) || scoutModel,
        prompt: delegationPrompt,
        objective: `Answer ${tb.researchQuestions?.length ?? branch.subtopics.length} research questions for "${branch.topic}" anchored to thesis: "${plan.mainThesis}".`,
        attachedContext: [
          {
            label: `Track: ${branch.topic}`,
            kind: 'branch',
            snippet: (branch.subtopics ?? []).join(' · '),
            refId: tb.id,
          },
          ...(vaultInjectedCount > 0
            ? [{ label: `Knowledge Vault (${vaultInjectedCount} passages)`, kind: 'document' as const }]
            : []),
        ],
        interactive: true,
        budgetCapUsd: session.budgetCapUsd ?? null,
        status: 'running',
      }).then((tid) => {
        if (tid) {
          scoutThreadIds.set(tb.id, tid);
          emitSubagentWorkSafe(tid, {
            type: 'reasoning',
            title: `Round 1/${modeProfile.scoutRounds} · Planning retrieval`,
            text: `Web queries: ${webQueries.join('; ')}\nAcademic queries: ${academicQueries.join('; ')}`,
            streaming: false,
            status: 'completed',
          });
        }
      }),
    );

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

  if (scoutRegPromises.length > 0) {
    await Promise.all(scoutRegPromises);
  }

  return {
    plan,
    planRes,
    validBranches,
    polishedTitle,
    topicBranches,
    allocationPlan,
    assignmentByAgent,
    modelNameById,
    plannedAuthorName,
    plannedAuditorName,
    useChapterAuthors,
    chapterAuthorSpecList,
    vaultInjectedCount,
    scoutByBranchId,
    scoutThreadIds,
    branchCollectedIds,
    referencedWorkIdsByEvId,
    round1Tasks,
    multiPartPlan,
    subAgentDirective,
    plannedRoster,
  };
}
