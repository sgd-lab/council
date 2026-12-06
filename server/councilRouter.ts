import type {
  ChatMessage,
  CouncilSession,
  ProviderRoutingMode,
  ResearchMode,
  SessionModelPolicy,
  ThinkingLevelOption,
} from '../src/council/types';
import { classifyChatIntent } from '../src/council/intentRouter';
import {
  buildFallbackModelCandidates,
  classifyModelError,
  quarantineModel,
} from '../src/council/modelResilience';
import { isOpenAiCompatModelId } from '../src/council/modelCapabilities';
import { getCachedModelCatalog } from './modelCatalog';
import { getGeminiClient } from './researchMesh';
import { callOpenAiCompatCompletion, isLlmProviderConfigured } from './llmProviderClient';
import { runWithModelPolicy, setActiveModelPolicy } from './coarenaFetchInterceptor';
import {
  broadcastSession,
  continueChatResearch,
  createCouncilSession,
  recordLiveActivity,
  runManualCitationAuditPass,
  startChatResearchCouncil,
  stopChatResearch,
  updateLiveActivity,
  updateReportMarkdown,
} from './councilEngine';

function nowIso(): string {
  return new Date().toISOString();
}

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

async function callResilientTextModel(params: {
  primaryModel: string;
  systemInstruction: string;
  contents: string;
  thinkingLevel?: ThinkingLevelOption;
  jsonMode?: boolean;
  maxOutputTokens?: number;
  policy?: SessionModelPolicy;
}): Promise<{ text: string; usedModel: string; thoughtText?: string; durationMs: number }> {
  const startedAt = Date.now();
  const catalog = getCachedModelCatalog().models;
  const geminiConfigured = isLlmProviderConfigured('gemini');
  const subqConfigured = isLlmProviderConfigured('subq');
  const coarenaConfigured = isLlmProviderConfigured('coarena');
  const crowllmConfigured = isLlmProviderConfigured('crowllm');

  const candidates = buildFallbackModelCandidates({
    primaryModel: params.primaryModel,
    catalog,
    policy: params.policy,
    geminiConfigured,
    subqConfigured,
    coarenaConfigured,
    crowllmConfigured,
    extraFallbacks: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'],
    maxCandidates: 6,
  });

  if (!geminiConfigured && !subqConfigured && !coarenaConfigured && !crowllmConfigured) {
    throw new Error(
      'No LLM API key is configured on the server. Add Gemini, SubQ.AI, Coarena.ai, or CrowLLM in Sources > API Vault.',
    );
  }

  if (candidates.length === 0) {
    candidates.push(params.primaryModel);
  }

  let lastErr: unknown;
  for (const candidate of candidates) {
    try {
      if (isOpenAiCompatModelId(candidate)) {
        const res = await callOpenAiCompatCompletion({
          model: candidate,
          systemInstruction: params.systemInstruction,
          contents: params.contents,
          thinkingLevel: params.thinkingLevel,
          jsonMode: params.jsonMode,
          maxOutputTokens: params.maxOutputTokens,
        });
        return {
          text: res.text,
          usedModel: res.usedModel,
          thoughtText: res.thoughtText,
          durationMs: res.durationMs,
        };
      }

      const ai = getGeminiClient();
      const resp = await ai.models.generateContent({
        model: candidate,
        contents: params.contents,
        config: {
          systemInstruction: params.systemInstruction,
          ...(params.maxOutputTokens ? { maxOutputTokens: params.maxOutputTokens } : {}),
          ...(params.jsonMode ? { responseMimeType: 'application/json' } : {}),
        },
      });
      const text = (resp.text ?? '').trim();
      if (!text) throw new Error(`Empty response from ${candidate}`);
      const parts = (
        resp as unknown as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
        }
      ).candidates?.[0]?.content?.parts;
      const thoughtText = Array.isArray(parts)
        ? parts
            .filter((p) => Boolean(p?.thought) && typeof p?.text === 'string' && p.text.trim())
            .map((p) => p.text!.trim())
            .join('\n\n')
            .trim() || undefined
        : undefined;
      return { text, usedModel: candidate, thoughtText, durationMs: Date.now() - startedAt };
    } catch (err) {
      lastErr = err;
      const classified = classifyModelError(err);
      if (classified.quarantineMs > 0) {
        quarantineModel(candidate, classified.reason, classified.quarantineMs, classified.kind);
      }
      if (!classified.retryable) throw err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('All candidate models failed.');
}

function runDirectChatAsync(
  session: CouncilSession,
  prompt: string,
  assistantMsgId: string,
  model: string,
): void {
  setTimeout(() => {
    void runWithModelPolicy(session.modelPolicy, async () => {
      try {
        const reportExcerpt = session.report.markdown.trim().slice(0, 6000);
        const evidenceSummary = session.evidence
          .slice(0, 12)
          .map((e) => `[${e.id}] ${e.title} (${e.url})`)
          .join('\n');
        const recentChat = session.chat
          .slice(-6)
          .filter((m) => m.id !== assistantMsgId)
          .map((m) => `${m.role === 'user' ? 'User' : 'Council Chair'}: ${m.text.slice(0, 400)}`)
          .join('\n');

        const systemInstruction = [
          'You are the Council Chair of /council, a multi-agent research studio.',
          'The user sent a conversational message or quick question — NOT a request to run a full deep research report.',
          'Respond naturally, clearly, and concisely. If they said hello, greet them warmly and ask what they would like to research, edit, or verify.',
          'If they asked about the current report or sources, answer directly from the provided context without rewriting the report.',
        ].join(' ');

        const contents = [
          `Active Workspace: ${session.title}`,
          reportExcerpt ? `Current Report Excerpt:\n${reportExcerpt}` : 'Current Report: (none yet)',
          evidenceSummary ? `Indexed Sources (${session.evidence.length} total):\n${evidenceSummary}` : '',
          recentChat ? `Recent Conversation:\n${recentChat}` : '',
          `User Message:\n${prompt}`,
        ]
          .filter(Boolean)
          .join('\n\n');

        const thinkAct = recordLiveActivity(session, {
          agentName: 'coordinator',
          role: 'coordinator',
          model,
          kind: 'thinking',
          status: 'running',
          title: 'Council Chair reasoning through reply',
        });
        const res = await callResilientTextModel({
          primaryModel: model,
          systemInstruction,
          contents,
          thinkingLevel: session.defaultThinkingLevel,
          maxOutputTokens: 1600,
          policy: session.modelPolicy,
        });
        updateLiveActivity(session, thinkAct.id, {
          status: 'done',
          model: res.usedModel,
          title: 'Replied to workspace message',
          thoughtText: res.thoughtText,
          durationMs: res.durationMs,
        });

        const target = session.chat.find((m) => m.id === assistantMsgId);
        if (target) {
          target.text = res.text;
          target.model = res.usedModel;
          target.stage = 'done';
        }
        session.orchestrationStage = 'done';
        session.status = 'done';
        session.updatedAt = nowIso();
        broadcastSession(session, { immediate: true });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const target = session.chat.find((m) => m.id === assistantMsgId);
        if (target) {
          target.text = `Unable to reply right now: ${msg}`;
          target.stage = 'error';
        }
        session.orchestrationStage = 'error';
        session.updatedAt = nowIso();
        broadcastSession(session, { immediate: true });
      }
    });
  }, 10);
}

function runSurgicalEditAsync(
  session: CouncilSession,
  prompt: string,
  assistantMsgId: string,
  model: string,
): void {
  setTimeout(() => {
    void runWithModelPolicy(session.modelPolicy, async () => {
      try {
        const evidenceRef = session.evidence
          .slice(0, 20)
          .map((e) => `[${e.id}] ${e.title} — ${e.rawSnippet.slice(0, 180)}`)
          .join('\n');

        const systemInstruction = [
          'You are the Chief Editor of /council. Apply ONLY the exact edit requested by the user to the existing Markdown report.',
          'Keep all untouched sections, formatting, visual blocks, and [ev-N] citations intact.',
          'Return JSON with two string keys: "summary" (1-2 concise sentences explaining what changed) and "markdown" (the complete updated Markdown report).',
        ].join(' ');

        const res = await callResilientTextModel({
          primaryModel: model,
          systemInstruction,
          contents: [
            `User Edit Instruction:\n${prompt}`,
            `Available Evidence:\n${evidenceRef || '(none)'}`,
            `Current Report Markdown:\n${session.report.markdown}`,
          ].join('\n\n'),
          jsonMode: true,
          maxOutputTokens: 12000,
          policy: session.modelPolicy,
        });

        let summary = 'Updated the report document as requested.';
        let updatedMd = '';
        try {
          const cleaned = res.text.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim();
          const parsed = JSON.parse(cleaned) as { summary?: string; markdown?: string };
          if (parsed.summary?.trim()) summary = parsed.summary.trim();
          if (parsed.markdown && parsed.markdown.trim().length > 20) updatedMd = parsed.markdown.trim();
        } catch {
          if (res.text.trim().length > 40) updatedMd = res.text.trim();
        }

        if (updatedMd) {
          updateReportMarkdown(session, updatedMd);
        }

        const target = session.chat.find((m) => m.id === assistantMsgId);
        if (target) {
          target.text = summary;
          target.model = res.usedModel;
          target.reportUpdated = Boolean(updatedMd);
          target.stage = 'done';
        }
        session.orchestrationStage = 'done';
        session.status = 'done';
        session.updatedAt = nowIso();
        broadcastSession(session, { immediate: true });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const target = session.chat.find((m) => m.id === assistantMsgId);
        if (target) {
          target.text = `Report edit failed: ${msg}`;
          target.stage = 'error';
        }
        session.orchestrationStage = 'error';
        session.updatedAt = nowIso();
        broadcastSession(session, { immediate: true });
      }
    });
  }, 10);
}

function runTargetedVerificationAsync(
  session: CouncilSession,
  prompt: string,
  assistantMsgId: string,
  model: string,
): void {
  setTimeout(() => {
    void runWithModelPolicy(session.modelPolicy, async () => {
      try {
        const auditSummary = await runManualCitationAuditPass(session);
        const evidenceLines = session.evidence
          .slice(0, 25)
          .map((e) => `[${e.id}] ${e.title} (${e.url}) — ${e.rawSnippet.slice(0, 220)}`)
          .join('\n');

        const res = await callResilientTextModel({
          primaryModel: model,
          systemInstruction:
            'You are the Citation Auditor for /council. Verify the specific claims or citations requested by the user using the indexed evidence. Be concise and cite [ev-N] IDs.',
          contents: [
            `Verification Request: ${prompt}`,
            `Citation Audit: checked ${auditSummary.checkedCount}, verified ${auditSummary.verifiedCount}, flagged ${auditSummary.flaggedCount}.`,
            `Report Excerpt:\n${session.report.markdown.slice(0, 5000)}`,
            `Indexed Evidence:\n${evidenceLines}`,
          ].join('\n\n'),
          maxOutputTokens: 1600,
          policy: session.modelPolicy,
        });

        const target = session.chat.find((m) => m.id === assistantMsgId);
        if (target) {
          target.text = res.text;
          target.model = res.usedModel;
          target.stage = 'done';
        }
        session.orchestrationStage = 'done';
        session.status = 'done';
        session.updatedAt = nowIso();
        broadcastSession(session, { immediate: true });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const target = session.chat.find((m) => m.id === assistantMsgId);
        if (target) {
          target.text = `Verification failed: ${msg}`;
          target.stage = 'error';
        }
        session.orchestrationStage = 'error';
        session.updatedAt = nowIso();
        broadcastSession(session, { immediate: true });
      }
    });
  }, 10);
}

export function routedStartChatResearch(params: {
  prompt: string;
  model?: string;
  thinkingLevel?: ThinkingLevelOption;
  providerMode?: ProviderRoutingMode;
  researchMode?: ResearchMode;
}): CouncilSession {
  const prompt = params.prompt.trim();
  const catalog = getCachedModelCatalog().models;
  const routed = classifyChatIntent({
    prompt,
    hasExistingReport: false,
    hasExistingEvidence: false,
    lastRunStoppedWithError: false,
    isNewSession: true,
    catalog,
  });

  setActiveModelPolicy(routed.extractedPolicy);

  const requestedModel = params.model || 'gemini-4-hydrogen';
  const compliantCandidates = buildFallbackModelCandidates({
    primaryModel: requestedModel,
    catalog,
    policy: routed.extractedPolicy,
    geminiConfigured: isLlmProviderConfigured('gemini'),
    subqConfigured: isLlmProviderConfigured('subq'),
    coarenaConfigured: isLlmProviderConfigured('coarena'),
    crowllmConfigured: isLlmProviderConfigured('crowllm'),
    extraFallbacks: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
    maxCandidates: 4,
  });
  const effectiveModel = compliantCandidates[0] ?? requestedModel;

  if (routed.intent === 'chat') {
    const selectedModel = effectiveModel;
    const session = createCouncilSession({
      title: 'New Council Chat',
      researchBrief: prompt,
      model: selectedModel,
      thinkingLevel: params.thinkingLevel,
      autoRun: false,
      skipPresetWorkers: true,
    });
    session.researchMode = params.researchMode ?? 'fast';
    if (routed.extractedPolicy) {
      session.modelPolicy = routed.extractedPolicy;
    }

    const ts = nowIso();
    const userMsg: ChatMessage = {
      id: uid('chat'),
      role: 'user',
      text: prompt,
      timestamp: ts,
      model: selectedModel,
      thinkingLevel: params.thinkingLevel,
      researchMode: session.researchMode,
    };
    const assistantMsg: ChatMessage = {
      id: uid('chat'),
      role: 'assistant',
      text: 'Council Chair is replying...',
      timestamp: ts,
      model: selectedModel,
      thinkingLevel: params.thinkingLevel,
      researchMode: session.researchMode,
      stage: 'planning',
    };
    session.chat.push(userMsg, assistantMsg);
    session.orchestrationStage = 'planning';
    broadcastSession(session, { immediate: true });
    runDirectChatAsync(session, prompt, assistantMsg.id, selectedModel);
    return session;
  }

  const session = startChatResearchCouncil({
    ...params,
    model: effectiveModel,
    modelPolicy: routed.extractedPolicy,
  });
  return session;
}

export function routedContinueChatResearch(
  session: CouncilSession,
  params: {
    prompt: string;
    model?: string;
    thinkingLevel?: ThinkingLevelOption;
    providerMode?: ProviderRoutingMode;
    researchMode?: ResearchMode;
  },
): CouncilSession {
  const prompt = params.prompt.trim();
  const catalog = getCachedModelCatalog().models;
  const lastAssistant = [...session.chat].reverse().find((m) => m.role === 'assistant');
  const lastRunStoppedWithError =
    session.orchestrationStage === 'error' ||
    lastAssistant?.stage === 'error' ||
    Boolean(session.lastFailedPrompt);
  const hasExistingReport = session.report.markdown.trim().length > 80;
  const hasExistingEvidence = session.evidence.length > 0;

  const routed = classifyChatIntent({
    prompt,
    hasExistingReport,
    hasExistingEvidence,
    lastRunStoppedWithError,
    isNewSession: false,
    catalog,
  });

  if (routed.extractedPolicy) {
    session.modelPolicy = {
      ...(session.modelPolicy ?? {}),
      ...routed.extractedPolicy,
    };
    setActiveModelPolicy(session.modelPolicy);
  } else {
    setActiveModelPolicy(session.modelPolicy);
  }

  const requestedModel = params.model || session.defaultModel;
  const compliantCandidates = buildFallbackModelCandidates({
    primaryModel: requestedModel,
    catalog,
    policy: session.modelPolicy,
    geminiConfigured: isLlmProviderConfigured('gemini'),
    subqConfigured: isLlmProviderConfigured('subq'),
    coarenaConfigured: isLlmProviderConfigured('coarena'),
    crowllmConfigured: isLlmProviderConfigured('crowllm'),
    extraFallbacks: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
    maxCandidates: 4,
  });
  const effectiveModel = compliantCandidates[0] ?? requestedModel;

  if (
    routed.intent === 'chat' ||
    routed.intent === 'edit_report' ||
    routed.intent === 'verify_or_audit'
  ) {
    stopChatResearch(session);
    const ts = nowIso();
    const userMsg: ChatMessage = {
      id: uid('chat'),
      role: 'user',
      text: prompt,
      timestamp: ts,
      model: effectiveModel,
      thinkingLevel: params.thinkingLevel ?? session.defaultThinkingLevel,
      researchMode: params.researchMode ?? session.researchMode,
    };
    const statusText =
      routed.intent === 'edit_report'
        ? 'Chief Editor is applying your surgical edit to the report...'
        : routed.intent === 'verify_or_audit'
          ? 'Citation Auditor is verifying your claims against indexed evidence...'
          : 'Council Chair is replying...';
    const assistantMsg: ChatMessage = {
      id: uid('chat'),
      role: 'assistant',
      text: statusText,
      timestamp: ts,
      model: effectiveModel,
      thinkingLevel: params.thinkingLevel ?? session.defaultThinkingLevel,
      researchMode: params.researchMode ?? session.researchMode,
      stage: 'planning',
    };
    session.chat.push(userMsg, assistantMsg);
    session.status = 'active';
    session.orchestrationStage = 'planning';
    broadcastSession(session, { immediate: true });

    if (routed.intent === 'edit_report') {
      runSurgicalEditAsync(session, prompt, assistantMsg.id, effectiveModel);
    } else if (routed.intent === 'verify_or_audit') {
      runTargetedVerificationAsync(session, prompt, assistantMsg.id, effectiveModel);
    } else {
      runDirectChatAsync(session, prompt, assistantMsg.id, effectiveModel);
    }
    return session;
  }

  if (routed.intent === 'resume_or_configure') {
    const resumeTopic = session.lastFailedPrompt || session.researchBrief;
    session.lastFailedPrompt = undefined;
    const subAllowed = session.modelPolicy?.subAgentAllowedModelIds;
    if (subAllowed && subAllowed.length > 0) {
      session.members.forEach((m, idx) => {
        if (m.state !== 'killed' && m.role !== 'coordinator') {
          m.model = subAllowed[idx % subAllowed.length];
        }
      });
    } else if (compliantCandidates.length > 0) {
      session.members.forEach((m, idx) => {
        if (m.state !== 'killed') {
          m.model = compliantCandidates[idx % compliantCandidates.length];
        }
      });
    }
    return continueChatResearch(session, {
      ...params,
      prompt: resumeTopic,
      model: effectiveModel,
    });
  }

  return continueChatResearch(session, {
    ...params,
    model: effectiveModel,
  });
}
