import type { Content } from '@google/genai';
import type {
  CitationCheck,
  CitationVerdict,
  CouncilMember,
  CouncilSession,
  EvidenceRecord,
  ManuscriptSection,
  MemberRole,
  ModelCatalogEntry,
  ProviderRoutingMode,
} from '../../src/council/types';
import {
  isNarratorName,
  memberSeesChannel,
  validateSafeSlug,
} from '../../src/council/protocol';
import {
  executeResearchSearch,
  executeUrlExtract,
  getGeminiClient,
} from '../researchMesh';
import {
  getProviderFromModelId,
  isNonGeminiModelId,
} from '../../src/council/modelCapabilities';
import { buildAgentSystemPrompt, getToolsForRole } from '../councilPrompts';
import {
  extractGeminiUsage,
  isLlmProviderConfigured,
} from '../llmProviderClient';
import { BudgetExceededError } from '../costLedger';
import {
  allocateSessionCitationId,
  allocateSessionEvidenceId,
  hasCouncilSessionInDb,
  listPinnedMemory,
} from '../chatsDb';
import {
  checkActiveBudgetBeforeLlmCall,
  extractHostname,
  nowIso,
  recordActiveLlmTelemetry,
  runWithTelemetryContext,
} from './engineUtils';
import { callGeminiWithThinkingFallback, executeManagedGeminiCall } from './modelGateway';
import { executeReadArtifactTool, executeRecallTool } from './chatRecall';
import { ARTIFACT_OFFLOAD_THRESHOLD_CHARS, offloadLargeOutputToArtifact } from './contextAssembler';
import {
  appendConversation,
  postBoardInternal,
  rebuildNarratorView,
} from './narratorAndActivity';

export interface MemberTurnDeps {
  getSession: (councilId: string) => CouncilSession | undefined;
  broadcastSession: (session: CouncilSession, options?: { immediate?: boolean }) => void;
  getModelCatalog: () => ModelCatalogEntry[];
  addPieceToCouncil: (
    session: CouncilSession,
    params: {
      name: string;
      role: MemberRole;
      brief: string;
      model?: string;
      channels?: string[];
      ownedSections?: string[];
      fork?: string;
      n?: number;
      tasks?: string[];
      addedBy?: string;
    },
  ) => CouncilMember[];
  killPiece: (session: CouncilSession, targetName: string) => CouncilMember[];
  switchPieceModel: (session: CouncilSession, targetName: string, model: string) => CouncilMember;
  manageCouncilChannel: (
    session: CouncilSession,
    params: {
      op: 'create' | 'list' | 'subscribe' | 'unsubscribe' | 'archive';
      channel?: string;
      topic?: string;
      name?: string;
      actor: string;
    },
  ) => unknown;
  scheduleMemberWake: (councilId: string, memberName: string) => void;
  activeTurnLocks: Set<string>;
  pendingWakeQueues: Map<string, Set<string>>;
}

export async function executeMemberTool(
  session: CouncilSession,
  member: CouncilMember,
  toolName: string,
  args: Record<string, unknown>,
  deps: MemberTurnDeps,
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
        return { models: deps.getModelCatalog() };
      }
      if (action === 'title') {
        if (member.name !== 'coordinator') return { error: 'Only coordinator can rename the council.' };
        session.title = String(args.title ?? session.title).trim();
        rebuildNarratorView(session);
        deps.broadcastSession(session);
        return { ok: true, title: session.title };
      }
      if (action === 'add') {
        const added = deps.addPieceToCouncil(session, {
          name: String(args.name ?? ''),
          role: String(args.role ?? 'scout') as MemberRole,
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
        const killed = deps.killPiece(session, target);
        return { ok: true, killed: killed.map((k) => k.name) };
      }
      if (action === 'model') {
        const target = String(args.name ?? member.name);
        const model = String(args.model ?? session.defaultModel);
        const updated = deps.switchPieceModel(session, target, model);
        return { ok: true, name: updated.name, model: updated.model };
      }
      if (action === 'channel') {
        const res = deps.manageCouncilChannel(session, {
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
        const evId = allocateSessionEvidenceId(session);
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

      deps.broadcastSession(session);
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
      const evId = allocateSessionEvidenceId(session);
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
      deps.broadcastSession(session);
      const offloaded = offloadLargeOutputToArtifact({
        councilId: session.id,
        kind: 'page_excerpt',
        title: `Extract: ${extracted.title || url}`.slice(0, 120),
        content: extracted.markdown,
        createdBy: member.name,
        thresholdChars: ARTIFACT_OFFLOAD_THRESHOLD_CHARS,
      });
      return {
        evidenceId: evId,
        usedProvider: extracted.usedProvider,
        ...(offloaded.offloaded ? { artifactId: offloaded.artifactId, preview: offloaded.preview } : {}),
        markdown: offloaded.inlineText,
      };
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
      deps.broadcastSession(session);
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
        id: allocateSessionCitationId(session),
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
      deps.broadcastSession(session);
      return { ok: true, citationId: check.id, verdict: check.verdict };
    }

    case 'recall': {
      return executeRecallTool(session.id, args, session.activeBranchId ?? 'main');
    }

    case 'read_artifact': {
      return executeReadArtifactTool(session.id, args);
    }

    default:
      return { error: `Unknown tool: ${toolName}` };
  }
}

export async function runMemberTurnWithDeps(
  councilId: string,
  memberName: string,
  deps: MemberTurnDeps,
  options?: { signal?: AbortSignal },
): Promise<void> {
  const session = deps.getSession(councilId);
  if (!session) return;
  const member = session.members.find((m) => m.name === memberName);
  if (!member || member.state === 'killed') return;
  if (options?.signal?.aborted) return;

  const lockKey = `${councilId}:${memberName}`;
  if (deps.activeTurnLocks.has(lockKey)) return;
  deps.activeTurnLocks.add(lockKey);

  return runWithTelemetryContext(
    { session, agentName: member.name, stage: 'member_turn' },
    async () => {
      try {
        checkActiveBudgetBeforeLlmCall(session);
        member.state = 'working';
        member.turnCount += 1;
        member.lastError = undefined;
        rebuildNarratorView(session);
        deps.broadcastSession(session);

        const recentBoard = session.board
          .filter((m) => memberSeesChannel(member, m.channel))
          .slice(-18)
          .map((m) => `#${m.seq} [#${m.channel}] ${m.author}: ${m.text.slice(0, 500)}`)
          .join('\n');

        // Include member's own bounded prior conversation digest (fixes B-04).
        const memberConvDigest = (member.conversation ?? [])
          .slice(-6)
          .map((entry) => {
            const label = entry.title ? `${entry.role}:${entry.title}` : entry.role;
            return `- [${label}] ${String(entry.text ?? '').slice(0, 260)}`;
          })
          .join('\n');

        const pinnedSubset = hasCouncilSessionInDb(session.id)
          ? listPinnedMemory(session.id, { activeOnly: true })
              .filter((p) => p.kind === 'goal' || p.kind === 'constraint' || p.kind === 'research_ledger' || p.kind === 'decision')
              .slice(0, 8)
              .map((p) => `- [${p.kind}] ${p.title}: ${p.content.slice(0, 240)}`)
              .join('\n')
          : '';

        const evidenceSummary =
          session.evidence.length > 0
            ? `\nIndexed Evidence Ledger:\n${session.evidence
                .slice(-12)
                .map((e) => `- [${e.id}] (${e.provider}) ${e.title}: ${e.rawSnippet.slice(0, 180)}`)
                .join('\n')}`
            : '';

        const turnPrompt = [
          `You have been woken on the council board (head=#${session.boardSeq}).`,
          `Your brief: ${member.brief}`,
          pinnedSubset ? `\nPinned Memory (Goal / Constraints / Decisions):\n${pinnedSubset}` : '',
          memberConvDigest ? `\nYour Recent Turn Digest:\n${memberConvDigest}` : '',
          `\nRecent visible board posts:\n${recentBoard || '(none)'}`,
          evidenceSummary,
          '\nUse `recall` or `read_artifact` if you need older history or full tool outputs. Execute your assigned role now, then report concisely to the right @piece on the board.',
        ]
          .filter(Boolean)
          .join('\n');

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
            signal: options?.signal,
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
                const evId = allocateSessionEvidenceId(session);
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
            if (options?.signal?.aborted) break;
            const stepStart = Date.now();
            const response = await executeManagedGeminiCall<
              Awaited<ReturnType<typeof ai.models.generateContent>>
            >({
              model: member.model,
              session,
              agentName: member.name,
              stage: 'member_turn',
              label: `Member ${member.name} step ${step + 1}`,
              promptChars: turnPrompt.length,
              signal: options?.signal,
              extractUsage: (resp) => extractGeminiUsage(resp),
              extractCompletionChars: (resp) => (resp.text ?? '').length,
              run: (attemptSignal) =>
                ai.models.generateContent({
                  model: member.model,
                  contents,
                  config: {
                    systemInstruction: buildAgentSystemPrompt(member, session),
                    tools: [{ functionDeclarations: tools }],
                    abortSignal: attemptSignal,
                  },
                }),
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
              const toolResult = await executeMemberTool(session, member, callName, callArgs, deps);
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
                const rawArgsJson = JSON.stringify(callArgs);
                const rawResultJson = JSON.stringify(toolResult);
                const offloadedArgs = offloadLargeOutputToArtifact({
                  councilId: session.id,
                  kind: 'tool_args',
                  title: `${callName} args`,
                  content: rawArgsJson,
                  mimeType: 'application/json',
                  createdBy: member.name,
                });
                const offloadedResult = offloadLargeOutputToArtifact({
                  councilId: session.id,
                  kind: 'tool_result',
                  title: `${callName} result`,
                  content: rawResultJson,
                  mimeType: 'application/json',
                  createdBy: member.name,
                });
                appendConversation(member, {
                  role: 'tool',
                  kind: 'processing',
                  title: callName.replace(/_/g, ' '),
                  model: member.model,
                  toolName: callName,
                  toolArgs: offloadedArgs.offloaded
                    ? { artifactId: offloadedArgs.artifactId, preview: offloadedArgs.preview }
                    : callArgs,
                  toolResult: offloadedResult.offloaded
                    ? { artifactId: offloadedResult.artifactId, preview: offloadedResult.preview }
                    : toolResult,
                  durationMs: toolDur,
                  text: `${callName}(${rawArgsJson.slice(0, 120)}) → ${offloadedResult.offloaded ? `${offloadedResult.preview} [artifact:${offloadedResult.artifactId}]` : rawResultJson.slice(0, 150)}`,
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
        deps.activeTurnLocks.delete(lockKey);
        rebuildNarratorView(session);
        deps.broadcastSession(session, { immediate: true });

        const queued = deps.pendingWakeQueues.get(councilId);
        if (queued?.has(memberName)) {
          queued.delete(memberName);
          if (member.turnCount < 6 && session.status !== 'done' && !session.usageSummary?.budgetExceeded) {
            deps.scheduleMemberWake(councilId, memberName);
          }
        }
      }
    },
  );
}
