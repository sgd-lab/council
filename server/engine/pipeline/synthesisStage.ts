import type { EvidenceRecord } from '../../../src/council/types';
import {
  countMarkdownWords,
  extractMarkdownHeadings,
  validateSafeSlug,
} from '../../../src/council/protocol';
import { saveCouncilSession } from '../../workspaceStore';
import {
  calibrateThinkingForMode,
  type ResearchMode,
  type ResearchModeProfile,
} from '../../../src/council/researchMode';
import {
  formatVisualBlueprintsForPrompt,
  recommendVisualBlueprints,
  sanitizeVisualBlocksInMarkdown,
} from '../../../src/council/visualIntelligence';
import { sanitizeReportMarkdown } from '../../../src/council/outputSanitizer';
import { buildVisualPlannerPrompt } from '../../../src/features/visuals/plannerPrompt';
import {
  assembleMonographMarkdown,
  isAcademicProvider,
  type DraftedChapterInput,
} from '../../../src/council/academicGraph';
import { formatStormCritiqueForSynthesis } from '../../../src/council/stormRoundtable';
import {
  classifyCitationStanceAcrossCorpus,
  filterEvidenceByEpistemicPolicy,
} from '../../epistemicEngine';
import { saveReportRevisionSnapshot } from '../../revisionsDb';
import { BudgetExceededError } from '../../costLedger';
import { getCachedModelCatalog } from '../../modelCatalog';
import { resolveTaskModel } from '../costQualityRouter';
import { nowIso } from '../engineUtils';
import { loadReviewerFeedbackPromptBlock } from '../claimProvenance';
import { callWithBoundedContinuation } from '../modelGateway';
import {
  applyCitedOnlyReferenceLedger,
  extractCitedEvidenceIds,
  polishAndVerifyReportMarkdown,
  splitMarkdownIntoSections,
} from '../auditAndPolish';
import { draftSpecialistChapter } from '../scoutExecution';
import { executeBoundedWaves } from '../waveExecutor';
import { offloadLargeOutputToArtifact } from '../contextAssembler';
import { mergeTargetedResearchIntoManuscript } from '../multiPartPlanner';
import {
  appendConversation,
  postBoardInternal,
  recordLiveActivity,
  updateLiveActivity,
} from '../narratorAndActivity';
import {
  buildUnifiedDiff,
  completeSubagentSafe,
  createLinkedAbortController,
  emitSubagentWorkSafe,
  registerPipelineSubagent,
  rootThreadIdForCouncil,
} from '../../orchestration/subagentBridge';
import type {
  PipelineContext,
  PlanningStageResult,
  ScoutStageResult,
  SerializedChapterOutcome,
  SynthesisStageResult,
} from './types';

const MAX_SYNTHESIS_EVIDENCE_CHARS = 38_000;
const MAX_SCOUT_BRIEFS_CHARS = 16_000;
const MAX_CHAPTER_SUMMARIES_CHARS = 14_000;

export interface EffectiveSynthesisDepth {
  chapterTargetWordsMin: number;
  chapterTargetWordsMax: number;
  targetWordsMin: number;
  targetWordsMax: number;
  synthesisMaxOutputTokens: number;
  maxContinuations: number;
  chapterWaveTimeoutMs: number;
}

export function resolveEffectiveSynthesisDepth(
  researchMode: ResearchMode,
  modeProfile: ResearchModeProfile,
  branchCount: number,
): EffectiveSynthesisDepth {
  const safeBranches = Math.max(1, branchCount);
  if (researchMode === 'deep') {
    const chapterTargetWordsMin = Math.max(modeProfile.chapterTargetWordsMin, 1200);
    const chapterTargetWordsMax = Math.max(modeProfile.chapterTargetWordsMax, 2000);
    const targetWordsMin = Math.max(
      modeProfile.targetWordsMin,
      8000,
      safeBranches * chapterTargetWordsMin,
    );
    const targetWordsMax = Math.max(
      modeProfile.targetWordsMax,
      15000,
      safeBranches * chapterTargetWordsMax + 2400,
    );
    return {
      chapterTargetWordsMin,
      chapterTargetWordsMax,
      targetWordsMin,
      targetWordsMax,
      synthesisMaxOutputTokens: Math.max(modeProfile.maxOutputTokens, 12288),
      maxContinuations: 5,
      chapterWaveTimeoutMs: 140_000,
    };
  }

  return {
    chapterTargetWordsMin: modeProfile.chapterTargetWordsMin,
    chapterTargetWordsMax: modeProfile.chapterTargetWordsMax,
    targetWordsMin: modeProfile.targetWordsMin,
    targetWordsMax: modeProfile.targetWordsMax,
    synthesisMaxOutputTokens: modeProfile.maxOutputTokens,
    maxContinuations: 3,
    chapterWaveTimeoutMs: 110_000,
  };
}

export function finalizeStitchedManuscript(params: {
  rawReport: string;
  evidence: EvidenceRecord[];
}): {
  cleanedReport: string;
  sanitized: ReturnType<typeof sanitizeVisualBlocksInMarkdown>;
  validEvidenceIds: Set<string>;
  allowedImageUrls: Set<string>;
} {
  const validEvidenceIds = new Set(params.evidence.map((e) => e.id));
  const allowedImageUrls = new Set(
    params.evidence.map((e) => e.imageUrl).filter((u): u is string => Boolean(u)),
  );
  const preSanitized = sanitizeReportMarkdown(params.rawReport);
  const sanitized = sanitizeVisualBlocksInMarkdown(
    preSanitized,
    validEvidenceIds,
    allowedImageUrls,
  );
  const polished = polishAndVerifyReportMarkdown(sanitized.markdown, params.evidence.length, validEvidenceIds);
  const cleanedReport = sanitizeReportMarkdown(
    applyCitedOnlyReferenceLedger(polished, params.evidence),
  );
  return {
    cleanedReport,
    sanitized,
    validEvidenceIds,
    allowedImageUrls,
  };
}

export async function runSynthesisStage(
  ctx: PipelineContext,
  planned: PlanningStageResult,
  scouted: ScoutStageResult,
): Promise<SynthesisStageResult | null> {
  const {
    session,
    userPrompt,
    thinkingLevel,
    researchMode,
    modeProfile,
    isFollowUp,
    signal,
    coordinator,
    fastHelperModel,
    metrics,
    deps,
    setStage,
    handleStopped,
  } = ctx;

  const {
    plan,
    planRes,
    validBranches,
    polishedTitle,
    topicBranches,
    assignmentByAgent,
    modelNameById,
    plannedAuthorName,
    plannedAuditorName,
    useChapterAuthors,
    chapterAuthorSpecList,
    branchCollectedIds,
  } = planned;

  const { scoutBriefSections, scoutBriefByBranchId } = scouted;

  const authorAlloc = assignmentByAgent.get(plannedAuthorName);
  const auditorAlloc = assignmentByAgent.get(plannedAuditorName);
  const liveCatForSynth = getCachedModelCatalog();
  const liveAuthorRoute = resolveTaskModel({
    task: 'synthesis',
    requestedModel: authorAlloc?.model || planRes.usedModel,
    session,
    catalog: liveCatForSynth.models,
    isExplicitOverride: Boolean(ctx.explicitPinnedModel),
  });
  const liveAuditorRoute = resolveTaskModel({
    task: 'audit',
    requestedModel: auditorAlloc?.model || fastHelperModel,
    session,
    catalog: liveCatForSynth.models,
    isExplicitOverride: Boolean(ctx.explicitPinnedModel),
    preferDistinctFromModel: liveAuthorRoute.model,
  });
  const effectiveAuthorModel =
    liveAuthorRoute.source === 'override' ||
    (liveAuthorRoute.source === 'preset' && Boolean(session.routingPreset))
      ? liveAuthorRoute.model
      : authorAlloc?.model || liveAuthorRoute.model || planRes.usedModel;
  const effectiveAuditorModel =
    liveAuditorRoute.source === 'override' ||
    (liveAuditorRoute.source === 'preset' && Boolean(session.routingPreset))
      ? liveAuditorRoute.model
      : auditorAlloc?.model || liveAuditorRoute.model || fastHelperModel;

  let leadAuthor = session.members.find((m) => m.role === 'author' && m.state !== 'killed');
  if (!leadAuthor) {
    leadAuthor = deps.addPieceToCouncil(session, {
      name: plannedAuthorName,
      role: 'author',
      title: 'Chief Synthesis Author',
      brief: `Compile all council evidence into the publication-grade Markdown report with source-grounded interactive charts and diagrams for "${session.title}".`,
      model: effectiveAuthorModel,
      modelRationale:
        session.routingPreset === 'fast' ? liveAuthorRoute.reason : authorAlloc?.rationale,
      parentAgent: 'coordinator',
      channels: ['drafting'],
      addedBy: 'coordinator',
      skipWake: true,
    })[0];
  } else if (authorAlloc || session.routingPreset === 'fast') {
    leadAuthor.model = effectiveAuthorModel;
    leadAuthor.modelRationale =
      session.routingPreset === 'fast' ? liveAuthorRoute.reason : authorAlloc?.rationale;
    leadAuthor.parentAgent = leadAuthor.parentAgent || 'coordinator';
  }

  let auditorPiece = session.members.find((m) => m.role === 'auditor' && m.state !== 'killed');
  if (!auditorPiece) {
    auditorPiece = deps.addPieceToCouncil(session, {
      name: plannedAuditorName,
      role: 'auditor',
      title: 'Citation Auditor',
      brief: 'Adversarially verify inline [ev-*] citations against raw retrieved evidence snippets and full-page excerpts.',
      model: effectiveAuditorModel,
      modelRationale:
        session.routingPreset === 'fast' ? liveAuditorRoute.reason : auditorAlloc?.rationale,
      parentAgent: 'coordinator',
      channels: ['verification', 'drafting'],
      addedBy: 'coordinator',
      skipWake: true,
    })[0];
  } else if (auditorAlloc || session.routingPreset === 'fast') {
    auditorPiece.model = effectiveAuditorModel;
    auditorPiece.modelRationale =
      session.routingPreset === 'fast' ? liveAuditorRoute.reason : auditorAlloc?.rationale;
    auditorPiece.parentAgent = auditorPiece.parentAgent || 'coordinator';
  }

  const maxSynthesisSources = researchMode === 'deep' ? 40 : 28;
  if (session.blockTier4Sources) {
    try {
      const preFiltered = filterEvidenceByEpistemicPolicy(session.evidence, true);
      session.evidence = preFiltered.all;
    } catch {}
  }
  const activeEvidence = session.evidence.filter((e) => !e.isRetracted && !e.tierBlocked);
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

  const boundedEvidenceEntries: string[] = [];
  let evidenceCharCount = 0;
  for (const ev of synthesisEvidence) {
    const entry = formatEvidenceLedgerEntry(ev);
    if (evidenceCharCount + entry.length > MAX_SYNTHESIS_EVIDENCE_CHARS && boundedEvidenceEntries.length >= 6) {
      break;
    }
    boundedEvidenceEntries.push(entry);
    evidenceCharCount += entry.length;
  }
  const evidenceBlock = boundedEvidenceEntries.join('\n\n');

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
  const reviewerFeedbackBlock = loadReviewerFeedbackPromptBlock(session.id);
  const reviewerFeedbackSection = reviewerFeedbackBlock
    ? `\n\n${reviewerFeedbackBlock}`
    : '';
  const rawScoutBriefsCombined = [...scoutBriefSections, stormCritiqueBrief]
    .filter(Boolean)
    .join('\n\n');
  const scoutBriefsBlock = rawScoutBriefsCombined
    ? `\n\nSpecialist Scout Analytical Briefs (synthesize and reconcile these track memos):\n${rawScoutBriefsCombined.slice(0, MAX_SCOUT_BRIEFS_CHARS)}`
    : '';

  const depthProfile = resolveEffectiveSynthesisDepth(
    researchMode,
    modeProfile,
    validBranches.length,
  );
  const targetRangeLabel = `${depthProfile.targetWordsMin.toLocaleString()}–${depthProfile.targetWordsMax.toLocaleString()} words`;
  const chapterTargetLabel = `${depthProfile.chapterTargetWordsMin.toLocaleString()}–${depthProfile.chapterTargetWordsMax.toLocaleString()} words each`;
  const synthThinking = calibrateThinkingForMode(researchMode, thinkingLevel, 'synthesize');
  const chapterThinking = calibrateThinkingForMode(researchMode, thinkingLevel, 'chapter');

  const draftedChapters: DraftedChapterInput[] = [];
  const chapterSummariesForEditor: string[] = [];
  let anyChapterTruncated = false;

  if (useChapterAuthors && chapterAuthorSpecList.length >= 2) {
    setStage(
      'synthesizing',
      `Verified ${session.evidence.length} sources (${metrics.academicPapersIndexed} academic papers · ${metrics.totalDeepPagesRead} pages read). Spawning ${chapterAuthorSpecList.length} specialist chapter authors in bounded waves...`,
    );

    if (coordinator) {
      appendConversation(coordinator, {
        role: 'assistant',
        kind: 'dispatch',
        title: `Dispatched ${chapterAuthorSpecList.length} parallel specialist chapter authors`,
        model: coordinator.model,
        text: `Assigned dedicated chapter authors (${chapterAuthorSpecList.map((c) => c.name).join(', ')}) to draft ${chapterTargetLabel} chapters in bounded waves before ${leadAuthor.name} assembles the final monograph.`,
      });
    }

    const chapterEvidenceById = new Map(session.evidence.map((e) => [e.id, e]));
    let chapterBudgetErr: BudgetExceededError | null = null;
    const chapterWaveController = new AbortController();
    const onChapterOuterAbort = () => chapterWaveController.abort(signal.reason);
    if (signal.aborted || !ctx.isRunOwner()) {
      chapterWaveController.abort(signal.reason);
    } else {
      signal.addEventListener('abort', onChapterOuterAbort, { once: true });
    }

    // Reuse waveExecutor completedIds/previousResults for crash-resumable chapter waves (C-07, C-08).
    const savedChapterEntries = Array.isArray(ctx.checkpointData.completedChapters)
      ? (ctx.checkpointData.completedChapters as Array<[string, SerializedChapterOutcome]>)
      : [];
    const previousChapterResults = new Map<string, SerializedChapterOutcome | null>(savedChapterEntries);
    const completedChapterIds = new Set<string>(
      savedChapterEntries
        .filter(([, value]) => Boolean(value && value.markdown))
        .map(([id]) => id),
    );
    const persistedChapterMap = new Map<string, SerializedChapterOutcome>(
      savedChapterEntries.filter(([, value]) => Boolean(value && value.markdown)),
    );

    let chapterWaveSummary: Awaited<ReturnType<typeof executeBoundedWaves<
      { branch: PlanningStageResult['validBranches'][number]; idx: number },
      SerializedChapterOutcome | null
    >>>;
    try {
    chapterWaveSummary = await executeBoundedWaves<
      { branch: PlanningStageResult['validBranches'][number]; idx: number },
      SerializedChapterOutcome | null
    >({
      items: validBranches.map((branch, idx) => ({ branch, idx })),
      getItemId: ({ idx }) => chapterAuthorSpecList[idx]?.name ?? `chapter-${idx + 1}`,
      getInitialModel: ({ idx }) => {
        const spec = chapterAuthorSpecList[idx];
        return (spec ? assignmentByAgent.get(spec.name)?.model : undefined) || leadAuthor.model || planRes.usedModel;
      },
      concurrency: 4,
      timeoutMs: depthProfile.chapterWaveTimeoutMs,
      maxRetries: 1,
      signal: chapterWaveController.signal,
      completedIds: completedChapterIds,
      previousResults: previousChapterResults,
      onWaveComplete: (waveCp) => {
        if (signal.aborted || !ctx.isRunOwner()) return;
        for (const outcome of waveCp.waveOutcomes) {
          if (outcome.status === 'completed' && outcome.value) {
            persistedChapterMap.set(outcome.id, outcome.value);
          }
        }
        ctx.saveCheckpoint(`chapter_wave_${waveCp.waveIndex}`, {
          markCompletedStage: `chapter_wave_${waveCp.waveIndex}`,
          data: {
            completedChapters: Array.from(persistedChapterMap.entries()),
            chaptersDrafted: persistedChapterMap.size,
          },
        });
        saveCouncilSession(session);
      },
      execute: async ({ item: { branch, idx }, signal: waveSignal }) => {
        const tb = topicBranches[idx];
        const spec = chapterAuthorSpecList[idx];
        if (!spec || signal.aborted || waveSignal.aborted || !ctx.isRunOwner()) return null;

        const chAlloc = assignmentByAgent.get(spec.name);
        const chapterPiece = deps.addPieceToCouncil(session, {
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
          if (rec && !rec.isRetracted && !rec.tierBlocked) branchEvMap.set(rec.id, rec);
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
          text: `Draft ${depthProfile.chapterTargetWordsMin}–${depthProfile.chapterTargetWordsMax} words covering ${tb.researchQuestions?.length ?? branch.subtopics.length} research questions using ${chapterEvidence.length} curated sources${assignedBlueprint ? ` + 1 ${assignedBlueprint.engine} visual` : ''}.`,
        });

        let chapterDraft: Awaited<ReturnType<typeof draftSpecialistChapter>> = null;
        const linkedChapter = createLinkedAbortController(waveSignal);
        const chapterTid = await registerPipelineSubagent({
          councilId: session.id,
          parentThreadId: rootThreadIdForCouncil(session.id),
          parentTitle: polishedTitle || session.title,
          agentKey: chapterPiece.name,
          title: `Ch.${String(idx + 2).padStart(2, '0')} · ${branch.topic.slice(0, 36)}`,
          role: 'author',
          wavePhase: 'Synthesis',
          source: researchMode === 'deep' ? 'deep_research' : 'fast_research',
          model: chapterPiece.model,
          prompt: `Draft Chapter ${String(idx + 2).padStart(2, '0')} ("${branch.topic}", ${depthProfile.chapterTargetWordsMin}–${depthProfile.chapterTargetWordsMax} words) from ${chapterEvidence.length} sources.`,
          objective: `Author quantitative chapter covering ${tb.researchQuestions?.length ?? branch.subtopics.length} research questions.`,
          attachedContext: [
            { label: `Track: ${branch.topic}`, kind: 'branch', refId: tb.id },
          ],
          interactive: true,
          budgetCapUsd: session.budgetCapUsd ?? null,
          abortController: linkedChapter.controller,
          status: 'running',
        });
        try {
          chapterDraft = await draftSpecialistChapter({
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
            targetWordsMin: depthProfile.chapterTargetWordsMin,
            targetWordsMax: depthProfile.chapterTargetWordsMax,
            thinkingLevel: chapterThinking,
            signal: linkedChapter.controller.signal,
          });
        } catch (err) {
          chapterPiece.state = 'waiting';
          completeSubagentSafe(chapterTid, {
            status: linkedChapter.controller.signal.aborted ? 'cancelled' : 'failed',
            result: err instanceof Error ? err.message : String(err),
          });
          linkedChapter.dispose();
          if (err instanceof BudgetExceededError) {
            chapterBudgetErr = err;
            chapterWaveController.abort(err);
            return null;
          }
          return null;
        }
        linkedChapter.dispose();

        chapterPiece.state = 'waiting';
        if (!chapterDraft || !chapterDraft.markdown || chapterDraft.markdown.length < 180) {
          completeSubagentSafe(chapterTid, {
            status: linkedChapter.controller.signal.aborted ? 'cancelled' : 'failed',
            result: 'Deferred to Chief Editor',
          });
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
        if (chapterTid) {
          if (chapterDraft.thinkingText) {
            emitSubagentWorkSafe(chapterTid, {
              type: 'reasoning',
              title: `Chapter ${String(idx + 2).padStart(2, '0')} planning`,
              text: chapterDraft.thinkingText,
              streaming: false,
            });
          }
          const chDiff = buildUnifiedDiff(
            '',
            chapterDraft.markdown,
            `chapters/ch-${String(idx + 2).padStart(2, '0')}.md`,
          );
          emitSubagentWorkSafe(chapterTid, {
            type: 'draft_write',
            title: `Chapter ${String(idx + 2).padStart(2, '0')}: ${branch.topic}`,
            targetPath: `chapters/ch-${String(idx + 2).padStart(2, '0')}.md`,
            sectionTitle: branch.topic,
            diff: chDiff.diff,
            additions: chDiff.additions,
            deletions: chDiff.deletions,
            wordCount: chapterWords,
            changeKind: 'create',
          });
          completeSubagentSafe(chapterTid, {
            status: 'completed',
            result: `Drafted ${chapterWords.toLocaleString()} words.`,
            currentActionPreview: `Completed · ${chapterWords.toLocaleString()} words`,
          });
        }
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
        const offloadedChapter = offloadLargeOutputToArtifact({
          councilId: session.id,
          kind: 'subagent_report',
          title: `Ch.${String(idx + 2).padStart(2, '0')}: ${branch.topic}`,
          content: chapterDraft.markdown,
          createdBy: chapterPiece.name,
        });
        appendConversation(chapterPiece, {
          role: 'assistant',
          kind: 'handoff',
          title: `Submitted Chapter ${String(idx + 2).padStart(2, '0')} to ${leadAuthor.name}`,
          model: chapterDraft.usedModel,
          durationMs: chapterDraft.durationMs,
          handoffTarget: leadAuthor.name,
          handoffArtifactTitle: `Ch.${String(idx + 2).padStart(2, '0')}: ${branch.topic} (${chapterWords.toLocaleString()} words)`,
          handoffReportMarkdown: offloadedChapter.offloaded
            ? offloadedChapter.inlineText
            : chapterDraft.markdown.slice(0, 1400),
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
      },
    });
    } finally {
      signal.removeEventListener('abort', onChapterOuterAbort);
    }

    if (chapterBudgetErr) throw chapterBudgetErr;

    const chapterResults = chapterWaveSummary.outcomes
      .sort((a, b) => a.index - b.index)
      .map((o) => o.value ?? null);

    for (const ch of chapterResults) {
      if (!ch) continue;
      if (ch.truncated) anyChapterTruncated = true;
      metrics.chaptersDrafted += 1;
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
      const citedInCh = extractCitedEvidenceIds(ch.markdown);
      chapterSummariesForEditor.push(
        `Chapter ${String(ch.chapterNumber + 1).padStart(2, '0')} — ${ch.topic} (${ch.wordCount.toLocaleString()} words | Subsections: ${headingsInCh || 'Deep analysis'} | Cited: ${citedInCh.slice(0, 14).map((id) => `[${id}]`).join(', ')})\nExcerpt: ${ch.markdown.slice(0, 520).replace(/\n+/g, ' ')}`,
      );
    }
    if (!signal.aborted && ctx.isRunOwner()) {
      saveCouncilSession(session);
    }
  }

  if (signal.aborted || !ctx.isRunOwner()) {
    handleStopped();
    return null;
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
      ? `Write Executive Summary & Synthesis Matrix, Counter-Evidence & Risks, Strategic Recommendations, and Grounded Reference Ledger to assemble "${polishedTitle}" around ${draftedChapters.length} completed chapters (${session.evidence.length} sources · ${metrics.academicPapersIndexed} papers).`
      : `Synthesize ${session.evidence.length} verified sources (${metrics.academicPapersIndexed} academic papers · ${metrics.totalDeepPagesRead} full pages read) across ${topicBranches.length} tracks into "${polishedTitle}" with grounded visuals and inline [ev-*] citations.`,
  });
  setStage(
    'synthesizing',
    assembleFromChapters
      ? `Drafted ${draftedChapters.length} specialist chapters (${totalDraftedChapterWords.toLocaleString()} words). ${leadAuthor.name} (${modelNameById.get(leadAuthor.model) || leadAuthor.model}) assembling executive synthesis & reference ledger...`
      : `Verified ${session.evidence.length} sources (${metrics.academicPapersIndexed} papers · ${metrics.totalDeepPagesRead} pages read). ${leadAuthor.name} (${modelNameById.get(leadAuthor.model) || leadAuthor.model}) synthesizing report...`,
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
    const execTargetWords = researchMode === 'deep' ? '900–1,400 words' : '650–950 words';
    const closingTargetWords = researchMode === 'deep' ? '900–1,400 words' : '700–1,000 words';

    reportRes = await callWithBoundedContinuation(
      {
        model: leadAuthor.model || planRes.usedModel,
        thinkingLevel: synthThinking,
        maxOutputTokens: depthProfile.synthesisMaxOutputTokens,
        timeoutMs: 120_000,
        signal,
        isSubAgent: true,
        agentName: leadAuthor.name,
        stage: 'monograph_framing',
        systemInstruction: `You are the Chief Editor of an institutional scientific research monograph ("${polishedTitle}").
Your ${draftedChapters.length} specialist chapter authors have ALREADY drafted Chapters 02–${String(draftedChapters.length + 1).padStart(2, '0')} (${totalDraftedChapterWords.toLocaleString()} words). Their full chapters will be stitched verbatim between your opening and closing sections. DO NOT rewrite or compress those chapters.
Your job is to output TWO substantive editorial framing sections separated by the exact line \`===CLOSING_SECTIONS===\`:

PART 1 (BEFORE \`===CLOSING_SECTIONS===\`) — Executive Opening (target ${execTargetWords}, Nature / Brookings / McKinsey / IEEE editorial standard):
1. Start with \`# ${polishedTitle}\` followed immediately by a crisp \`> [!IMPORTANT]\` Key Quantitative Takeaways callout box summarizing the central thesis and top 3–4 retrieved figures with \`[ev-N]\` citations.
2. Write \`## 01. Executive Summary & Synthesis Matrix\`:
   - Synthesize decisive cross-chapter empirical findings, explicit **Evidence Reconciliation** where studies diverge (never smooth over contradictions), clean KaTeX equations (block \`$$...$$\` on own lines using standard \`\\mathrm{...}\`, inline \`$...$\`), and clear analytical transitions previewing Chapters 02–${String(draftedChapters.length + 1).padStart(2, '0')} with \`[ev-N]\` citations.
   - BANNED: "In conclusion", "delve into", "it is worth noting", "tapestry", "landscape", duplicate headings, or leaked agent chatter / tool calls.
   - Include a rich **Executive Cross-Track Comparison Table** (GitHub-Flavored Markdown) comparing every track/region/method side by side with concrete numbers and citations.
   - ${execVisualBlueprint ? 'Include **1 executive-level fenced ` ```council-visual ` JSON block** (strictly fenced with ```council-visual and closing ```, NEVER bare JSON) following the Executive Visual Blueprint below (NEVER emit `mermaid`).' : 'Keep prose crisp and quantitative.'}

Then output a single line containing ONLY:
===CLOSING_SECTIONS===

PART 2 (AFTER \`===CLOSING_SECTIONS===\`) — Closing Synthesis (target ${closingTargetWords}):
1. \`## Counter-Evidence, Methodological Limits & Structural Risks\`: Explicitly reconcile conflicting peer-reviewed studies, statistical/physical failure modes, citation-graph caveats, and what assumptions break first (cite \`[ev-N]\`).
2. \`## Decision-Ready Strategic Recommendations\`: Concrete horizon-segmented recommendations (Near-term, Medium-term, Long-term) with measurable quantitative triggers and citations.
CRITICAL: DO NOT output a \`## References\` or \`## Grounded Reference Ledger\` section — the cited-only reference ledger is compiled deterministically from inline \`[ev-N]\` citations after stitching.
Output ONLY clean Markdown (never wrap your entire response in a \`\`\`markdown fence).
${execVisualBlueprint ? visualSchemaGuide : ''}`,
        contents: `Report Title: ${polishedTitle}
User Request: ${userPrompt}
Main Thesis Anchor: ${plan.mainThesis}

Completed Specialist Chapters Preserved Verbatim (${draftedChapters.length} chapters · ${totalDraftedChapterWords.toLocaleString()} words):
${chapterSummariesForEditor.join('\n\n').slice(0, MAX_CHAPTER_SUMMARIES_CHARS)}

Scout Track Briefs:
${scoutBriefsBlock || '(Included in chapters above)'}
${execVisualBlueprint ? `\nExecutive Visual Blueprint:\n${execVisualBlueprint}` : ''}

Top Evidence Ledger for Executive Synthesis (cite inline as [ev-N]):
${evidenceBlock}${reviewerFeedbackSection}`,
      },
      { maxContinuations: depthProfile.maxContinuations },
    );

    if (signal.aborted || !ctx.isRunOwner()) {
      if (ctx.isRunOwner()) handleStopped();
      return null;
    }

    const cleanedFraming = sanitizeReportMarkdown(
      reportRes.text
        .replace(/^```(?:markdown|md)?\s*\n/i, '')
        .replace(/\n```\s*$/i, '')
        .trim(),
    );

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
  } else if (ctx.targetedResearchMode && session.report.markdown && session.report.markdown.trim().length > 0) {
    reportRes = await callWithBoundedContinuation(
      {
        model: leadAuthor.model || planRes.usedModel,
        thinkingLevel: synthThinking,
        maxOutputTokens: Math.min(6400, depthProfile.synthesisMaxOutputTokens),
        timeoutMs: 90_000,
        signal,
        isSubAgent: true,
        agentName: leadAuthor.name,
        stage: 'targeted_append_synthesis',
        systemInstruction: `You are a Specialist Research Author drafting ONLY a new self-contained Markdown section to be appended into an existing institutional research report.
Strict Rules:
1. Start directly with an H2 heading (\`## ${polishedTitle}\`) and structured \`###\` subsections (DO NOT output an H1 title or a Reference Ledger, and DO NOT repeat earlier sections of the existing report).
2. Ground every factual claim and quantitative benchmark with inline \`[ev-N]\` citations strictly from the provided Evidence Ledger.
3. Include at least 1 aligned GitHub-Flavored Markdown comparison table with explicit units, years, and \`[ev-N]\` citations.
4. Output ONLY clean Markdown (never wrap in a \`\`\`markdown fence).`,
        contents: `Targeted Research Request: ${userPrompt}
Section Title: ${polishedTitle}
Main Thesis Anchor: ${plan.mainThesis}

Researched Tracks & Questions:
${branchesOutline}${scoutBriefsBlock}

Indexed Evidence Ledger (${synthesisEvidence.length} sources — cite inline strictly as [ev-N]):
${evidenceBlock || '(No external evidence returned)'}${reviewerFeedbackSection}`,
      },
      { maxContinuations: 3 },
    );

    if (signal.aborted || !ctx.isRunOwner()) {
      if (ctx.isRunOwner()) handleStopped();
      return null;
    }

    const newSectionMarkdown = sanitizeReportMarkdown(
      reportRes.text
        .replace(/^```(?:markdown|md)?\s*\n/i, '')
        .replace(/\n```\s*$/i, '')
        .trim(),
    );

    const merged = mergeTargetedResearchIntoManuscript({
      existingManuscript: session.report.markdown,
      existingEvidence: session.evidence,
      newPartTitle: polishedTitle,
      newPartMarkdown: newSectionMarkdown,
      newEvidence: [],
    });
    rawReport = merged.manuscript;
  } else {
    const existingContextForFollowUp =
      isFollowUp && session.report.markdown
        ? session.report.markdown.slice(0, 28_000)
        : '';
    const synthPrompt =
      isFollowUp && existingContextForFollowUp
        ? `Update and deepen the existing Markdown report (${modeProfile.label} mode · target ${targetRangeLabel}) based on the user's follow-up instruction while preserving the central thesis, existing verified evidence, and structured visual blocks.\n\nUser Follow-Up Instruction: ${userPrompt}\n\nMain Thesis Anchor: ${plan.mainThesis}\n\nNew/Updated Research Tracks & Questions:\n${branchesOutline}${scoutBriefsBlock}${visualBlueprintsGuide ? `\n\n${visualBlueprintsGuide}` : ''}${reviewerFeedbackSection}\n\nExisting Report Markdown:\n${existingContextForFollowUp}\n\nAll Indexed Evidence Ledger (cite inline strictly as [ev-N]):\n${evidenceBlock || '(No external evidence returned)'}`
        : `Write a sharp, institutional Markdown research report (**${modeProfile.label} mode · target length: ${targetRangeLabel}**) synthesizing ALL explored tracks, sub-topics, and explicit Research Questions without losing sight of the central thesis.\n\nReport Title: ${polishedTitle}\nUser Request: ${userPrompt}\nMain Thesis Anchor: ${plan.mainThesis}\n\nExplored Research Tracks, Sub-Topics & Research Questions:\n${branchesOutline}${scoutBriefsBlock}${visualBlueprintsGuide ? `\n\n${visualBlueprintsGuide}` : ''}${reviewerFeedbackSection}\n\nAll Indexed Evidence Ledger (${synthesisEvidence.length} sources — cite inline strictly as [ev-N]):\n${evidenceBlock || '(No external evidence returned)'}`;

    reportRes = await callWithBoundedContinuation(
      {
        model: leadAuthor.model || planRes.usedModel,
        thinkingLevel: synthThinking,
        maxOutputTokens: depthProfile.synthesisMaxOutputTokens,
        timeoutMs: 125_000,
        signal,
        isSubAgent: true,
        agentName: leadAuthor.name,
        stage: 'synthesis',
        systemInstruction: `You are the Chief Research Analyst of an institutional Swiss research lab writing a flagship, publication-grade Markdown intelligence dossier (${modeProfile.label} mode · target **${targetRangeLabel}**, Nature / Brookings / McKinsey / IEEE rigor).
Mandatory depth, structure & analytical rigor:
1. Begin with a crisp H1 title (# ${polishedTitle}) followed immediately by a \`> [!IMPORTANT]\` Key Quantitative Takeaways callout box summarizing the central thesis and top 3–4 retrieved figures with inline \`[ev-N]\` citations.
2. **## 01. Executive Summary & Synthesis Matrix**: Distill highest-signal empirical findings with concrete numbers, dates, and contrasts, plus a compact Executive Comparison Table with aligned columns, explicit units, years, and \`[ev-N]\` citations.
3. **Dedicated Deep-Dive Numbered H2 Sections (## 02., ## 03., ...)** — ONE full analytical chapter per explored track (**${chapterTargetLabel}**):
   - Break each chapter into structured H3 sub-analyses with logical transitions (no duplicate headings, no raw agent chatter), answering EVERY Research Question with primary empirical metrics, peer-reviewed findings (authors, years, citation counts, DOIs), methodological critiques, trade-off analyses, and explicit **Evidence Reconciliation / Contradictions** whenever sources disagree.
   - For math and chemistry equations: ALWAYS put display equations on their own block lines wrapped in \`$$...$$\` using clean standard KaTeX LaTeX (e.g., \`$$\\mathrm{Li_2S + H_2O \\rightarrow 2\\,LiOH + H_2S\\uparrow}$$\`; prefer \`\\mathrm{...}\` over \`\\ce{...}\`, NEVER put unescaped \`$\` or Markdown bold inside math), and inline math in \`$...$\`.
   - Include at least **${researchMode === 'fast' ? '1' : '2'} aligned GitHub-Flavored Markdown comparison table${researchMode === 'fast' ? '' : 's'}** with explicit units and years.
4. **High-Craft Grounded Multi-Engine Visuals (Follow Tailored Visual Blueprints)**:
   - Follow the Tailored Visual Blueprints below to emit ${modeProfile.visualCountMax === 1 ? '1 high-impact' : `1 to ${modeProfile.visualCountMax} complementary`} strictly fenced \`\`\`council-visual JSON spec(s) (\`echarts\` / \`reactflow\` / \`markmap\`) populated strictly with retrieved numbers (NEVER emit \`\`\`mermaid, NEVER emit bare unfenced JSON, NEVER fabricate dummy data).
   - Optionally include 1 \`council-figure\` ONLY if a \`Verified Source Image URL\` is in the ledger.
5. **Counter-Evidence, Caveats & Structural Risks**: Explicitly reconcile where primary sources diverge, methodological limits, policy/supply-chain failure modes, and what assumptions break first.
6. **Decision-Ready Strategic Recommendations**: Concrete actions segmented by horizon with clear quantitative triggers.
7. **Inline Citations**: Cite verifiable facts inline using exact bracketed IDs like [ev-1], [ev-2] matching ONLY the provided Evidence Ledger. Never fabricate IDs, URLs, or numbers. DO NOT output a trailing \`## References\` or \`## Grounded Reference Ledger\` section — the cited-only reference ledger is appended deterministically after synthesis.
8. BANNED PHRASING: Never use "In conclusion", "delve into", "it is worth noting", "tapestry", "landscape", or raw agent chatter / tool calls. Output ONLY clean Markdown.
${visualSchemaGuide}`,
        contents: synthPrompt,
      },
      { maxContinuations: depthProfile.maxContinuations },
    );

    if (signal.aborted || !ctx.isRunOwner()) {
      if (ctx.isRunOwner()) handleStopped();
      return null;
    }

    rawReport = reportRes.text
      .replace(/^```(?:markdown|md)?\s*\n/i, '')
      .replace(/\n```\s*$/i, '')
      .trim();
  }

  const { cleanedReport, sanitized, validEvidenceIds, allowedImageUrls } =
    finalizeStitchedManuscript({
      rawReport,
      evidence: session.evidence,
    });

  leadAuthor.state = 'waiting';
  const totalInteractiveVisuals =
    sanitized.keptVisuals + sanitized.keptCharts + sanitized.keptDiagrams;
  const wordCountCompiled = countMarkdownWords(cleanedReport);

  const reportTruncated = Boolean(reportRes.truncated || anyChapterTruncated);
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
    producingModel: reportRes.usedModel || leadAuthor.model || planRes.usedModel,
    auditorModel: auditorPiece.model,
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
  } catch {}

  const parsedSections = splitMarkdownIntoSections(cleanedReport, leadAuthor.name, {
    producingModel: reportRes.usedModel || leadAuthor.model || planRes.usedModel,
    auditorModel: auditorPiece.model,
  });
  if (parsedSections.length > 0) {
    session.sections = parsedSections;
    leadAuthor.ownedSections = parsedSections.map((s) => s.slug);
  }

  const citedIds = extractCitedEvidenceIds(cleanedReport);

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

  return {
    leadAuthor,
    auditorPiece,
    finalTitle,
    cleanedReport,
    citedIds,
    reportRes,
    sanitized,
    totalInteractiveVisuals,
    reportTruncated,
    validEvidenceIds,
    allowedImageUrls,
    buildTruncationWarning,
  };
}
