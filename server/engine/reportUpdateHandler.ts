import type {
  ChatMessage,
  CitationCheck,
  CouncilSession,
  EvidenceRecord,
  ModelCatalogEntry,
  RoutingTaskKind,
  ThinkingLevelOption,
} from '../../src/council/types';
import { countMarkdownWords } from '../../src/council/protocol';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import {
  normalizeLeakedVisualBlocks,
  sanitizeChatOutput,
  sanitizeReportMarkdown,
} from '../../src/council/outputSanitizer';
import { buildVisualPlannerPrompt } from '../../src/features/visuals/plannerPrompt';
import { repairAndNormalizeVisualSpec } from '../../src/council/visualIntelligence';
import {
  getSameProviderChatFallbackModels,
  isKnownNonChatModelId,
} from '../llmProviderClient';
import { saveReportRevisionSnapshot } from '../revisionsDb';
import {
  allocateSessionEvidenceId,
  hasCouncilSessionInDb,
  upsertResearchLedgerEntry,
} from '../chatsDb';
import { executeResearchSearch } from '../researchMesh';
import { getCachedModelCatalog } from '../modelCatalog';
import { resolveTaskModel } from './costQualityRouter';
import { nowIso, uid } from './engineUtils';
import { loadReviewerFeedbackPromptBlock } from './claimProvenance';
import { assembleChatContext } from './contextAssembler';
import {
  createPartialTextFlusher,
  PartialStreamError,
  type StreamTokenDeltaEvent,
} from './streamingHelper';
import {
  callGeminiWithThinkingFallback,
  type ModelGenerationParams,
  type ModelGenerationResult,
} from './modelGateway';
import {
  rebuildNarratorView,
  recordLiveActivity,
  updateLiveActivity,
} from './narratorAndActivity';
import {
  buildSubAgentRoster,
  parseSubAgentDirective,
  type PlannedSubAgent,
} from './swarmAllocation';
import { executeBoundedWaves } from './waveExecutor';
import type {
  ChatMessageRoutingMeta,
  ClassifiedChatIntent,
  ReportEditSubKind,
} from './chatIntentRouter';

export type ChatMessageWithRoutingMeta = ChatMessage & {
  routingMeta?: ChatMessageRoutingMeta;
  chatMode?: string;
};

export interface ReportUpdateDeps {
  broadcastSession: (session: CouncilSession, options?: { immediate?: boolean }) => void;
  callModel?: (params: ModelGenerationParams) => Promise<ModelGenerationResult>;
  runScoutSearch?: (params: {
    query: string;
    agent: PlannedSubAgent;
    signal: AbortSignal;
  }) => Promise<Array<{ title: string; url: string; snippet: string; provider?: string }>>;
  getModelCatalog?: () => ModelCatalogEntry[];
  saveRevisionSnapshot?: typeof saveReportRevisionSnapshot;
  runId?: string;
  isActiveRun?: () => boolean;
  emitTokenDelta?: (event: StreamTokenDeltaEvent) => void;
}

export interface HandleChatQaParams {
  session: CouncilSession;
  prompt: string;
  assistantMsgId: string;
  model: string;
  thinkingLevel: ThinkingLevelOption;
  classification: ClassifiedChatIntent;
  signal: AbortSignal;
  deps: ReportUpdateDeps;
}

export interface HandleReportEditParams {
  session: CouncilSession;
  prompt: string;
  assistantMsgId: string;
  model: string;
  thinkingLevel: ThinkingLevelOption;
  classification: ClassifiedChatIntent;
  signal: AbortSignal;
  deps: ReportUpdateDeps;
}

export interface HandleTargetedResearchParams {
  session: CouncilSession;
  prompt: string;
  assistantMsgId: string;
  model: string;
  thinkingLevel: ThinkingLevelOption;
  classification: ClassifiedChatIntent;
  signal: AbortSignal;
  deps: ReportUpdateDeps;
}

export interface ParsedMarkdownSection {
  headingLine: string;
  headingText: string;
  body: string;
}

export interface SurgicalUpdateResult {
  markdown: string;
  updatedSectionHeading?: string;
  matchedExistingSection: boolean;
}

export interface ValidatedVisualResult {
  block: string;
  visualKind: string;
  valid: boolean;
  error?: string;
}

export function attachRoutingMeta(
  msg: ChatMessage | undefined,
  meta: ChatMessageRoutingMeta,
): void {
  if (!msg) return;
  msg.reportUpdated = meta.updatedReport;
  (msg as ChatMessageWithRoutingMeta).routingMeta = meta;
}

export function parseMarkdownH2Sections(markdown: string): {
  preamble: string;
  sections: ParsedMarkdownSection[];
} {
  const lines = markdown.split('\n');
  const preambleLines: string[] = [];
  const sections: ParsedMarkdownSection[] = [];
  let current: ParsedMarkdownSection | null = null;
  let inFence = false;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
    }
    if (!inFence && /^##\s+/.test(line)) {
      if (current) {
        current.body = current.body.trimEnd();
        sections.push(current);
      }
      current = {
        headingLine: line.trimEnd(),
        headingText: line.replace(/^##\s+/, '').trim(),
        body: '',
      };
    } else if (current) {
      current.body += (current.body ? '\n' : '') + line;
    } else {
      preambleLines.push(line);
    }
  }
  if (current) {
    current.body = current.body.trimEnd();
    sections.push(current);
  }
  return {
    preamble: preambleLines.join('\n').trimEnd(),
    sections,
  };
}

function findMatchingSectionIndex(
  sections: ParsedMarkdownSection[],
  targetSectionHint?: string,
): number {
  if (!targetSectionHint || sections.length === 0) return -1;
  const hint = targetSectionHint.trim().toLowerCase();

  const numMatch = hint.match(/(?:section|chapter|part)\s+(\d+)/i);
  if (numMatch?.[1]) {
    const num = Number.parseInt(numMatch[1], 10);
    const byPrefix = sections.findIndex((s) => {
      const m = s.headingText.match(/^0*(\d+)[.):\s-]/);
      return m ? Number.parseInt(m[1], 10) === num : false;
    });
    if (byPrefix >= 0) return byPrefix;
    if (num >= 1 && num <= sections.length) {
      return num - 1;
    }
  }

  const exactIdx = sections.findIndex((s) => s.headingText.toLowerCase() === hint);
  if (exactIdx >= 0) return exactIdx;

  const partialIdx = sections.findIndex(
    (s) => s.headingText.toLowerCase().includes(hint) || hint.includes(s.headingText.toLowerCase()),
  );
  if (partialIdx >= 0) return partialIdx;

  // Also check H3 subheadings inside each H2 section
  const subIdx = sections.findIndex((s) =>
    s.body
      .split('\n')
      .some((line) => /^###\s+/.test(line) && line.replace(/^###\s+/, '').toLowerCase().includes(hint)),
  );
  if (subIdx >= 0) return subIdx;

  return -1;
}

const SECTION_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'into', 'about', 'section', 'chapter',
  'part', 'report', 'edit', 'update', 'add', 'insert', 'create', 'make', 'generate', 'chart',
  'graph', 'visual', 'visualization', 'diagram', 'table', 'figure', 'image', 'please', 'more',
]);

function tokenizeHeadingText(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !SECTION_STOPWORDS.has(w));
}

function findSectionIndexFromPrompt(
  sections: ParsedMarkdownSection[],
  prompt: string,
): number {
  if (sections.length === 0) return -1;
  const promptLower = prompt.toLowerCase();
  const promptTokens = new Set(tokenizeHeadingText(prompt));
  if (promptTokens.size === 0) return -1;

  let bestIdx = -1;
  let bestScore = 0;

  for (let i = 0; i < sections.length; i += 1) {
    const sec = sections[i];
    const cleanHeading = sec.headingText.replace(/^\d+[.):\s-]+/, '').trim();
    if (cleanHeading.length >= 4 && promptLower.includes(cleanHeading.toLowerCase())) {
      return i;
    }
    const headingTokens = tokenizeHeadingText(cleanHeading);
    let score = 0;
    for (const tok of headingTokens) {
      if (promptTokens.has(tok)) score += 2;
    }
    // Check H3 subheadings inside this section
    for (const line of sec.body.split('\n')) {
      if (/^###\s+/.test(line)) {
        const subClean = line.replace(/^###\s+/, '').trim();
        if (subClean.length >= 4 && promptLower.includes(subClean.toLowerCase())) {
          return i;
        }
        for (const tok of tokenizeHeadingText(subClean)) {
          if (promptTokens.has(tok)) score += 1.5;
        }
      }
    }
    if (score > bestScore && score >= 2) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function findReferencesSectionIndex(sections: ParsedMarkdownSection[]): number {
  return sections.findIndex((s) =>
    /^(?:\d+[.)]\s*)?(?:references|sources|bibliography|works\s+cited|evidence\s+ledger)\b/i.test(
      s.headingText.trim(),
    ),
  );
}

function serializeMarkdownSections(
  preamble: string,
  sections: ParsedMarkdownSection[],
): string {
  const parts: string[] = [];
  if (preamble.trim()) {
    parts.push(preamble.trimEnd());
  }
  for (const sec of sections) {
    const chunk = sec.body.trim()
      ? `${sec.headingLine}\n\n${sec.body.trim()}`
      : sec.headingLine;
    parts.push(chunk);
  }
  return parts.join('\n\n').trim() + '\n';
}

export function applySurgicalSectionUpdate(
  existingMarkdown: string,
  targetSectionHint: string | undefined,
  replacementBlock: string,
  mode: 'replace_section' | 'insert_visual' | 'append_block',
): SurgicalUpdateResult {
  const cleanBlock = replacementBlock.trim();
  if (!cleanBlock) {
    return {
      markdown: existingMarkdown,
      matchedExistingSection: false,
    };
  }

  const { preamble, sections } = parseMarkdownH2Sections(existingMarkdown);
  const matchedIdx = findMatchingSectionIndex(sections, targetSectionHint);

  if (mode === 'replace_section' && matchedIdx >= 0) {
    const target = sections[matchedIdx];
    const hasHeading = /^##\s+/m.test(cleanBlock);
    if (hasHeading) {
      const parsedReplacement = parseMarkdownH2Sections(cleanBlock);
      if (parsedReplacement.sections.length > 0) {
        sections.splice(matchedIdx, 1, ...parsedReplacement.sections);
      } else {
        sections[matchedIdx] = {
          headingLine: target.headingLine,
          headingText: target.headingText,
          body: cleanBlock,
        };
      }
    } else {
      sections[matchedIdx] = {
        headingLine: target.headingLine,
        headingText: target.headingText,
        body: cleanBlock,
      };
    }
    return {
      markdown: serializeMarkdownSections(preamble, sections),
      updatedSectionHeading: sections[matchedIdx].headingText,
      matchedExistingSection: true,
    };
  }

  if (mode === 'insert_visual') {
    if (matchedIdx >= 0) {
      const target = sections[matchedIdx];
      sections[matchedIdx] = {
        ...target,
        body: target.body.trim() ? `${target.body.trim()}\n\n${cleanBlock}` : cleanBlock,
      };
      return {
        markdown: serializeMarkdownSections(preamble, sections),
        updatedSectionHeading: target.headingText,
        matchedExistingSection: true,
      };
    }
    const refIdx = findReferencesSectionIndex(sections);
    if (refIdx > 0) {
      const prev = sections[refIdx - 1];
      sections[refIdx - 1] = {
        ...prev,
        body: prev.body.trim() ? `${prev.body.trim()}\n\n${cleanBlock}` : cleanBlock,
      };
      return {
        markdown: serializeMarkdownSections(preamble, sections),
        updatedSectionHeading: prev.headingText,
        matchedExistingSection: false,
      };
    }
    if (sections.length > 0) {
      const last = sections[sections.length - 1];
      sections[sections.length - 1] = {
        ...last,
        body: last.body.trim() ? `${last.body.trim()}\n\n${cleanBlock}` : cleanBlock,
      };
      return {
        markdown: serializeMarkdownSections(preamble, sections),
        updatedSectionHeading: last.headingText,
        matchedExistingSection: false,
      };
    }
    const combined = preamble.trim() ? `${preamble.trim()}\n\n${cleanBlock}\n` : `${cleanBlock}\n`;
    return {
      markdown: combined,
      matchedExistingSection: false,
    };
  }

  const parsedNew = parseMarkdownH2Sections(cleanBlock);
  const refIdx = findReferencesSectionIndex(sections);
  const newSection: ParsedMarkdownSection =
    parsedNew.sections.length > 0
      ? parsedNew.sections[0]
      : {
          headingLine: `## ${String(sections.length + 1).padStart(2, '0')}. Additional Analysis`,
          headingText: `${String(sections.length + 1).padStart(2, '0')}. Additional Analysis`,
          body: cleanBlock,
        };

  if (refIdx >= 0) {
    sections.splice(refIdx, 0, newSection);
  } else {
    sections.push(newSection);
  }

  return {
    markdown: serializeMarkdownSections(preamble, sections),
    updatedSectionHeading: newSection.headingText,
    matchedExistingSection: false,
  };
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export function validateAndNormalizeVisualBlock(
  rawOutput: string,
  editSubKind?: ReportEditSubKind,
  evidenceIds: string[] = [],
  provenanceContext?: { evidence?: EvidenceRecord[]; matrix?: CouncilSession['extractionMatrix'] },
): ValidatedVisualResult {
  const trimmed = rawOutput.trim();
  const validIdSet = new Set(evidenceIds);

  const tryRepairVisualJson = (rawJson: string): ValidatedVisualResult | null => {
    let inputJson = rawJson;
    const parsed = tryParseJsonObject(rawJson);
    const hasSourceIds = Array.isArray(parsed?.sourceIds);
    const hasSourcesAlias = Array.isArray(parsed?.sources);
    if (parsed && !hasSourceIds && !hasSourcesAlias) {
      inputJson = JSON.stringify({ ...parsed, sourceIds: [] });
    }
    const repaired = repairAndNormalizeVisualSpec(inputJson, validIdSet, provenanceContext);
    if (repaired.spec) {
      const specObj = repaired.spec as Record<string, unknown>;
      if (!Array.isArray(specObj.sourceIds) || specObj.sourceIds.length === 0) {
        specObj.sourceIds = [];
        const existingProv =
          specObj.provenance && typeof specObj.provenance === 'object'
            ? (specObj.provenance as Record<string, unknown>)
            : {};
        specObj.provenance = {
          ...existingProv,
          status: 'illustrative_unverified',
          verifiedNumericMatches:
            typeof existingProv.verifiedNumericMatches === 'number'
              ? existingProv.verifiedNumericMatches
              : 0,
          totalNumericPoints:
            typeof existingProv.totalNumericPoints === 'number'
              ? existingProv.totalNumericPoints
              : 0,
        };
      }
      return {
        block: `\`\`\`council-visual\n${JSON.stringify(specObj, null, 2)}\n\`\`\``,
        visualKind: repaired.spec.kind,
        valid: true,
      };
    }
    return null;
  };

  const visualFence = trimmed.match(/```council-visual\s*\n([\s\S]*?)```/i);
  if (visualFence?.[1]) {
    const res = tryRepairVisualJson(visualFence[1].trim());
    if (res) return res;
  }

  const figureFence = trimmed.match(/```council-figure\s*\n([\s\S]*?)```/i);
  if (figureFence?.[1]) {
    const parsed = tryParseJsonObject(figureFence[1].trim());
    const imageUrl = typeof parsed?.imageUrl === 'string' ? parsed.imageUrl.trim() : '';
    const caption = typeof parsed?.caption === 'string' ? parsed.caption.trim() : '';
    if (/^https?:\/\//i.test(imageUrl) && caption.length >= 4) {
      return {
        block: `\`\`\`council-figure\n${JSON.stringify(parsed, null, 2)}\n\`\`\``,
        visualKind: 'council-figure',
        valid: true,
      };
    }
  }

  const jsonFence = trimmed.match(/```json\s*\n([\s\S]*?)```/i);
  const rawJsonCandidate = jsonFence?.[1]?.trim() ?? (trimmed.startsWith('{') && trimmed.endsWith('}') ? trimmed : '');
  if (rawJsonCandidate) {
    const res = tryRepairVisualJson(rawJsonCandidate);
    if (res) return res;
  }

  const mdImage = trimmed.match(/!\[[^\]]*\]\(https?:\/\/[^\s)]+\)/);
  if (mdImage) {
    return {
      block: trimmed,
      visualKind: 'image',
      valid: true,
    };
  }

  if (/^\|.+\|\s*\n\|[\s:|-]+\|/m.test(trimmed)) {
    return {
      block: trimmed,
      visualKind: 'table',
      valid: true,
    };
  }

  if (editSubKind === 'diagram') {
    return {
      block: '',
      visualKind: 'reactflow',
      valid: false,
      error: 'Diagram specification failed schema validation; refusing to substitute a generic fallback diagram.',
    };
  }

  return {
    block: trimmed,
    visualKind: editSubKind ?? 'section_edit',
    valid: trimmed.length > 0 && !/```mermaid/i.test(trimmed),
  };
}

function buildEvidenceDigest(evidence: EvidenceRecord[], maxItems = 18): string {
  return evidence
    .slice(0, maxItems)
    .map((e) => `[${e.id}] ${e.title} (${e.url}) — ${e.rawSnippet.slice(0, 260)}`)
    .join('\n');
}

function resolveEffectiveChatModel(model: string, session: CouncilSession): string {
  const requested = String(model ?? '').trim();
  const sessionModel = String(session.defaultModel ?? '').trim();
  if (requested && !isKnownNonChatModelId(requested)) {
    return requested;
  }
  if (sessionModel && !isKnownNonChatModelId(sessionModel)) {
    return sessionModel;
  }
  const candidate = requested || sessionModel;
  if (candidate) {
    const provider = getProviderFromModelId(candidate);
    const fallbacks = getSameProviderChatFallbackModels(provider, candidate);
    if (fallbacks.length > 0) {
      return `${provider}:${fallbacks[0]}`;
    }
  }
  return requested || sessionModel;
}

function isVisualLeakRepairPrompt(prompt: string): boolean {
  if (/council-visual/i.test(prompt)) return true;
  return (
    /\b(?:fix|repair|broken|leaked|raw|unrendered|malformed)\b/i.test(prompt) &&
    /\b(?:visual|chart|graph|diagram|echarts|reactflow|markmap|json|figure)\b/i.test(prompt)
  );
}

function resolveRoutedChatModel(
  task: RoutingTaskKind,
  requestedModel: string,
  session: CouncilSession,
  deps: ReportUpdateDeps,
  isExplicitOverride = false,
): string {
  const base = resolveEffectiveChatModel(requestedModel, session);
  if (isExplicitOverride) return base;
  const catalog = deps.getModelCatalog ? deps.getModelCatalog() : getCachedModelCatalog().models;
  if (!Array.isArray(catalog) || catalog.length === 0) return base;
  const routed = resolveTaskModel({
    task,
    requestedModel: base,
    session,
    catalog,
    isExplicitOverride,
  });
  return routed.model || base;
}

export async function handleChatQa(params: HandleChatQaParams): Promise<ChatMessageRoutingMeta> {
  const { session, prompt, assistantMsgId, model, thinkingLevel, signal, deps } = params;
  const effectiveModel = resolveRoutedChatModel(
    'chat',
    model,
    session,
    deps,
    Boolean(params.classification?.requestedPinnedModel),
  );
  const callModel = deps.callModel ?? callGeminiWithThinkingFallback;
  const isRunOwner = () => (deps.isActiveRun ? deps.isActiveRun() : true);
  const runId = deps.runId ?? uid('run');
  const assistantMsg = session.chat.find((m) => m.id === assistantMsgId);
  const meta: ChatMessageRoutingMeta = {
    intent: 'chat_qa',
    updatedReport: false,
    subAgentsUsed: 0,
    partsCompleted: 0,
  };

  if (signal.aborted || !isRunOwner()) return meta;

  const flusher = createPartialTextFlusher({
    councilId: session.id,
    messageId: assistantMsgId,
    runId,
    isActive: () => isRunOwner(),
    onEmitDelta: deps.emitTokenDelta,
    onLocalUpdate: (partialText, status) => {
      if (assistantMsg && isRunOwner()) {
        assistantMsg.partialText = partialText;
        if (status) assistantMsg.status = status;
        assistantMsg.updatedAt = nowIso();
      }
    },
  });

  const act = recordLiveActivity(session, {
    agentName: 'coordinator',
    role: 'coordinator',
    model: effectiveModel,
    kind: 'thinking',
    status: 'running',
    title: 'Answering conversationally in left chat',
    detail: prompt.slice(0, 140),
  });
  deps.broadcastSession(session, { immediate: true });

  const reviewerFeedbackBlock = loadReviewerFeedbackPromptBlock(session.id);
  const systemInstruction = [
    'You are the Council Chair replying concisely and accurately in the left conversational chat pane.',
    'Answer the user directly using the existing report, indexed evidence, pinned memory, compacted history, and conversation history when relevant.',
    'Cite evidence IDs like [ev-1] when referencing facts from the evidence ledger.',
    'Do NOT rewrite the entire report in chat unless asked; give a crisp, helpful conversational answer.',
    ...(reviewerFeedbackBlock ? [reviewerFeedbackBlock] : []),
  ].join(' ');

  try {
    const assembled = await assembleChatContext({
      session,
      prompt,
      model: effectiveModel,
      systemInstruction,
      excludeMsgId: assistantMsgId,
      requestedMaxOutputTokens: 2048,
      includeReportAndEvidence: true,
      includeAutoRecall: true,
      autoCompact: true,
      callModelForCompaction: deps.callModel,
      signal,
    });

    if (signal.aborted || !isRunOwner()) {
      flusher.dispose();
      return meta;
    }

    const result = await callModel({
      model: effectiveModel,
      thinkingLevel,
      systemInstruction: assembled.systemInstruction,
      cachedPrefix: assembled.cachedPrefix,
      messages: assembled.messages,
      contents: assembled.contents,
      maxOutputTokens: 2048,
      signal,
      agentName: 'coordinator',
      stage: 'chat_qa',
      onDelta: (delta, offset) => {
        if (!signal.aborted) {
          flusher.appendDelta(delta, offset);
        }
      },
      onContextOverflow: async () => {
        const tighter = await assembleChatContext({
          session,
          prompt,
          model: effectiveModel,
          systemInstruction,
          excludeMsgId: assistantMsgId,
          requestedMaxOutputTokens: 2048,
          targetRatioOverride: 0.55,
          minVerbatimTailTurns: 2,
          includeReportAndEvidence: true,
          includeAutoRecall: false,
          autoCompact: true,
          forceCompact: true,
          callModelForCompaction: deps.callModel,
          signal,
        });
        return {
          contents: tighter.contents,
          messages: tighter.messages,
          systemInstruction: tighter.systemInstruction,
          cachedPrefix: tighter.cachedPrefix,
        };
      },
    });

    if (signal.aborted || !isRunOwner()) {
      if (isRunOwner()) {
        const partial = flusher.getText();
        flusher.flush({
          status: partial ? 'partial' : 'stopped',
          stage: 'stopped',
          force: true,
        });
      }
      flusher.dispose();
      return meta;
    }

    const cleanReply = sanitizeChatOutput(result.text.trim());
    flusher.flush({
      status: 'complete',
      stage: 'done',
      text: cleanReply,
      errorMessage: null,
      force: true,
    });
    flusher.dispose();
    if (assistantMsg) {
      assistantMsg.text = cleanReply;
      assistantMsg.partialText = cleanReply;
      assistantMsg.status = 'complete';
      assistantMsg.model = result.usedModel;
      assistantMsg.stage = 'done';
      assistantMsg.updatedAt = nowIso();
      attachRoutingMeta(assistantMsg, meta);
    }
    updateLiveActivity(session, act.id, {
      status: 'done',
      model: result.usedModel,
      title: 'Replied in chat (report untouched)',
      durationMs: result.durationMs,
    });
    session.orchestrationStage = 'done';
    session.updatedAt = nowIso();
    rebuildNarratorView(session);
    deps.broadcastSession(session, { immediate: true });
    return meta;
  } catch (err) {
    const partial =
      err instanceof PartialStreamError && err.partialText
        ? err.partialText
        : flusher.getText();
    // Strict run-ownership guard (C-01): superseded runs MUST NOT touch session state.
    if (!isRunOwner()) {
      flusher.dispose();
      return meta;
    }
    if (signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
      flusher.flush({
        status: partial ? 'partial' : 'stopped',
        stage: 'stopped',
        errorMessage: 'Aborted mid-generation.',
        force: true,
      });
      flusher.dispose();
      if (assistantMsg) {
        assistantMsg.status = partial ? 'partial' : 'stopped';
        assistantMsg.partialText = partial;
        assistantMsg.stage = 'stopped';
        assistantMsg.text = partial
          ? sanitizeChatOutput(partial)
          : 'Reply stopped before output completed.';
        assistantMsg.updatedAt = nowIso();
        attachRoutingMeta(assistantMsg, meta);
      }
      updateLiveActivity(session, act.id, {
        status: 'error',
        title: 'Conversational reply stopped',
      });
      session.orchestrationStage = 'stopped';
      session.updatedAt = nowIso();
      rebuildNarratorView(session);
      deps.broadcastSession(session, { immediate: true });
      return meta;
    }

    const errMsg = err instanceof Error ? err.message : 'Unable to generate conversational reply.';
    const finalStatus = partial ? 'partial' : 'error';
    const displayErr = sanitizeChatOutput(
      partial ? `${partial}\n\n*(Stream interrupted: ${errMsg})*` : `Unable to reply right now: ${errMsg}`,
    );
    flusher.flush({
      status: finalStatus,
      stage: 'error',
      text: displayErr,
      errorMessage: errMsg,
      force: true,
    });
    flusher.dispose();
    if (assistantMsg) {
      assistantMsg.text = displayErr;
      assistantMsg.partialText = partial;
      assistantMsg.status = finalStatus;
      assistantMsg.errorMessage = errMsg;
      assistantMsg.stage = 'error';
      assistantMsg.updatedAt = nowIso();
      attachRoutingMeta(assistantMsg, meta);
    }
    updateLiveActivity(session, act.id, {
      status: 'error',
      title: 'Conversational reply failed',
      detail: errMsg,
    });
    session.orchestrationStage = 'error';
    session.updatedAt = nowIso();
    rebuildNarratorView(session);
    deps.broadcastSession(session, { immediate: true });
    return meta;
  }
}

export async function handleReportEdit(
  params: HandleReportEditParams,
): Promise<ChatMessageRoutingMeta> {
  const { session, prompt, assistantMsgId, model, thinkingLevel, classification, signal, deps } =
    params;
  const effectiveModel = resolveRoutedChatModel(
    'authoring',
    model,
    session,
    deps,
    Boolean(classification?.requestedPinnedModel),
  );
  const callModel = deps.callModel ?? callGeminiWithThinkingFallback;
  const saveSnapshot = deps.saveRevisionSnapshot ?? saveReportRevisionSnapshot;
  const isRunOwner = () => (deps.isActiveRun ? deps.isActiveRun() : true);
  const runId = deps.runId ?? uid('run');
  const assistantMsg = session.chat.find((m) => m.id === assistantMsgId);
  const editSubKind = classification.editSubKind ?? 'section_edit';
  if (signal.aborted || !isRunOwner()) {
    return { intent: 'report_edit', updatedReport: false, subAgentsUsed: 0, partsCompleted: 0 };
  }
  const flusher = createPartialTextFlusher({
    councilId: session.id,
    messageId: assistantMsgId,
    runId,
    isActive: () => isRunOwner(),
    onEmitDelta: deps.emitTokenDelta,
    onLocalUpdate: (partialText, status) => {
      if (assistantMsg && isRunOwner()) {
        assistantMsg.partialText = partialText;
        if (status) assistantMsg.status = status;
        assistantMsg.updatedAt = nowIso();
      }
    },
  });
  const isVisualInsert =
    editSubKind === 'diagram' ||
    editSubKind === 'chart' ||
    editSubKind === 'mindmap' ||
    editSubKind === 'image' ||
    editSubKind === 'table';

  const existingMarkdown = session.report.markdown;

  const act = recordLiveActivity(session, {
    agentName: 'coordinator',
    role: 'coordinator',
    model: effectiveModel,
    kind: 'draft',
    status: 'running',
    title: isVisualInsert
      ? `Generating ${editSubKind} visual for report`
      : 'Applying surgical section edit to report',
    detail: prompt.slice(0, 140),
  });
  deps.broadcastSession(session, { immediate: true });

  if (isVisualLeakRepairPrompt(prompt)) {
    const normalizedOnly = normalizeLeakedVisualBlocks(existingMarkdown);
    const repairedMarkdown = sanitizeReportMarkdown(normalizedOnly);
    if (normalizedOnly !== existingMarkdown && repairedMarkdown.trim() !== existingMarkdown.trim()) {
      const nextRevision = (session.report?.revision ?? 0) + 1;
      const updatedAt = nowIso();
      session.report = {
        ...session.report,
        markdown: repairedMarkdown,
        revision: nextRevision,
        updatedAt,
        wordCount: countMarkdownWords(repairedMarkdown),
        editedByUser: false,
      };
      session.updatedAt = updatedAt;

      try {
        saveSnapshot({
          councilId: session.id,
          revision: nextRevision,
          markdown: repairedMarkdown,
          label: `Visual Repair (rev ${nextRevision})`,
          author: 'coordinator',
        });
      } catch {}

      const meta: ChatMessageRoutingMeta = {
        intent: 'report_edit',
        updatedReport: true,
        subAgentsUsed: 0,
        partsCompleted: 1,
      };
      const summaryText = sanitizeChatOutput(
        `Repaired the malformed visual block(s) into canonical fenced \`council-visual\` JSON on the right-hand report (rev ${nextRevision}). All other sections were preserved intact.`,
      );
      if (assistantMsg) {
        assistantMsg.text = summaryText;
        assistantMsg.model = effectiveModel;
        assistantMsg.stage = 'done';
        assistantMsg.status = 'complete';
        attachRoutingMeta(assistantMsg, meta);
      }
      updateLiveActivity(session, act.id, {
        status: 'done',
        model: effectiveModel,
        title: `Repaired visual blocks (rev ${nextRevision})`,
        detail: summaryText,
        durationMs: 1,
      });
      session.orchestrationStage = 'done';
      rebuildNarratorView(session);
      deps.broadcastSession(session, { immediate: true });
      flusher.dispose();
      return meta;
    }
  }

  const parsed = parseMarkdownH2Sections(existingMarkdown);
  let matchedIdx = findMatchingSectionIndex(parsed.sections, classification.targetSectionHint);
  if (matchedIdx < 0) {
    matchedIdx = findSectionIndexFromPrompt(parsed.sections, prompt);
  }
  const targetSection = matchedIdx >= 0 ? parsed.sections[matchedIdx] : undefined;
  const resolvedSectionHint = targetSection?.headingText ?? classification.targetSectionHint;
  const evidenceIds = session.evidence.map((e) => e.id);
  const evidenceDigest = buildEvidenceDigest(session.evidence, 16);

  const reviewerFeedbackBlock = loadReviewerFeedbackPromptBlock(session.id);
  const systemInstruction = isVisualInsert
    ? [
        'You are the Council Chief Editor inserting a publication-grade visual or table into an existing research report.',
        buildVisualPlannerPrompt(),
        'Output ONLY the requested visual block (a single ```council-visual JSON fence, ```council-figure JSON fence, Markdown image ![alt](https://...), or Markdown table) with ZERO surrounding commentary and ZERO mermaid fences.',
      ].join('\n\n')
    : [
        'You are the Council Chief Editor performing a surgical section edit on an existing research report.',
        'Output ONLY the updated Markdown for the requested section (starting with its ## heading).',
        'Do NOT output other untouched sections. Preserve existing [ev-N] citations and factual accuracy.',
        ...(reviewerFeedbackBlock ? [reviewerFeedbackBlock] : []),
      ].join(' ');

  const editPrompt = [
    `USER EDIT REQUEST:\n${prompt}`,
    `EDIT KIND: ${editSubKind}`,
    classification.targetSectionHint ? `TARGET SECTION HINT: ${classification.targetSectionHint}` : '',
    targetSection
      ? `\nTARGET SECTION CURRENT CONTENT:\n${targetSection.headingLine}\n\n${targetSection.body}`
      : '',
    !isVisualInsert && reviewerFeedbackBlock ? `\n${reviewerFeedbackBlock}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const assembled = await assembleChatContext({
      session,
      prompt: editPrompt,
      model: effectiveModel,
      systemInstruction,
      excludeMsgId: assistantMsgId,
      requestedMaxOutputTokens: 3072,
      includeReportAndEvidence: !targetSection,
      includeAutoRecall: true,
      autoCompact: true,
      callModelForCompaction: deps.callModel,
      signal,
    });
    if (signal.aborted || !isRunOwner()) {
      flusher.dispose();
      return { intent: 'report_edit', updatedReport: false, subAgentsUsed: 0, partsCompleted: 0 };
    }
    const finalContents = targetSection && evidenceDigest
      ? `${assembled.contents}\n\nINDEXED EVIDENCE:\n${evidenceDigest}`
      : assembled.contents;

    const result = await callModel({
      model: effectiveModel,
      thinkingLevel,
      systemInstruction: assembled.systemInstruction,
      cachedPrefix: assembled.cachedPrefix,
      messages: assembled.messages,
      contents: finalContents,
      maxOutputTokens: 3072,
      signal,
      agentName: 'coordinator',
      stage: 'report_edit',
      onDelta: (delta, offset) => {
        if (!signal.aborted) {
          flusher.appendDelta(delta, offset);
        }
      },
      onContextOverflow: async () => {
        const tighter = await assembleChatContext({
          session,
          prompt: editPrompt,
          model: effectiveModel,
          systemInstruction,
          excludeMsgId: assistantMsgId,
          requestedMaxOutputTokens: 3072,
          targetRatioOverride: 0.55,
          minVerbatimTailTurns: 2,
          includeReportAndEvidence: false,
          includeAutoRecall: false,
          autoCompact: true,
          forceCompact: true,
          callModelForCompaction: deps.callModel,
          signal,
        });
        return {
          contents: tighter.contents,
          messages: tighter.messages,
          systemInstruction: tighter.systemInstruction,
          cachedPrefix: tighter.cachedPrefix,
        };
      },
    });

    if (signal.aborted || !isRunOwner()) {
      flusher.dispose();
      return { intent: 'report_edit', updatedReport: false, subAgentsUsed: 0, partsCompleted: 0 };
    }

    const rawText = sanitizeReportMarkdown(result.text.trim());
    let blockToApply = rawText;
    let appliedKindLabel = editSubKind;

    if (isVisualInsert) {
      const provenanceContext = {
        evidence: session.evidence,
        matrix: session.extractionMatrix,
      };
      let validated = validateAndNormalizeVisualBlock(rawText, editSubKind, evidenceIds, provenanceContext);
      if (!validated.valid || (editSubKind === 'chart' && validated.visualKind !== 'echarts' && validated.visualKind !== 'table')) {
        // Single strict retry if the first model pass returned prose, mermaid, or invalid JSON
        const retryResult = await callModel({
          model: effectiveModel,
          thinkingLevel,
          systemInstruction:
            'Output ONLY a single valid ```council-visual JSON fence (kind: "echarts" | "reactflow" | "markmap") with no prose and no mermaid.',
          contents: `Convert this request into a valid council-visual JSON block grounded in the section data.\nREQUEST: ${prompt}\nPREVIOUS OUTPUT:\n${rawText.slice(0, 1500)}\nSECTION:\n${targetSection ? targetSection.body.slice(0, 2000) : existingMarkdown.slice(0, 2000)}`,
          maxOutputTokens: 2048,
          signal,
          agentName: 'coordinator',
          stage: 'report_edit',
        });
        const retryRaw = sanitizeReportMarkdown(retryResult.text.trim());
        const retryValidated = validateAndNormalizeVisualBlock(retryRaw, editSubKind, evidenceIds, provenanceContext);
        if (retryValidated.valid) {
          validated = retryValidated;
        }
      }
      if (!validated.valid) {
        throw new Error('Could not generate a valid structured visual block for this section. Try specifying the exact chart type or data points.');
      }
      blockToApply = validated.block;
      appliedKindLabel = validated.visualKind as ReportEditSubKind;
    }

    if (signal.aborted || !isRunOwner()) {
      flusher.dispose();
      return { intent: 'report_edit', updatedReport: false, subAgentsUsed: 0, partsCompleted: 0 };
    }

    const updateMode = isVisualInsert
      ? 'insert_visual'
      : matchedIdx >= 0
        ? 'replace_section'
        : 'append_block';

    const surgical = applySurgicalSectionUpdate(
      existingMarkdown,
      resolvedSectionHint,
      blockToApply,
      updateMode,
    );
    const cleanMarkdown = sanitizeReportMarkdown(surgical.markdown);

    const nextRevision = (session.report?.revision ?? 0) + 1;
    const updatedAt = nowIso();
    session.report = {
      ...session.report,
      markdown: cleanMarkdown,
      revision: nextRevision,
      updatedAt,
      wordCount: countMarkdownWords(cleanMarkdown),
      editedByUser: false,
      producingModel: result.usedModel || effectiveModel,
    };
    session.updatedAt = updatedAt;

    try {
      saveSnapshot({
        councilId: session.id,
        revision: nextRevision,
        markdown: cleanMarkdown,
        label: `Surgical Edit: ${appliedKindLabel} (rev ${nextRevision})`,
        author: 'coordinator',
      });
    } catch {}

    const meta: ChatMessageRoutingMeta = {
      intent: 'report_edit',
      updatedReport: true,
      subAgentsUsed: 0,
      partsCompleted: 1,
    };

    const sectionNote = surgical.updatedSectionHeading
      ? ` in **${surgical.updatedSectionHeading}**`
      : '';
    const summaryText = sanitizeChatOutput(
      isVisualInsert
        ? `Inserted a structured **${appliedKindLabel}** block${sectionNote} on the right-hand report (rev ${nextRevision}). All other sections were preserved intact.`
        : `Updated **${surgical.updatedSectionHeading ?? 'the target section'}** on the right-hand report (rev ${nextRevision}). All untouched sections were preserved intact.`,
    );

    flusher.flush({
      status: 'complete',
      stage: 'done',
      text: summaryText,
      errorMessage: null,
      force: true,
    });
    flusher.dispose();

    if (assistantMsg) {
      assistantMsg.text = summaryText;
      assistantMsg.partialText = summaryText;
      assistantMsg.status = 'complete';
      assistantMsg.model = result.usedModel;
      assistantMsg.stage = 'done';
      attachRoutingMeta(assistantMsg, meta);
    }

    updateLiveActivity(session, act.id, {
      status: 'done',
      model: result.usedModel,
      title: `Updated report (rev ${nextRevision})`,
      detail: summaryText,
      durationMs: result.durationMs,
    });
    session.orchestrationStage = 'done';
    rebuildNarratorView(session);
    deps.broadcastSession(session, { immediate: true });
    return meta;
  } catch (err) {
    const partial =
      err instanceof PartialStreamError && err.partialText
        ? err.partialText
        : flusher.getText();
    const meta: ChatMessageRoutingMeta = {
      intent: 'report_edit',
      updatedReport: false,
      subAgentsUsed: 0,
      partsCompleted: 0,
    };
    if (!isRunOwner()) {
      flusher.dispose();
      return meta;
    }
    if (signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
      flusher.flush({
        status: partial ? 'partial' : 'stopped',
        stage: 'stopped',
        errorMessage: 'Report edit aborted.',
        force: true,
      });
      flusher.dispose();
      if (assistantMsg) {
        assistantMsg.status = partial ? 'partial' : 'stopped';
        assistantMsg.partialText = partial;
        assistantMsg.stage = 'stopped';
        assistantMsg.reportUpdated = false;
        assistantMsg.text = partial
          ? `Report edit stopped with partial draft preserved (${partial.length} chars).`
          : 'Report edit stopped before applying changes.';
        attachRoutingMeta(assistantMsg, meta);
      }
      updateLiveActivity(session, act.id, {
        status: 'error',
        title: 'Surgical report edit stopped',
      });
      session.orchestrationStage = 'stopped';
      session.updatedAt = nowIso();
      rebuildNarratorView(session);
      deps.broadcastSession(session, { immediate: true });
      return meta;
    }

    const errMsg = err instanceof Error ? err.message : 'Unable to apply report edit.';
    const finalStatus = partial ? 'partial' : 'error';
    flusher.flush({
      status: finalStatus,
      stage: 'error',
      errorMessage: errMsg,
      force: true,
    });
    flusher.dispose();
    if (assistantMsg) {
      assistantMsg.text = sanitizeChatOutput(`Could not update the report: ${errMsg}`);
      assistantMsg.partialText = partial;
      assistantMsg.status = finalStatus;
      assistantMsg.errorMessage = errMsg;
      assistantMsg.stage = 'error';
      assistantMsg.reportUpdated = false;
      attachRoutingMeta(assistantMsg, meta);
    }
    updateLiveActivity(session, act.id, {
      status: 'error',
      title: 'Surgical report edit failed',
      detail: errMsg,
    });
    session.orchestrationStage = 'error';
    session.updatedAt = nowIso();
    rebuildNarratorView(session);
    deps.broadcastSession(session, { immediate: true });
    return meta;
  }
}

function deriveTargetedQueries(prompt: string, targetSectionHint?: string): string[] {
  const cleaned = prompt
    .replace(/\b(?:please|can\s+you|could\s+you|and\s+add\s+(?:it\s+)?to\s+the\s+report|and\s+append\s+to\s+report|recheck|verify|fact[\s-]?check)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const baseQuery = cleaned || prompt.trim();
  const queries = [baseQuery];
  if (targetSectionHint) {
    queries.push(`${baseQuery} ${targetSectionHint} data evidence`);
  } else {
    queries.push(`${baseQuery} statistics primary sources 2025 2026`);
  }
  queries.push(`${baseQuery} benchmark study report`);
  return Array.from(new Set(queries.map((q) => q.trim()).filter(Boolean)));
}

export async function handleTargetedResearchAppend(
  params: HandleTargetedResearchParams,
): Promise<ChatMessageRoutingMeta> {
  const { session, prompt, assistantMsgId, model, thinkingLevel, classification, signal, deps } =
    params;
  const effectiveModel = resolveRoutedChatModel(
    'scouting',
    model,
    session,
    deps,
    Boolean(classification?.requestedPinnedModel),
  );
  const callModel = deps.callModel ?? callGeminiWithThinkingFallback;
  const saveSnapshot = deps.saveRevisionSnapshot ?? saveReportRevisionSnapshot;
  const getCatalog = deps.getModelCatalog ?? (() => getCachedModelCatalog().models);
  const isRunOwner = () => (deps.isActiveRun ? deps.isActiveRun() : true);
  const runId = deps.runId ?? uid('run');
  const assistantMsg = session.chat.find((m) => m.id === assistantMsgId);
  if (signal.aborted || !isRunOwner()) {
    return {
      intent: 'targeted_research_append',
      updatedReport: false,
      subAgentsUsed: 0,
      partsCompleted: 0,
    };
  }
  const flusher = createPartialTextFlusher({
    councilId: session.id,
    messageId: assistantMsgId,
    runId,
    isActive: () => isRunOwner(),
    onEmitDelta: deps.emitTokenDelta,
    onLocalUpdate: (partialText, status) => {
      if (assistantMsg && isRunOwner()) {
        assistantMsg.partialText = partialText;
        if (status) assistantMsg.status = status;
        assistantMsg.updatedAt = nowIso();
      }
    },
  });

  const directive = parseSubAgentDirective(prompt, {
    requestedCount: classification.requestedSubAgentCount ?? 4,
    pinnedModel: classification.requestedPinnedModel,
    roleBreakdown: classification.requestedSubAgentCount
      ? undefined
      : { researcher: 3, verifier: 1, monitor: 0 },
  });

  const catalog = getCatalog().filter((m) => !isKnownNonChatModelId(m.id));
  const availableModels =
    catalog.length > 0
      ? catalog
      : [{ id: effectiveModel, label: effectiveModel, shortLabel: effectiveModel, available: true }];

  const queries = deriveTargetedQueries(prompt, classification.targetSectionHint);
  const roster = buildSubAgentRoster({
    directive,
    availableModels,
    topics: queries,
  });
  const researchers = roster.filter((a) => a.role === 'researcher');
  const verifiers = roster.filter((a) => a.role === 'verifier');
  const activeSquad = researchers.length > 0 ? researchers : roster.slice(0, 1);

  const act = recordLiveActivity(session, {
    agentName: 'coordinator',
    role: 'coordinator',
    model: effectiveModel,
    kind: 'delegation',
    status: 'running',
    title: `Dispatching ${activeSquad.length} targeted scout(s)`,
    detail: prompt.slice(0, 140),
  });
  session.orchestrationStage = 'researching';
  deps.broadcastSession(session, { immediate: true });

  const defaultRunScoutSearch = async (searchParams: {
    query: string;
    agent: PlannedSubAgent;
    signal: AbortSignal;
  }) => {
    const res = await executeResearchSearch({
      query: searchParams.query,
      provider: session.providerPolicy?.mode ?? 'auto',
      policy: session.providerPolicy,
      maxResults: 5,
      signal: searchParams.signal,
    });
    return res.results.map((h) => ({
      title: h.title,
      url: h.url,
      snippet: h.snippet,
      provider: res.usedProvider,
    }));
  };

  const runScoutSearch = deps.runScoutSearch ?? defaultRunScoutSearch;

  try {
    const waveSummary = await executeBoundedWaves({
      items: activeSquad,
      concurrency: Math.min(4, Math.max(1, activeSquad.length)),
      timeoutMs: 25_000,
      maxRetries: 1,
      signal,
      getItemId: (agent) => agent.id,
      getInitialModel: (agent) => agent.model,
      getFallbackModels: (agent) => agent.fallbackModels,
      execute: async (ctx) => {
        const query = ctx.item.topic ?? queries[ctx.index % queries.length] ?? prompt;
        const hits = await runScoutSearch({
          query,
          agent: ctx.item,
          signal: ctx.signal,
        });
        return { agent: ctx.item, query, hits };
      },
    });

    if (signal.aborted || !isRunOwner()) {
      flusher.dispose();
      return {
        intent: 'targeted_research_append',
        updatedReport: false,
        subAgentsUsed: activeSquad.length,
        partsCompleted: 0,
      };
    }

    const existingUrls = new Set(session.evidence.map((e) => e.url.trim().toLowerCase()));
    const newlyAddedEvidence: EvidenceRecord[] = [];
    const inDb = hasCouncilSessionInDb(session.id);

    for (const outcome of waveSummary.completed) {
      if (!outcome.value) continue;
      for (const hit of outcome.value.hits) {
        const normalizedUrl = hit.url.trim().toLowerCase();
        if (!normalizedUrl || existingUrls.has(normalizedUrl)) continue;
        existingUrls.add(normalizedUrl);
        const rec: EvidenceRecord = {
          id: allocateSessionEvidenceId(session),
          provider: (hit.provider as EvidenceRecord['provider']) ?? 'google_search',
          query: outcome.value.query,
          url: hit.url.trim(),
          title: hit.title.trim() || hit.url.trim(),
          rawSnippet: hit.snippet.trim(),
          extractedFacts: [],
          retrievedBy: outcome.value.agent.name,
          retrievedAt: nowIso(),
        };
        session.evidence.push(rec);
        newlyAddedEvidence.push(rec);
        if (inDb) {
          try {
            upsertResearchLedgerEntry(session.id, rec);
          } catch {}
        }
      }
    }

    const existingMarkdown = session.report.markdown;
    const parsed = parseMarkdownH2Sections(existingMarkdown);
    let matchedIdx = findMatchingSectionIndex(parsed.sections, classification.targetSectionHint);
    if (matchedIdx < 0) {
      matchedIdx = findSectionIndexFromPrompt(parsed.sections, prompt);
    }
    const targetSection = matchedIdx >= 0 ? parsed.sections[matchedIdx] : undefined;
    const isRecheck = classification.targetedKind === 'recheck_verify' && Boolean(targetSection);

    const newEvidenceText = newlyAddedEvidence
      .map((e) => `[${e.id}] ${e.title} (${e.url}) — ${e.rawSnippet.slice(0, 320)}`)
      .join('\n');
    const targetSectionCitedIds = new Set<string>();
    if (targetSection) {
      for (const bracketMatch of targetSection.body.matchAll(/\[([^\]]*\bev-\d+\b[^\]]*)\]/gi)) {
        for (const idMatch of bracketMatch[1].matchAll(/\bev-\d+\b/gi)) {
          targetSectionCitedIds.add(idMatch[0].toLowerCase());
        }
      }
    }
    const promptTerms = prompt
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 4);
    const prioritizedPriorEvidence = [...session.evidence]
      .map((ev, idx) => {
        let score = 0;
        if (targetSectionCitedIds.has(ev.id.toLowerCase())) score += 100;
        const hay = `${ev.title} ${ev.rawSnippet}`.toLowerCase();
        for (const term of promptTerms) {
          if (hay.includes(term)) score += 10;
        }
        return { ev, score, idx };
      })
      .sort((a, b) => b.score - a.score || b.idx - a.idx)
      .slice(0, 10)
      .map((item) => item.ev);
    const priorEvidenceText = buildEvidenceDigest(
      prioritizedPriorEvidence.length > 0 ? prioritizedPriorEvidence : session.evidence.slice(-10),
      10,
    );

    session.orchestrationStage = 'synthesizing';
    deps.broadcastSession(session);

    const reviewerFeedbackBlock = loadReviewerFeedbackPromptBlock(session.id);
    const synthesisPrompt = isRecheck
      ? [
          `TASK: Recheck and update ONLY the target section "${targetSection!.headingText}" using newly gathered sources.`,
          `USER REQUEST:\n${prompt}`,
          `\nEXISTING SECTION:\n${targetSection!.headingLine}\n\n${targetSection!.body}`,
          `\nNEWLY RETRIEVED EVIDENCE:\n${newEvidenceText || '(no new external hits returned; verify against existing evidence)'}`,
          `\nPRIOR EVIDENCE CONTEXT:\n${priorEvidenceText}`,
          ...(reviewerFeedbackBlock ? [`\n${reviewerFeedbackBlock}`] : []),
          '\nOutput ONLY the updated Markdown section starting with its ## heading. Cite every claim with valid [ev-N] IDs.',
        ].join('\n')
      : [
          `TASK: Draft a new, publication-grade Markdown section to append to the existing report covering the requested topic.`,
          `USER REQUEST:\n${prompt}`,
          `\nEXISTING REPORT OUTLINE:\n${parsed.sections.map((s) => s.headingLine).join('\n') || '(none)'}`,
          `\nNEWLY RETRIEVED EVIDENCE:\n${newEvidenceText || '(synthesize carefully with available context)'}`,
          `\nPRIOR EVIDENCE CONTEXT:\n${priorEvidenceText}`,
          ...(reviewerFeedbackBlock ? [`\n${reviewerFeedbackBlock}`] : []),
          '\nOutput ONLY the new Markdown section starting with a clean ## heading (e.g. "## Additional Topic"). Cite evidence IDs as [ev-N]. Do NOT rewrite existing sections.',
        ].join('\n');

    const synthSystemInstruction = reviewerFeedbackBlock
      ? `You are the Council Lead Researcher drafting a focused, evidence-cited Markdown section for surgical insertion into an existing research report.\n\n${reviewerFeedbackBlock}`
      : 'You are the Council Lead Researcher drafting a focused, evidence-cited Markdown section for surgical insertion into an existing research report.';
    const assembled = await assembleChatContext({
      session,
      prompt: synthesisPrompt,
      model: effectiveModel,
      systemInstruction: synthSystemInstruction,
      excludeMsgId: assistantMsgId,
      requestedMaxOutputTokens: 3072,
      includeReportAndEvidence: false,
      includeAutoRecall: true,
      autoCompact: true,
      callModelForCompaction: deps.callModel,
      signal,
    });
    if (signal.aborted || !isRunOwner()) {
      flusher.dispose();
      return {
        intent: 'targeted_research_append',
        updatedReport: false,
        subAgentsUsed: activeSquad.length,
        partsCompleted: 0,
      };
    }

    const synthResult = await callModel({
      model: effectiveModel,
      thinkingLevel,
      systemInstruction: assembled.systemInstruction,
      cachedPrefix: assembled.cachedPrefix,
      messages: assembled.messages,
      contents: assembled.contents,
      maxOutputTokens: 3072,
      signal,
      agentName: 'coordinator',
      stage: 'targeted_research_append',
      onDelta: (delta, offset) => {
        if (!signal.aborted) {
          flusher.appendDelta(delta, offset);
        }
      },
      onContextOverflow: async () => {
        const tighter = await assembleChatContext({
          session,
          prompt: synthesisPrompt,
          model: effectiveModel,
          systemInstruction: synthSystemInstruction,
          excludeMsgId: assistantMsgId,
          requestedMaxOutputTokens: 3072,
          targetRatioOverride: 0.55,
          minVerbatimTailTurns: 2,
          includeReportAndEvidence: false,
          includeAutoRecall: false,
          autoCompact: true,
          forceCompact: true,
          callModelForCompaction: deps.callModel,
          signal,
        });
        return {
          contents: tighter.contents,
          messages: tighter.messages,
          systemInstruction: tighter.systemInstruction,
          cachedPrefix: tighter.cachedPrefix,
        };
      },
    });

    if (signal.aborted || !isRunOwner()) {
      flusher.dispose();
      return {
        intent: 'targeted_research_append',
        updatedReport: false,
        subAgentsUsed: activeSquad.length,
        partsCompleted: 0,
      };
    }

    const draftedSection = sanitizeReportMarkdown(synthResult.text.trim());
    const resolvedSectionHint = targetSection?.headingText ?? classification.targetSectionHint;
    const surgical = applySurgicalSectionUpdate(
      existingMarkdown,
      resolvedSectionHint,
      draftedSection,
      isRecheck ? 'replace_section' : 'append_block',
    );
    const cleanMarkdown = sanitizeReportMarkdown(surgical.markdown);

    const nextRevision = (session.report?.revision ?? 0) + 1;
    const updatedAt = nowIso();
    session.report = {
      ...session.report,
      markdown: cleanMarkdown,
      revision: nextRevision,
      updatedAt,
      wordCount: countMarkdownWords(cleanMarkdown),
      editedByUser: false,
      producingModel: synthResult.usedModel || effectiveModel,
    };

    const verifierAgent = verifiers[0];
    if (newlyAddedEvidence.length > 0) {
      const existingCheckIds = new Set(session.citations.map((c) => c.evidenceId));
      for (const ev of newlyAddedEvidence.slice(0, 8)) {
        if (existingCheckIds.has(ev.id)) continue;
        const check: CitationCheck = {
          id: uid('cit'),
          sectionSlug: (surgical.updatedSectionHeading ?? 'targeted-section')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'targeted-section',
          claimText: `Targeted research finding citing ${ev.title}`,
          evidenceId: ev.id,
          verdict: 'unaudited',
          granularVerdict: 'unaudited',
          producingModel: synthResult.usedModel || effectiveModel,
          auditorModel: verifierAgent?.model ?? 'pending',
          auditor: verifierAgent?.name ?? 'verifier-1',
          auditorNote: `Collected by targeted research; awaiting adversarial verification pass.`,
          checkedAt: updatedAt,
        };
        session.citations.push(check);
      }
    }

    try {
      saveSnapshot({
        councilId: session.id,
        revision: nextRevision,
        markdown: cleanMarkdown,
        label: isRecheck
          ? `Targeted Recheck: ${surgical.updatedSectionHeading ?? 'Section'} (rev ${nextRevision})`
          : `Targeted Research Append: ${surgical.updatedSectionHeading ?? 'New Section'} (rev ${nextRevision})`,
        author: 'coordinator',
      });
    } catch {}

    const subAgentsUsed = activeSquad.length;
    const meta: ChatMessageRoutingMeta = {
      intent: 'targeted_research_append',
      updatedReport: true,
      subAgentsUsed,
      partsCompleted: 1,
    };

    const summaryText = sanitizeChatOutput(
      isRecheck
        ? `Rechecked **${surgical.updatedSectionHeading ?? 'the targeted section'}** with ${subAgentsUsed} focused sub-agent(s) and ${newlyAddedEvidence.length} new source(s), updating the right-hand report (rev ${nextRevision}) while preserving all other sections.`
        : `Researched and appended **${surgical.updatedSectionHeading ?? 'the new section'}** using ${subAgentsUsed} focused sub-agent(s) and ${newlyAddedEvidence.length} new source(s) (rev ${nextRevision}). All prior report sections remain intact.`,
    );

    flusher.flush({
      status: 'complete',
      stage: 'done',
      text: summaryText,
      errorMessage: null,
      force: true,
    });
    flusher.dispose();

    if (assistantMsg) {
      assistantMsg.text = summaryText;
      assistantMsg.partialText = summaryText;
      assistantMsg.status = 'complete';
      assistantMsg.model = synthResult.usedModel;
      assistantMsg.stage = 'done';
      attachRoutingMeta(assistantMsg, meta);
    }

    updateLiveActivity(session, act.id, {
      status: 'done',
      model: synthResult.usedModel,
      title: isRecheck
        ? `Rechecked section (${newlyAddedEvidence.length} new sources)`
        : `Appended researched section (${newlyAddedEvidence.length} new sources)`,
      detail: summaryText,
      durationMs: synthResult.durationMs,
    });

    session.orchestrationStage = 'done';
    session.updatedAt = updatedAt;
    rebuildNarratorView(session);
    deps.broadcastSession(session, { immediate: true });
    return meta;
  } catch (err) {
    const partial =
      err instanceof PartialStreamError && err.partialText
        ? err.partialText
        : flusher.getText();
    const meta: ChatMessageRoutingMeta = {
      intent: 'targeted_research_append',
      updatedReport: false,
      subAgentsUsed: activeSquad.length,
      partsCompleted: 0,
    };
    if (!isRunOwner()) {
      flusher.dispose();
      return meta;
    }
    if (signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
      flusher.flush({
        status: partial ? 'partial' : 'stopped',
        stage: 'stopped',
        errorMessage: 'Targeted research aborted.',
        force: true,
      });
      flusher.dispose();
      if (assistantMsg) {
        assistantMsg.status = partial ? 'partial' : 'stopped';
        assistantMsg.partialText = partial;
        assistantMsg.stage = 'stopped';
        assistantMsg.reportUpdated = false;
        assistantMsg.text = partial
          ? `Targeted research stopped with partial draft preserved (${partial.length} chars).`
          : 'Targeted research stopped before modifying the report.';
        attachRoutingMeta(assistantMsg, meta);
      }
      updateLiveActivity(session, act.id, {
        status: 'error',
        title: 'Targeted research stopped',
      });
      session.orchestrationStage = 'stopped';
      session.updatedAt = nowIso();
      rebuildNarratorView(session);
      deps.broadcastSession(session, { immediate: true });
      return meta;
    }

    const errMsg = err instanceof Error ? err.message : 'Targeted research failed.';
    const finalStatus = partial ? 'partial' : 'error';
    flusher.flush({
      status: finalStatus,
      stage: 'error',
      errorMessage: errMsg,
      force: true,
    });
    flusher.dispose();
    if (assistantMsg) {
      assistantMsg.text = sanitizeChatOutput(`Targeted research encountered an error: ${errMsg}`);
      assistantMsg.partialText = partial;
      assistantMsg.status = finalStatus;
      assistantMsg.errorMessage = errMsg;
      assistantMsg.stage = 'error';
      assistantMsg.reportUpdated = false;
      attachRoutingMeta(assistantMsg, meta);
    }
    updateLiveActivity(session, act.id, {
      status: 'error',
      title: 'Targeted research failed',
      detail: errMsg,
    });
    session.orchestrationStage = 'error';
    session.updatedAt = nowIso();
    rebuildNarratorView(session);
    deps.broadcastSession(session, { immediate: true });
    return meta;
  }
}
