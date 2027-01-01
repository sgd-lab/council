import type { EvidenceRecord } from '../../../src/council/types';
import {
  executeParallelResearchBatch,
  type ParallelBatchTask,
} from '../../researchMesh';
import { calibrateThinkingForMode } from '../../../src/council/researchMode';
import { isAcademicProvider } from '../../../src/council/academicGraph';
import {
  expandAcademicCitationGraph,
  verifyEvidenceDoisViaCrossref,
} from '../../academicSearch';
import { BudgetExceededError } from '../../costLedger';
import {
  allocateSessionEvidenceId,
  hasCouncilSessionInDb,
  upsertResearchLedgerEntry,
} from '../../chatsDb';
import { offloadLargeOutputToArtifact } from '../contextAssembler';
import { extractHostname, nowIso } from '../engineUtils';
import {
  critiqueScoutTrackGaps,
  runDeepReadPool,
  synthesizeScoutTrackBrief,
} from '../scoutExecution';
import { executeBoundedWaves, isTransientProviderError } from '../waveExecutor';
import {
  appendConversation,
  postBoardInternal,
  rebuildNarratorView,
  recordLiveActivity,
} from '../narratorAndActivity';
import {
  completeSubagentSafe,
  createLinkedAbortController,
  drainSubagentSteersSafe,
  emitSubagentWorkSafe,
  getGlobalSubagentOrchestrator,
} from '../../orchestration/subagentBridge';
import type {
  PipelineContext,
  PlanningStageResult,
  ScoutStageResult,
} from './types';

export function createGapFillIngestHandler(
  ctx: PipelineContext,
  planned: PlanningStageResult,
): ScoutStageResult['safeIngestOutcomes'] {
  const { session, coordinator, providersUsedSet, metrics } = ctx;
  const { scoutByBranchId, branchCollectedIds, referencedWorkIdsByEvId } = planned;
  const seenUrls = new Set(session.evidence.map((e) => e.url.toLowerCase()).filter(Boolean));
  const seenDois = new Set(session.evidence.map((e) => e.doi?.toLowerCase()).filter((d): d is string => Boolean(d)));
  const ingestedOutcomeIds = new Set<string>();

  return (outcomes) => {
    for (const outcome of outcomes) {
      if (!outcome || ingestedOutcomeIds.has(outcome.task.id)) continue;
      ingestedOutcomeIds.add(outcome.task.id);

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

      for (const item of searchRes.results) {
        if (item.isRetracted) continue;
        const normUrl = item.url.trim().toLowerCase();
        const normDoi = item.doi?.trim().toLowerCase();
        if (normUrl && seenUrls.has(normUrl)) continue;
        if (normDoi && seenDois.has(normDoi)) continue;
        if (normUrl) seenUrls.add(normUrl);
        if (normDoi) seenDois.add(normDoi);

        const evId = allocateSessionEvidenceId(session);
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
        if (isScholarly) metrics.academicPapersIndexed += 1;

        session.evidence.push(record);
        if (hasCouncilSessionInDb(session.id)) {
          try {
            upsertResearchLedgerEntry(session.id, record);
          } catch {}
        }
        if (outcome.task.branchId) {
          branchCollectedIds.get(outcome.task.branchId)?.push(evId);
        }
        addedForQuery += 1;
      }

      if (scoutMember && addedForQuery > 0) {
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
          text: `Indexed ${addedForQuery} unique ${isAcademicProvider(searchRes.usedProvider) ? 'scholarly paper' : 'source'}${addedForQuery === 1 ? '' : 's'} via ${searchRes.usedProvider} (${searchRes.latencyMs}ms).`,
        });
      }
    }
  };
}

export async function runScoutStage(
  ctx: PipelineContext,
  planned: PlanningStageResult,
): Promise<ScoutStageResult | null> {
  const {
    session,
    userPrompt,
    assistantMsg,
    model,
    thinkingLevel,
    researchMode,
    modeProfile,
    signal,
    coordinator,
    activePool,
    academicEngines,
    providersUsedSet,
    metrics,
    deps,
    logMonitor,
    setStage,
    handleStopped,
  } = ctx;

  const {
    plan,
    validBranches,
    topicBranches,
    scoutByBranchId,
    scoutThreadIds,
    branchCollectedIds,
    referencedWorkIdsByEvId,
    round1Tasks,
  } = planned;

  const branchIdByScoutName = new Map<string, string>();
  for (const [bId, member] of scoutByBranchId.entries()) {
    branchIdByScoutName.set(member.name, bId);
  }
  const scoutCtrlByBranch = new Map<string, { controller: AbortController; dispose: () => void }>();
  const finalizedScoutBranches = new Set<string>();
  const globalOrch = getGlobalSubagentOrchestrator();
  for (const [bId, childTid] of (scoutThreadIds ?? new Map<string, string>()).entries()) {
    const linked = createLinkedAbortController(signal);
    scoutCtrlByBranch.set(bId, linked);
    globalOrch?.registerExternalAbortController(childTid, linked.controller);
  }

  try {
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

        const evId = allocateSessionEvidenceId(session);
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
        if (isScholarly) metrics.academicPapersIndexed += 1;

        session.evidence.push(record);
        newlyAddedEvidence.push(record);
        if (hasCouncilSessionInDb(session.id)) {
          try {
            upsertResearchLedgerEntry(session.id, record);
          } catch {}
        }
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
        const scoutTid = outcome.task.branchId ? scoutThreadIds?.get(outcome.task.branchId) : undefined;
        if (scoutTid) {
          emitSubagentWorkSafe(scoutTid, {
            type: 'search',
            title: `Searched "${outcome.task.query.slice(0, 64)}"`,
            engine: isAcademicProvider(searchRes.usedProvider) ? 'academic' : 'web',
            query: outcome.task.query,
            provider: searchRes.usedProvider,
            resultCount: queryResultsForTurn.length,
            durationMs: searchRes.latencyMs,
            sources: queryResultsForTurn.map((r) => ({
              title: r.title,
              url: r.url,
              domain: r.domain,
              snippet: r.snippet,
              evidenceId: r.evidenceId,
            })),
          });
        }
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
    metrics.totalDeepPagesRead += stats.pagesRead;
    metrics.totalImagesFound += stats.imagesFound;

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
      const targetBranchId = branchIdByScoutName.get(ownerName);
      const targetTid = targetBranchId ? scoutThreadIds?.get(targetBranchId) : undefined;
      if (targetTid) {
        for (const p of pages) {
          emitSubagentWorkSafe(targetTid, {
            type: 'resource_read',
            title: p.title,
            resourceKind: 'url',
            uri: p.url,
            snippet: (p.fullTextExcerpt || p.rawSnippet).slice(0, 320),
            wordCount: p.pageWordCount ?? null,
            metadata: { evidenceId: p.id, domain: extractHostname(p.url), hasImage: Boolean(p.imageUrl), waveLabel },
          });
        }
      }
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
          assistantMsg.text = `Round 1/${modeProfile.scoutRounds} retrieval: ${completedCount}/${totalCount} queries · ${session.evidence.length} sources (${metrics.academicPapersIndexed} academic papers)...`;
        }
        rebuildNarratorView(session);
        deps.broadcastSession(session);
      }
    },
  });

  if (signal.aborted || !ctx.isRunOwner()) {
    handleStopped();
    return null;
  }
  safeIngestOutcomes(round1Outcomes);

  setStage(
    'researching',
    `Round 1/${modeProfile.scoutRounds} indexed ${session.evidence.length} sources (${metrics.academicPapersIndexed} papers). Deep-reading full pages in parallel...`,
  );
  await runDeepReadWave(
    newlyAddedEvidence,
    Math.ceil(modeProfile.deepReadMaxPages * 0.65),
    Math.round(modeProfile.deepReadBudgetMs * 0.65),
    `Round 1/${modeProfile.scoutRounds}`,
  );
  if (signal.aborted || !ctx.isRunOwner()) {
    handleStopped();
    return null;
  }

  metrics.scoutRoundsCompleted = 1;
  topicBranches.forEach((tb) => {
    tb.roundsCompleted = 1;
  });
  ctx.saveCheckpoint('scout_r1', {
    markCompletedStage: 'scout_r1',
    data: {
      scoutRoundsCompleted: 1,
      totalDeepPagesRead: metrics.totalDeepPagesRead,
      totalImagesFound: metrics.totalImagesFound,
      academicPapersIndexed: metrics.academicPapersIndexed,
    },
  });

  const scoutThinking = calibrateThinkingForMode(researchMode, thinkingLevel, 'scout');
  for (let round = 2; round <= modeProfile.scoutRounds; round += 1) {
    if (signal.aborted || !ctx.isRunOwner()) {
      handleStopped();
      return null;
    }

    setStage(
      'researching',
      `Round ${round}/${modeProfile.scoutRounds} · ${validBranches.length} scouts critiquing unanswered questions & planning dig-deeper queries...`,
    );

    const roundTasks: ParallelBatchTask[] = [];
    const evMapNow = new Map(session.evidence.map((e) => [e.id, e]));

    let critiqueBudgetErr: BudgetExceededError | null = null;
    const critiqueWaveController = new AbortController();
    const onCritiqueOuterAbort = () => critiqueWaveController.abort(signal.reason);
    if (signal.aborted) {
      critiqueWaveController.abort(signal.reason);
    } else {
      signal.addEventListener('abort', onCritiqueOuterAbort, { once: true });
    }
    try {
      await executeBoundedWaves({
      items: validBranches.map((branch, idx) => ({ branch, idx })),
      getItemId: ({ idx }) => `${topicBranches[idx]?.id ?? `branch-${idx + 1}`}-r${round}-critique`,
      getInitialModel: ({ idx }) => scoutByBranchId.get(topicBranches[idx]?.id ?? '')?.model ?? model,
      concurrency: 3,
      timeoutMs: 42_000,
      maxRetries: 1,
      signal: critiqueWaveController.signal,
      execute: async ({ item: { branch, idx }, signal: waveSignal }) => {
        const tb = topicBranches[idx];
        const scoutMember = scoutByBranchId.get(tb.id);
        const scoutTid = scoutThreadIds?.get(tb.id);
        const scoutCtrl = scoutCtrlByBranch.get(tb.id)?.controller;
        const critiqueCtrl = new AbortController();
        const abortCritique = () => {
          if (!critiqueCtrl.signal.aborted) critiqueCtrl.abort();
        };
        if (waveSignal.aborted || scoutCtrl?.signal.aborted || signal.aborted) {
          critiqueCtrl.abort();
        } else {
          waveSignal.addEventListener('abort', abortCritique, { once: true });
          scoutCtrl?.signal.addEventListener('abort', abortCritique, { once: true });
        }
        const effectiveSignal = critiqueCtrl.signal;
        if (!scoutMember || effectiveSignal.aborted) {
          waveSignal.removeEventListener('abort', abortCritique);
          scoutCtrl?.signal.removeEventListener('abort', abortCritique);
          return;
        }

        const steers = drainSubagentSteersSafe(scoutTid);
        const branchEv = (branchCollectedIds.get(tb.id) ?? [])
          .map((id) => evMapNow.get(id))
          .filter((e): e is EvidenceRecord => Boolean(e));

        try {
          const critiqueRes = await critiqueScoutTrackGaps({
            scoutMember,
            branchTitle: branch.topic,
            subtopics: branch.subtopics,
            researchQuestions: [
              ...(tb.researchQuestions ?? branch.subtopics),
              ...steers.map((s) => `[User Steering] ${s}`),
            ],
            mainThesis: plan.mainThesis,
            evidence: branchEv,
            roundNumber: round,
            maxFollowUpQueries: modeProfile.followUpQueriesPerScout,
            thinkingLevel: scoutThinking,
            signal: effectiveSignal,
          });

          if (!critiqueRes) return;
          const c = critiqueRes.critique;
          if (scoutTid) {
            emitSubagentWorkSafe(scoutTid, {
              type: 'reasoning',
              title: `Round ${round}/${modeProfile.scoutRounds} · Self-critique`,
              text: `${critiqueRes.thinkingText || c.thinkingSummary}\nGaps: ${c.remainingGaps.join('; ') || 'None'}`,
              streaming: false,
            });
          }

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
        } catch (err) {
          if (err instanceof BudgetExceededError) {
            critiqueBudgetErr = err;
            critiqueWaveController.abort(err);
          } else if (
            isTransientProviderError(err) &&
            !critiqueCtrl.signal.aborted &&
            !waveSignal.aborted &&
            !scoutCtrl?.signal.aborted
          ) {
            throw err;
          }
        } finally {
          waveSignal.removeEventListener('abort', abortCritique);
          scoutCtrl?.signal.removeEventListener('abort', abortCritique);
        }
      },
      });
    } finally {
      signal.removeEventListener('abort', onCritiqueOuterAbort);
    }
    if (critiqueBudgetErr) throw critiqueBudgetErr;

    if (signal.aborted || !ctx.isRunOwner()) {
      handleStopped();
      return null;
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
              assistantMsg.text = `Round ${round}/${modeProfile.scoutRounds} dig-deeper: ${completedCount}/${totalCount} queries · ${session.evidence.length} total sources (${metrics.academicPapersIndexed} academic papers)...`;
            }
            rebuildNarratorView(session);
            deps.broadcastSession(session);
          }
        },
      });

      if (signal.aborted || !ctx.isRunOwner()) {
        handleStopped();
        return null;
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

    if (round === modeProfile.scoutRounds && modeProfile.runCitationGraphExpansion && !signal.aborted && ctx.isRunOwner()) {
      const maxHopsSetting = Number(
        (await import('../../chatsDb')).getAppSetting<number>('discovery.citationGraphDefaultMaxHops') ?? 1,
      );
      const effectiveMaxHops: 1 | 2 = maxHopsSetting >= 2 ? 2 : 1;
      setStage(
        'researching',
        `Round ${round}/${modeProfile.scoutRounds} · Expanding ${effectiveMaxHops}-hop citation graph (references & cited-by) and verifying DOIs via Crossref...`,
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
          maxHops: effectiveMaxHops,
          signal,
        }).catch(() => ({ expanded: [], seedsCrawled: 0, backwardCount: 0, forwardCount: 0 })),
        verifyEvidenceDoisViaCrossref(session.evidence, signal, 10).catch(() => ({
          checked: 0,
          retractedFound: 0,
        })),
      ]);

      if (signal.aborted || !ctx.isRunOwner()) {
        if (ctx.isRunOwner()) handleStopped();
        return null;
      }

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

          const evId = allocateSessionEvidenceId(session);
          const record: EvidenceRecord = {
            id: evId,
            provider: 'openalex',
            requestedProvider: 'openalex',
            query: `citation-graph:${paper.citationRelation ?? 'reference'}`,
            url: paper.url,
            title: paper.title,
            rawSnippet: paper.abstract.slice(0, 900),
            extractedFacts: [
              `${paper.authors.slice(0, 3).join(', ')}${paper.authors.length > 3 ? ' et al.' : ''}${paper.publicationYear ? ` (${paper.publicationYear})` : ''}${paper.venue ? ` · ${paper.venue}` : ''}${paper.citationCount ? ` · ${paper.citationCount} citations` : ''}${paper.doi ? ` · DOI: ${paper.doi}` : ''} · ${paper.citationHop ?? effectiveMaxHops}-hop ${paper.citationRelation === 'cited_by' ? 'forward citation' : 'backward reference'} from [${paper.citedFromEvidenceId ?? 'seed'}]`,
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
            citationHop: paper.citationHop ?? effectiveMaxHops,
            citationRelation: paper.citationRelation,
            citedFromEvidenceId: paper.citedFromEvidenceId,
            identificationSource:
              paper.citationRelation === 'cited_by'
                ? 'citation_snowballing_forward'
                : 'citation_snowballing_backward',
          };

          session.evidence.push(record);
          try {
            upsertResearchLedgerEntry(session.id, record);
          } catch {
            // non-fatal ledger upsert error
          }
          if (targetBranchId) {
            branchCollectedIds.get(targetBranchId)?.push(evId);
          }
          metrics.academicPapersIndexed += 1;
          metrics.citationGraphExpanded += 1;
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
            title: `${effectiveMaxHops}-Hop Citation-Graph Crawl (${graphRes.seedsCrawled} seeds → +${metrics.citationGraphExpanded} papers)`,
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
          `${effectiveMaxHops}-hop citation-graph crawl added +${metrics.citationGraphExpanded} foundational & follow-up peer-reviewed papers (${graphRes.backwardCount} references, ${graphRes.forwardCount} cited-by; Crossref checked ${doiVerifyRes.checked} DOIs).`,
          'sources',
          { skipWake: true },
        );
      }
    }

    if (signal.aborted || !ctx.isRunOwner()) {
      handleStopped();
      return null;
    }

    metrics.scoutRoundsCompleted = round;
    topicBranches.forEach((tb) => {
      tb.roundsCompleted = round;
    });
    ctx.saveCheckpoint(`scout_r${round}`, {
      markCompletedStage: `scout_r${round}`,
      data: {
        scoutRoundsCompleted: round,
        totalDeepPagesRead: metrics.totalDeepPagesRead,
        totalImagesFound: metrics.totalImagesFound,
        academicPapersIndexed: metrics.academicPapersIndexed,
        citationGraphExpanded: metrics.citationGraphExpanded,
      },
    });
  }

  if (signal.aborted || !ctx.isRunOwner()) {
    handleStopped();
    return null;
  }

  const evidenceById = new Map(session.evidence.map((e) => [e.id, e]));
  const scoutBriefSections: string[] = [];
  const scoutBriefByBranchId = new Map<string, string>();

  if (modeProfile.runScoutSynthesis) {
    setStage(
      'researching',
      `Completed ${metrics.scoutRoundsCompleted} scout rounds (${session.evidence.length} sources · ${metrics.academicPapersIndexed} academic papers · ${metrics.totalDeepPagesRead} pages read). Scouts compressing analytical dossiers in parallel...`,
    );
  }

  let briefBudgetErr: BudgetExceededError | null = null;
  const briefWaveController = new AbortController();
  const onBriefOuterAbort = () => briefWaveController.abort(signal.reason);
  if (signal.aborted) {
    briefWaveController.abort(signal.reason);
  } else {
    signal.addEventListener('abort', onBriefOuterAbort, { once: true });
  }
  try {
    await executeBoundedWaves({
    items: validBranches.map((branch, idx) => ({ branch, idx })),
    getItemId: ({ idx }) => `${topicBranches[idx]?.id ?? `branch-${idx + 1}`}-brief`,
    getInitialModel: ({ idx }) => scoutByBranchId.get(topicBranches[idx]?.id ?? '')?.model ?? model,
    concurrency: 3,
    timeoutMs: 48_000,
    maxRetries: 1,
    signal: briefWaveController.signal,
    execute: async ({ item: { branch, idx }, attempt, signal: waveSignal }) => {
      const tb = topicBranches[idx];
      const scoutMember = scoutByBranchId.get(tb.id);
      const ids = branchCollectedIds.get(tb.id) ?? [];
      const scoutTid = scoutThreadIds?.get(tb.id);
      if (!scoutMember || waveSignal.aborted || signal.aborted || !ctx.isRunOwner()) {
        if (scoutMember) scoutMember.state = 'waiting';
        if (waveSignal.aborted || signal.aborted || !ctx.isRunOwner()) {
          finalizedScoutBranches.add(tb.id);
          completeSubagentSafe(scoutTid, { status: 'cancelled', result: 'Stopped by user' });
        }
        scoutCtrlByBranch.get(tb.id)?.dispose();
        return;
      }

      const branchEv = ids
        .map((id) => evidenceById.get(id))
        .filter((e): e is EvidenceRecord => e !== undefined && !e.isRetracted && !e.tierBlocked);
      const deepCount = branchEv.filter((e) => Boolean(e.fullTextExcerpt)).length;
      const paperCount = branchEv.filter((e) => isAcademicProvider(e.provider) || Boolean(e.doi)).length;
      const fallbackBullets = branchEv
        .slice(0, 8)
        .map(
          (e) =>
            `- **[${e.id}]** ${e.title} (${extractHostname(e.url)}): ${(e.extractedFacts?.[0] || e.rawSnippet).slice(0, 180)}`,
        )
        .join('\n');

      const scoutCtrlEntry = scoutCtrlByBranch.get(tb.id);
      const scoutCtrl = scoutCtrlEntry?.controller;
      const linkedBriefCtrl = scoutCtrl ? new AbortController() : null;
      const onBriefWaveAbort = () => linkedBriefCtrl?.abort(waveSignal.reason);
      const onBriefScoutAbort = () => linkedBriefCtrl?.abort(scoutCtrl?.signal.reason);
      if (linkedBriefCtrl && scoutCtrl) {
        if (waveSignal.aborted) linkedBriefCtrl.abort(waveSignal.reason);
        else waveSignal.addEventListener('abort', onBriefWaveAbort, { once: true });
        if (scoutCtrl.signal.aborted) linkedBriefCtrl.abort(scoutCtrl.signal.reason);
        else scoutCtrl.signal.addEventListener('abort', onBriefScoutAbort, { once: true });
      }
      const briefSignal = linkedBriefCtrl?.signal ?? waveSignal;

      let synthesized: Awaited<ReturnType<typeof synthesizeScoutTrackBrief>> = null;
      try {
        if (modeProfile.runScoutSynthesis && !signal.aborted && !briefSignal.aborted) {
          try {
            synthesized = await synthesizeScoutTrackBrief({
              scoutMember,
              branchTitle: branch.topic,
              subtopics: branch.subtopics,
              researchQuestions: tb.researchQuestions,
              mainThesis: plan.mainThesis,
              evidence: branchEv,
              thinkingLevel: scoutThinking,
              signal: briefSignal,
            });
          } catch (err) {
            if (err instanceof BudgetExceededError) {
              briefBudgetErr = err;
              briefWaveController.abort(err);
              return;
            }
            if (
              attempt <= 1 &&
              isTransientProviderError(err) &&
              !briefSignal.aborted &&
              !waveSignal.aborted &&
              !scoutCtrl?.signal.aborted
            ) {
              throw err;
            }
            synthesized = null;
          }
        }
      } finally {
        if (linkedBriefCtrl) {
          waveSignal.removeEventListener('abort', onBriefWaveAbort);
          scoutCtrl?.signal.removeEventListener('abort', onBriefScoutAbort);
        }
      }
      if (
        scoutCtrl?.signal.aborted ||
        briefSignal.aborted ||
        waveSignal.aborted ||
        signal.aborted ||
        !ctx.isRunOwner()
      ) {
        scoutMember.state = 'waiting';
        finalizedScoutBranches.add(tb.id);
        completeSubagentSafe(scoutTid, { status: 'cancelled', result: 'Stopped by user' });
        scoutCtrlByBranch.get(tb.id)?.dispose();
        return;
      }

      tb.status = 'synthesized';
      if (synthesized) {
        metrics.scoutBriefsCount += 1;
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
          text: `Distilled ${ids.length} sources (${paperCount} academic papers, ${deepCount} full pages) across ${metrics.scoutRoundsCompleted} rounds into ${b.keyFindings.length} findings and ${b.quantitativeMetrics.length} quantitative metrics.`,
        });
        const offloadedBrief = offloadLargeOutputToArtifact({
          councilId: session.id,
          kind: 'subagent_report',
          title: `${branch.topic} — Scout Dossier`,
          content: briefMd || fallbackBullets,
          createdBy: scoutMember.name,
        });
        appendConversation(scoutMember, {
          role: 'assistant',
          kind: 'handoff',
          title: 'Submitted analytical dossier to coordinator',
          model: synthesized.usedModel,
          durationMs: synthesized.durationMs,
          handoffTarget: 'coordinator',
          handoffArtifactTitle: `${branch.topic} — ${metrics.scoutRoundsCompleted}-Round Scout Dossier (${ids.length} sources)`,
          handoffReportMarkdown: offloadedBrief.inlineText,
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
        `@coordinator [done] Completed ${metrics.scoutRoundsCompleted}-round investigation of "${branch.topic}". Indexed ${ids.length} unique sources (${paperCount} peer-reviewed/preprint papers).`,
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
      if (scoutTid) {
        emitSubagentWorkSafe(scoutTid, {
          type: 'draft_write',
          title: `Scout dossier: ${branch.topic}`,
          targetPath: `dossiers/${scoutMember.name}.md`,
          sectionTitle: branch.topic,
          diff: null,
          afterSnippet: (scoutBriefByBranchId.get(tb.id) ?? '').slice(0, 600),
          changeKind: 'create',
        });
        finalizedScoutBranches.add(tb.id);
        completeSubagentSafe(scoutTid, {
          status: 'completed',
          result: `Indexed ${ids.length} sources (${paperCount} academic papers, ${deepCount} full pages).`,
          currentActionPreview: `Completed · ${ids.length} sources`,
        });
      }
      scoutCtrlByBranch.get(tb.id)?.dispose();
    },
  });
  } finally {
    signal.removeEventListener('abort', onBriefOuterAbort);
  }
  if (briefBudgetErr) throw briefBudgetErr;

  if (coordinator) {
    appendConversation(coordinator, {
      role: 'assistant',
      kind: 'processing',
      title: `Ingested ${validBranches.length} multi-round scout dossiers`,
      model: coordinator.model,
      text: `Consolidated ${session.evidence.length} deduplicated sources (${metrics.academicPapersIndexed} academic papers, ${metrics.citationGraphExpanded} via 1-hop citation graph, ${metrics.totalDeepPagesRead} full pages read, ${metrics.scoutBriefsCount} LLM-compressed briefs).`,
    });
  }

  return {
    scoutBriefSections,
    scoutBriefByBranchId,
    safeIngestOutcomes,
  };
  } finally {
    for (const [bId, linked] of scoutCtrlByBranch.entries()) {
      linked.dispose();
      const tid = scoutThreadIds?.get(bId);
      if (tid) {
        globalOrch?.unregisterExternalAbortController(tid);
        if (!finalizedScoutBranches.has(bId)) {
          finalizedScoutBranches.add(bId);
          completeSubagentSafe(tid, {
            status: signal.aborted ? 'cancelled' : 'failed',
            result: signal.aborted ? 'Stopped by user' : 'Scout stage terminated early',
          });
        }
      }
    }
  }
}
