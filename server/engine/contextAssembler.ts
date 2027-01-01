import crypto from 'node:crypto';
import type {
  ChatMessage,
  CouncilSession,
  EvidenceRecord,
  LlmProviderId,
} from '../../src/council/types';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import {
  getAllChatMessagesForBranch,
  getSessionCompactionSettings,
  hasCouncilSessionInDb,
  listCompactionSummaries,
  listPinnedMemory,
  storeArtifact,
  type ChatArtifactKind,
  type CompactionSummaryRecord,
  type PinnedMemoryRecord,
} from '../chatsDb';
import type { LlmChatMessage } from '../llmProviderClient';
import {
  runSessionCompaction,
  type RunSessionCompactionResult,
} from './compactionEngine';
import { hybridRecallChatContext, shouldAutoRecall } from './chatRecall';
import { packContextWithBudget } from './contextPacker';
import { sharedPromptPrefixCache, type CachedPromptPrefix } from './promptPrefixCache';
import type { ModelGenerationParams, ModelGenerationResult } from './modelGateway';
import {
  computeContextBudget,
  estimateMessagesTokens,
  estimateTextTokens,
  type ContextBudgetSnapshot,
} from './tokenCounter';

export const ARTIFACT_OFFLOAD_THRESHOLD_CHARS = 1_500;
const LAYER2_MAX_SHARE = 0.15;
const LAYER2_HARD_CAP_TOKENS = 12_000;
const LAYER3_MAX_SHARE = 0.2;
const LAYER3_HARD_CAP_TOKENS = 16_000;
const LAYER4_RECENT_MIN_SHARE = 0.25;

export interface OffloadArtifactResult {
  offloaded: boolean;
  artifactId?: string;
  preview?: string;
  byteLength?: number;
  tokenEstimate?: number;
  marker?: string;
  inlineText: string;
}

export function offloadLargeOutputToArtifact(params: {
  councilId: string;
  kind: ChatArtifactKind;
  title: string;
  content: string;
  mimeType?: string;
  sourceMsgId?: string | null;
  sourceSeq?: number | null;
  createdBy?: string | null;
  thresholdChars?: number;
}): OffloadArtifactResult {
  const threshold = Math.max(200, params.thresholdChars ?? ARTIFACT_OFFLOAD_THRESHOLD_CHARS);
  const raw = params.content ?? '';
  if (raw.length <= threshold || !hasCouncilSessionInDb(params.councilId)) {
    return { offloaded: false, inlineText: raw };
  }
  const art = storeArtifact({
    councilId: params.councilId,
    kind: params.kind,
    title: params.title,
    mimeType: params.mimeType ?? 'text/plain',
    content: raw,
    sourceMsgId: params.sourceMsgId ?? null,
    sourceSeq: params.sourceSeq ?? null,
    createdBy: params.createdBy ?? null,
  });
  const marker = `[artifact:${art.id}]`;
  const inlineText = `${art.preview}\n... ${marker} (${art.byteLength} bytes, ~${art.tokenEstimate} tok — use read_artifact or recall to inspect full output)`;
  return {
    offloaded: true,
    artifactId: art.id,
    preview: art.preview,
    byteLength: art.byteLength,
    tokenEstimate: art.tokenEstimate,
    marker,
    inlineText,
  };
}

function buildCanonicalPinnedBlock(
  items: PinnedMemoryRecord[],
  layer2Budget: number,
  provider: LlmProviderId,
): {
  text: string;
  included: PinnedMemoryRecord[];
  overflowed: PinnedMemoryRecord[];
  tokens: number;
} {
  const active = items.filter((p) => p.active);
  if (active.length === 0) {
    return { text: '', included: [], overflowed: [], tokens: 0 };
  }

  // Keep highest-priority items (always preferring goal & constraint first) within Layer 2 cap.
  const prioritized = [...active].sort((a, b) => {
    const aCore = a.kind === 'goal' || a.kind === 'constraint' ? 1 : 0;
    const bCore = b.kind === 'goal' || b.kind === 'constraint' ? 1 : 0;
    if (aCore !== bCore) return bCore - aCore;
    if (b.priority !== a.priority) return b.priority - a.priority;
    return a.id.localeCompare(b.id);
  });

  const included: PinnedMemoryRecord[] = [];
  const overflowed: PinnedMemoryRecord[] = [];
  let usedTokens = 0;

  for (const item of prioritized) {
    const line = `- [${item.kind}] ${item.title}: ${item.content}`;
    const tok = estimateTextTokens(line, provider) + 2;
    const mustKeep = item.kind === 'goal' || item.kind === 'constraint';
    if (usedTokens + tok <= layer2Budget || (mustKeep && included.length < 2)) {
      included.push(item);
      usedTokens += tok;
    } else {
      overflowed.push(item);
    }
  }

  // Canonical sort by ID so Layer 2 bytes remain byte-identical across turns for prompt prefix caching.
  const canonicalIncluded = [...included].sort((a, b) => a.id.localeCompare(b.id));
  const lines = canonicalIncluded.map((item) => `- [${item.kind}] ${item.title}: ${item.content}`);
  const text =
    lines.length > 0
      ? [
          '=== PINNED MEMORY (VERBATIM — NEVER DROP) ===',
          ...lines,
          ...(overflowed.length > 0
            ? [`(${overflowed.length} lower-priority pinned item(s) overflowed to Layer 4 retrieval)`]
            : []),
          '=== END PINNED MEMORY ===',
        ].join('\n')
      : '';
  return {
    text,
    included: canonicalIncluded,
    overflowed,
    tokens: text ? estimateTextTokens(text, provider) : 0,
  };
}

function buildRollingSummariesBlock(
  summaries: CompactionSummaryRecord[],
  layer3Budget: number,
  provider: LlmProviderId,
): { text: string; included: CompactionSummaryRecord[]; tokens: number } {
  const active = [...summaries]
    .filter((s) => !s.superseded)
    .sort((a, b) => a.startSeq - b.startSeq || a.level - b.level);
  if (active.length === 0) return { text: '', included: [], tokens: 0 };

  // Keep newest summaries first if Layer 3 exceeds cap, then order chronologically.
  const chosen: CompactionSummaryRecord[] = [];
  let used = 0;
  for (let i = active.length - 1; i >= 0; i -= 1) {
    const s = active[i];
    const tok = estimateTextTokens(s.renderedMarkdown, provider) + 8;
    if (chosen.length > 0 && used + tok > layer3Budget) break;
    chosen.unshift(s);
    used += tok;
  }

  const text = [
    '=== COMPACTED CONVERSATION HISTORY (HIERARCHICAL SUMMARIES) ===',
    ...chosen.map(
      (s) =>
        `[summary #${s.startSeq}-#${s.endSeq} | L${s.level} | ${s.verificationStatus}]\n${s.renderedMarkdown}`,
    ),
    '=== END COMPACTED HISTORY ===',
  ].join('\n\n');

  return { text, included: chosen, tokens: estimateTextTokens(text, provider) };
}

function buildCachedLayerPrefix(params: {
  councilId: string;
  pinnedText: string;
  summaryText: string;
}): CachedPromptPrefix | undefined {
  const combined = [params.pinnedText, params.summaryText].filter(Boolean).join('\n\n').trim();
  if (!combined) return undefined;
  const contentHash = crypto.createHash('sha256').update(combined, 'utf8').digest('hex');
  const key = `ctx-${params.councilId.replace(/[^a-z0-9_-]/gi, '').slice(0, 16)}:${contentHash.slice(0, 20)}`;
  const candidate: CachedPromptPrefix = {
    key,
    contentHash,
    content: combined,
    tokenEstimate: Math.max(1, Math.ceil(combined.length / 4)),
    ttlSeconds: 300,
  };
  return sharedPromptPrefixCache.access(candidate).prefix;
}

function selectRecentVerbatimMessages(
  messages: ChatMessage[],
  maxTokens: number,
  provider: LlmProviderId,
): { selected: LlmChatMessage[]; rawMessages: ChatMessage[]; tokens: number } {
  const usable = messages.filter((m) => (m.text || m.partialText || '').trim().length > 0);
  if (usable.length === 0) return { selected: [], rawMessages: [], tokens: 0 };

  const picked: ChatMessage[] = [];
  let used = 0;
  for (let i = usable.length - 1; i >= 0; i -= 1) {
    const m = usable[i];
    const body = (m.text || m.partialText || '').trim();
    const role: 'user' | 'assistant' = m.role === 'user' ? 'user' : 'assistant';
    const tok = estimateMessagesTokens([{ role, content: body }], provider);
    if (picked.length > 0 && used + tok > maxTokens) break;
    picked.unshift(m);
    used += tok;
  }

  const selected: LlmChatMessage[] = picked.map((m) => ({
    role: m.role === 'user' ? 'user' : 'assistant',
    content: (m.text || m.partialText || '').trim(),
  }));
  return { selected, rawMessages: picked, tokens: used };
}

function packReportAndEvidenceContext(params: {
  query: string;
  reportMarkdown: string;
  evidence: EvidenceRecord[];
  maxTokens: number;
  provider: LlmProviderId;
}): { text: string; tokens: number; reportChars: number; evidenceCount: number } {
  if (params.maxTokens < 80) {
    return { text: '', tokens: 0, reportChars: 0, evidenceCount: 0 };
  }

  const chunks = [];
  const cleanReport = params.reportMarkdown.trim();
  if (cleanReport) {
    // Split report into H2 sections so contextPacker selects the most relevant sections instead of blind slicing.
    const sections = cleanReport.split(/(?=^##\s+)/m).filter((s) => s.trim().length > 0);
    for (let i = 0; i < sections.length; i += 1) {
      const sec = sections[i].trim();
      const heading = sec.split('\n', 1)[0].replace(/^#+\s*/, '').slice(0, 64);
      chunks.push({
        id: `report-sec-${i}`,
        evidenceId: `report:${heading || 'section'}`,
        sectionHeading: heading || 'Report',
        text: sec.slice(0, 4500),
      });
    }
  }

  for (const ev of params.evidence) {
    if (ev.isRetracted || ev.tierBlocked) continue;
    const snippet = (ev.rawSnippet || ev.fullTextExcerpt || ev.title || '').trim();
    if (!snippet) continue;
    chunks.push({
      id: ev.id,
      evidenceId: ev.id,
      sectionHeading: ev.title.slice(0, 64),
      text: `${ev.title} (${ev.url}) — ${snippet.slice(0, 600)}`,
    });
  }

  if (chunks.length === 0) {
    return { text: '', tokens: 0, reportChars: 0, evidenceCount: 0 };
  }

  const packed = packContextWithBudget({
    query: params.query,
    chunks,
    maxTokenBudget: params.maxTokens,
    maxChunks: 18,
    dropRedundant: true,
  });

  let reportChars = 0;
  let evidenceCount = 0;
  for (const sel of packed.selectedChunks) {
    if (sel.candidate.id.startsWith('report-sec-')) reportChars += sel.candidate.text.length;
    else evidenceCount += 1;
  }

  const text = packed.formattedContext.trim();
  return {
    text,
    tokens: text ? estimateTextTokens(text, params.provider) : 0,
    reportChars,
    evidenceCount,
  };
}

export interface AssembleChatContextParams {
  session: CouncilSession;
  prompt: string;
  model: string;
  systemInstruction: string;
  excludeMsgId?: string;
  branchId?: string;
  requestedMaxOutputTokens?: number;
  targetRatioOverride?: number;
  minVerbatimTailTurns?: number;
  includeReportAndEvidence?: boolean;
  includeAutoRecall?: boolean;
  autoCompact?: boolean;
  forceCompact?: boolean;
  callModelForCompaction?: (params: ModelGenerationParams) => Promise<ModelGenerationResult>;
  signal?: AbortSignal;
}

export interface AssembledChatContext {
  systemInstruction: string;
  cachedPrefix?: CachedPromptPrefix;
  messages: LlmChatMessage[];
  /** Rendered flat fallback string for compatibility with single-string callers/caches. */
  contents: string;
  budget: ContextBudgetSnapshot;
  layers: {
    pinnedCount: number;
    summaryCount: number;
    recentTurnCount: number;
    recalledCount: number;
    reportChars: number;
    evidenceCount: number;
    overflowedPinnedIds: string[];
  };
  compactionTriggered: boolean;
  compactionResult?: RunSessionCompactionResult;
}

export async function assembleChatContext(
  params: AssembleChatContextParams,
): Promise<AssembledChatContext> {
  const { session, prompt, model } = params;
  const provider = getProviderFromModelId(model);
  const inDb = hasCouncilSessionInDb(session.id);
  const branchId = params.branchId ?? session.activeBranchId ?? 'main';
  const settings = inDb ? getSessionCompactionSettings(session.id) : null;
  const tokenBudgetRatio = params.targetRatioOverride ?? settings?.tokenBudgetRatio ?? 0.7;

  const baseSystemTokens = estimateTextTokens(params.systemInstruction, provider);
  const baseBudget = computeContextBudget({
    model,
    requestedMaxOutputTokens: params.requestedMaxOutputTokens,
    tokenBudgetRatio,
    systemTokens: baseSystemTokens,
  });

  const loadState = () => {
    const pinnedItems = inDb ? listPinnedMemory(session.id, { activeOnly: true }) : [];
    const summaries = inDb
      ? listCompactionSummaries(session.id, { branchId, scope: 'chat', includeSuperseded: false })
      : [];
    const maxCompactedSeq = summaries.reduce((mx, s) => Math.max(mx, s.endSeq), 0);
    const dbMessages = inDb ? getAllChatMessagesForBranch(session.id, branchId) : [];
    const rawChat = dbMessages.length > 0 ? dbMessages : session.chat;
    const filteredChat = rawChat.filter(
      (m) => m.id !== params.excludeMsgId && (!maxCompactedSeq || (m.seq ?? 0) > maxCompactedSeq),
    );
    return { pinnedItems, summaries, maxCompactedSeq, allChat: rawChat, uncompactedChat: filteredChat };
  };

  let state = loadState();
  let compactionTriggered = false;
  let compactionResult: RunSessionCompactionResult | undefined;

  const layer2Cap = Math.min(LAYER2_HARD_CAP_TOKENS, Math.floor(baseBudget.usableInputBudget * LAYER2_MAX_SHARE));
  const layer3Cap = Math.min(LAYER3_HARD_CAP_TOKENS, Math.floor(baseBudget.usableInputBudget * LAYER3_MAX_SHARE));

  const estimatePreCompactionTotal = () => {
    const pinnedTok = state.pinnedItems.reduce((sum, p) => sum + p.tokenEstimate, 0);
    const summaryTok = state.summaries.reduce((sum, s) => sum + s.tokenEstimate, 0);
    const tailTok = state.uncompactedChat.reduce(
      (sum, m) => sum + estimateMessagesTokens([{ role: m.role === 'user' ? 'user' : 'assistant', content: m.text || m.partialText || '' }], provider),
      0,
    );
    const promptTok = estimateMessagesTokens([{ role: 'user', content: prompt }], provider);
    return computeContextBudget({
      model,
      requestedMaxOutputTokens: params.requestedMaxOutputTokens,
      tokenBudgetRatio,
      systemTokens: baseSystemTokens,
      pinnedTokens: pinnedTok,
      summaryTokens: summaryTok,
      recentTokens: tailTok + promptTok,
    });
  };

  const preBudget = estimatePreCompactionTotal();
  if (
    inDb &&
    (params.forceCompact || (params.autoCompact !== false && preBudget.shouldCompact))
  ) {
    compactionTriggered = true;
    compactionResult = await runSessionCompaction({
      councilId: session.id,
      branchId,
      scope: 'chat',
      activeModel: model,
      targetRatio: tokenBudgetRatio,
      minVerbatimTailTurns: params.minVerbatimTailTurns,
      force: Boolean(params.forceCompact),
      signal: params.signal,
      callModel: params.callModelForCompaction,
    });
    if (compactionResult.compacted) {
      state = loadState();
    }
  }

  // Layer 2: Pinned memory verbatim (canonical sort by ID inside cached prefix)
  const layer2 = buildCanonicalPinnedBlock(state.pinnedItems, layer2Cap, provider);

  // Layer 3: Hierarchical rolling summaries
  const layer3 = buildRollingSummariesBlock(state.summaries, layer3Cap, provider);

  // Shared byte-identical prefix over Layer 2 + Layer 3
  const cachedPrefix = buildCachedLayerPrefix({
    councilId: session.id,
    pinnedText: layer2.text,
    summaryText: layer3.text,
  });

  // Layer 4 budget calculation
  const remainingAfterL123 = Math.max(
    512,
    baseBudget.usableInputBudget - baseSystemTokens - layer2.tokens - layer3.tokens,
  );
  const currentPromptTokens = estimateMessagesTokens([{ role: 'user', content: prompt }], provider);
  const availableForL4 = Math.max(256, remainingAfterL123 - currentPromptTokens);
  const minRecentBudget = Math.min(
    availableForL4,
    Math.max(256, Math.floor(baseBudget.usableInputBudget * LAYER4_RECENT_MIN_SHARE)),
  );
  const reportReserve =
    params.includeReportAndEvidence === false
      ? 0
      : Math.min(Math.floor(availableForL4 * 0.4), Math.max(0, availableForL4 - minRecentBudget));
  const recentTurnCap = Math.max(minRecentBudget, availableForL4 - reportReserve);

  // Layer 4a: Recent verbatim turns as structured multi-turn messages[]
  const recent = selectRecentVerbatimMessages(state.uncompactedChat, recentTurnCap, provider);
  const recentTailText = recent.selected.map((m) => m.content).join('\n');

  // Layer 4b: Automatic long-term hybrid recall (when history exists outside recent window)
  let recalledText = '';
  let recalledCount = 0;
  let recalledTokens = 0;
  const leftoverAfterRecent = Math.max(0, availableForL4 - recent.tokens);
  if (
    inDb &&
    params.includeAutoRecall !== false &&
    leftoverAfterRecent >= 200 &&
    shouldAutoRecall({
      query: prompt,
      hasCompactions: state.summaries.length > 0,
      totalRawTurns: state.allChat.length,
      recentTailText,
    })
  ) {
    const firstRecentSeq = recent.rawMessages[0]?.seq;
    const recallBudget = Math.min(2_000, Math.floor(leftoverAfterRecent * 0.45));
    const recalled = await hybridRecallChatContext({
      councilId: session.id,
      branchId,
      query: prompt,
      excludeSeqAfter: firstRecentSeq !== undefined ? Math.max(0, firstRecentSeq - 1) : undefined,
      topK: 6,
      maxTokens: recallBudget,
      provider,
    });
    if (recalled.snippets.length > 0) {
      recalledText = `=== RECALLED EARLIER CONTEXT ===\n${recalled.formattedContext}\n=== END RECALLED CONTEXT ===`;
      recalledCount = recalled.snippets.length;
      recalledTokens = estimateTextTokens(recalledText, provider);
    }
  }

  // Layer 4c: Report sections + evidence records packed via contextPacker.ts
  const reportBudget =
    params.includeReportAndEvidence === false
      ? 0
      : Math.max(0, availableForL4 - recent.tokens - recalledTokens);
  const packedRef =
    params.includeReportAndEvidence === false
      ? { text: '', tokens: 0, reportChars: 0, evidenceCount: 0 }
      : packReportAndEvidenceContext({
          query: prompt,
          reportMarkdown: session.report?.markdown ?? '',
          evidence: session.evidence ?? [],
          maxTokens: reportBudget,
          provider,
        });

  const userSuffixParts: string[] = [];
  if (recalledText) userSuffixParts.push(recalledText);
  if (packedRef.text) userSuffixParts.push(`=== RELEVANT REPORT & EVIDENCE ===\n${packedRef.text}\n=== END REPORT & EVIDENCE ===`);
  userSuffixParts.push(prompt);
  const finalUserContent = userSuffixParts.join('\n\n');

  const messages: LlmChatMessage[] = [
    ...recent.selected,
    { role: 'user', content: finalUserContent },
  ];

  // Rendered fallback string for callers/providers without messages[] support
  const flatParts = [
    layer2.text,
    layer3.text,
    recent.selected.length > 0
      ? `RECENT CONVERSATION:\n${recent.selected
          .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
          .join('\n\n')}`
      : '',
    recalledText,
    packedRef.text ? `RELEVANT REPORT & EVIDENCE:\n${packedRef.text}` : '',
    `USER MESSAGE:\n${prompt}`,
  ].filter(Boolean);
  const contents = flatParts.join('\n\n');

  const finalBudget = computeContextBudget({
    model,
    requestedMaxOutputTokens: params.requestedMaxOutputTokens,
    tokenBudgetRatio,
    systemTokens: baseSystemTokens,
    pinnedTokens: layer2.tokens,
    summaryTokens: layer3.tokens,
    recentTokens: recent.tokens + currentPromptTokens,
    recalledTokens,
    artifactTokens: packedRef.tokens,
  });

  return {
    systemInstruction: params.systemInstruction,
    ...(cachedPrefix ? { cachedPrefix } : {}),
    messages,
    contents,
    budget: finalBudget,
    layers: {
      pinnedCount: layer2.included.length,
      summaryCount: layer3.included.length,
      recentTurnCount: recent.selected.length,
      recalledCount,
      reportChars: packedRef.reportChars,
      evidenceCount: packedRef.evidenceCount,
      overflowedPinnedIds: layer2.overflowed.map((p) => p.id),
    },
    compactionTriggered,
    ...(compactionResult ? { compactionResult } : {}),
  };
}
