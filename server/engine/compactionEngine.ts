import { z } from 'zod';
import type { ChatMessage, ModelCatalogEntry, ThinkingLevelOption } from '../../src/council/types';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import {
  getAllChatMessagesForBranch,
  getBoardMessagesPage,
  getSessionCompactionSettings,
  insertCompactionSummary,
  listCompactionSummaries,
  listPinnedMemory,
  loadCouncilSessionFromDb,
  runInTransaction,
  type CompactionSummaryRecord,
  type CompactionVerificationStatus,
  type PinnedMemoryRecord,
} from '../chatsDb';
import {
  BudgetExceededError,
  checkSessionBudgetOrThrow,
  estimateCallCostUsd,
  recordSessionLlmUsage,
} from '../costLedger';
import { getCachedModelCatalog, resolveModelWindowAndPricing } from '../modelCatalog';
import {
  callGeminiWithThinkingFallback,
  parseJsonObjectSafely,
  type ModelGenerationParams,
  type ModelGenerationResult,
} from './modelGateway';
import { parseAndValidateStructuredJson } from './structuredOutputRepair';
import {
  computeContextBudget,
  estimateTextTokens,
  type ContextBudgetSnapshot,
} from './tokenCounter';

export const StructuredCompactionSummarySchema = z.object({
  goal: z.string().trim().min(1),
  decisions: z
    .array(
      z.object({
        text: z.string().trim().min(1),
        seqRefs: z.array(z.number().int().nonnegative()).default([]),
      }),
    )
    .default([]),
  facts: z
    .array(
      z.object({
        text: z.string().trim().min(1),
        citations: z.array(z.string().trim()).default([]),
        seqRefs: z.array(z.number().int().nonnegative()).default([]),
      }),
    )
    .default([]),
  sources: z
    .array(
      z.object({
        evId: z.string().trim().min(1),
        title: z.string().trim().min(1),
        keyFinding: z.string().trim().min(1),
      }),
    )
    .default([]),
  open_items: z
    .array(
      z.object({
        text: z.string().trim().min(1),
        owner: z.string().trim().optional(),
        seqRefs: z.array(z.number().int().nonnegative()).default([]),
      }),
    )
    .default([]),
  rejected_ideas: z
    .array(
      z.object({
        text: z.string().trim().min(1),
        reason: z.string().trim().min(1),
        seqRefs: z.array(z.number().int().nonnegative()).default([]),
      }),
    )
    .default([]),
  user_prefs: z.array(z.string().trim()).default([]),
});

export type StructuredCompactionSummary = z.infer<typeof StructuredCompactionSummarySchema>;

export interface CompactionVerificationResult {
  ok: boolean;
  schemaValid: boolean;
  schemaErrors: string[];
  missingPinnedAnchors: string[];
  missingCitationIds: string[];
  missingNumbers: string[];
  compressionRatio: number;
  summaryTokens: number;
  rawTokensReplaced: number;
  reasons: string[];
}

export interface RunSessionCompactionParams {
  councilId: string;
  branchId?: string;
  scope?: 'chat' | 'board';
  activeModel: string;
  summarizerModel?: string;
  systemTokens?: number;
  targetRatio?: number;
  minVerbatimTailTurns?: number;
  maxActiveSummaries?: number;
  layer3MaxTokens?: number;
  force?: boolean;
  skipRollup?: boolean;
  thinkingLevel?: ThinkingLevelOption;
  signal?: AbortSignal;
  catalog?: ModelCatalogEntry[];
  callModel?: (params: ModelGenerationParams) => Promise<ModelGenerationResult>;
}

export interface RunSessionCompactionResult {
  compacted: boolean;
  status: 'compacted' | 'skipped' | 'failed';
  verificationStatus: CompactionVerificationStatus | 'failed' | 'skipped';
  summary?: CompactionSummaryRecord;
  rolledUpSummary?: CompactionSummaryRecord;
  verification?: CompactionVerificationResult;
  fallbackWindow: boolean;
  rawHistoryPreserved: boolean;
  fallbackWindowMessageCount?: number;
  costUsd: number;
  promptTokens: number;
  completionTokens: number;
  summarizerModel?: string;
  warning?: string;
  budget?: ContextBudgetSnapshot;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'will', 'must', 'should',
  'into', 'about', 'only', 'also', 'when', 'where', 'what', 'which', 'their', 'there',
  'were', 'been', 'being', 'does', 'not', 'but', 'are', 'was', 'has', 'had', 'all', 'any',
  'our', 'your', 'use', 'using', 'keep', 'make', 'sure', 'need', 'needs', 'more', 'than',
  'over', 'under', 'per', 'via', 'can', 'may', 'its', 'such', 'each', 'some', 'very',
]);

const PREFERRED_FAST_SUMMARIZERS = [
  'gemini-3.1-flash-lite',
  'openai:gpt-4.1-nano',
  'openai:gpt-4o-mini',
  'openai:gpt-4.1-mini',
  'anthropic:claude-haiku-4-5',
];

const CITATION_ID_RE = /\[(ev-\d+|cit-\d+|art-[a-z0-9-]+|artifact:[a-z0-9-]+)\]/gi;
const BARE_ARTIFACT_ID_RE = /\b(art-[a-z0-9]{4,})\b/gi;
const NUMERIC_CLAIM_RE =
  /(?:\$\d+(?:,\d{3})*(?:\.\d+)?|\b\d+(?:,\d{3})*(?:\.\d+)?%|\b[nN]\s*=\s*\d+|\b\d+(?:,\d{3})*\.\d+\b|\b20\d{2}\b)/g;

export function extractCitationIdsFromText(text: string, maxIds = 40): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const clean = raw.trim().toLowerCase().replace(/^artifact:/, '');
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
  };
  for (const m of text.matchAll(CITATION_ID_RE)) {
    if (m[1]) add(m[1]);
    if (seen.size >= maxIds) break;
  }
  if (seen.size < maxIds) {
    for (const m of text.matchAll(BARE_ARTIFACT_ID_RE)) {
      if (m[1]) add(m[1]);
      if (seen.size >= maxIds) break;
    }
  }
  return Array.from(seen);
}

export function extractPinnedAnchorTerms(item: PinnedMemoryRecord): string[] {
  const anchors: string[] = [];
  const seen = new Set<string>();
  const push = (term: string) => {
    const clean = term.trim();
    const key = clean.toLowerCase();
    if (clean.length < 3 || seen.has(key)) return;
    seen.add(key);
    anchors.push(clean);
  };

  // Explicit evidence/citation/artifact references inside pinned content
  for (const id of extractCitationIdsFromText(`${item.title} ${item.content}`, 8)) {
    push(id);
  }

  // Quoted exact anchor terms
  for (const m of `${item.title} ${item.content}`.matchAll(/["“]([^"”]{3,40})["”]/g)) {
    if (m[1]) push(m[1]);
  }

  // Key title words (>= 4 chars, non-stopword)
  const titleWords = item.title
    .replace(/[^a-zA-Z0-9_.-]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w.toLowerCase()));
  if (titleWords.length > 0) {
    // Pick up to 2 most distinctive title anchors (longest / alphanumeric identifiers)
    const ranked = [...titleWords].sort((a, b) => {
      const aCode = /[\d_-]/.test(a) ? 1 : 0;
      const bCode = /[\d_-]/.test(b) ? 1 : 0;
      if (aCode !== bCode) return bCode - aCode;
      return b.length - a.length;
    });
    for (const w of ranked.slice(0, 2)) push(w);
  }

  // If title had no usable words, fall back to a distinctive content token
  if (anchors.length === 0) {
    const contentWords = item.content
      .replace(/[^a-zA-Z0-9_.-]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 5 && !STOPWORDS.has(w.toLowerCase()));
    if (contentWords[0]) push(contentWords[0]);
  }

  return anchors.slice(0, 4);
}

export function extractPinnedNumbers(item: PinnedMemoryRecord): string[] {
  const seen = new Set<string>();
  const raw = `${item.title} ${item.content}`;
  for (const m of raw.matchAll(NUMERIC_CLAIM_RE)) {
    const tok = m[0].replace(/\s+/g, '').replace(/,/g, '').toLowerCase();
    if (tok) seen.add(tok);
    if (seen.size >= 6) break;
  }
  return Array.from(seen);
}

function formatSeqRefs(seqRefs?: number[]): string {
  if (!Array.isArray(seqRefs) || seqRefs.length === 0) return '';
  const uniq = Array.from(new Set(seqRefs.filter((n) => Number.isFinite(n) && n >= 0))).sort((a, b) => a - b);
  return uniq.length > 0 ? ` (${uniq.map((n) => `#${n}`).join(', ')})` : '';
}

export function renderCompactionSummaryMarkdown(
  summary: StructuredCompactionSummary,
  meta?: { scope?: 'chat' | 'board'; startSeq?: number; endSeq?: number; level?: number },
): string {
  const lines: string[] = [];
  if (meta?.startSeq !== undefined && meta?.endSeq !== undefined) {
    lines.push(
      `### Compacted ${meta.scope === 'board' ? 'Board' : 'Chat'} Summary (#${meta.startSeq}-#${meta.endSeq}, L${meta.level ?? 0})`,
    );
  }
  lines.push(`**Goal:** ${summary.goal}`);

  if (summary.decisions.length > 0) {
    lines.push('', '**Decisions:**');
    for (const d of summary.decisions) {
      lines.push(`- ${d.text}${formatSeqRefs(d.seqRefs)}`);
    }
  }
  if (summary.facts.length > 0) {
    lines.push('', '**Key Facts:**');
    for (const f of summary.facts) {
      const cits = f.citations
        .map((c) => c.trim())
        .filter(Boolean)
        .map((c) => (c.startsWith('[') ? c : `[${c}]`))
        .join(' ');
      lines.push(`- ${f.text}${cits ? ` ${cits}` : ''}${formatSeqRefs(f.seqRefs)}`);
    }
  }
  if (summary.sources.length > 0) {
    lines.push('', '**Sources:**');
    for (const s of summary.sources) {
      const idToken = s.evId.startsWith('[') ? s.evId : `[${s.evId}]`;
      lines.push(`- ${idToken} ${s.title}: ${s.keyFinding}`);
    }
  }
  if (summary.open_items.length > 0) {
    lines.push('', '**Open Items:**');
    for (const item of summary.open_items) {
      const owner = item.owner ? ` (owner: ${item.owner})` : '';
      lines.push(`- ${item.text}${owner}${formatSeqRefs(item.seqRefs)}`);
    }
  }
  if (summary.rejected_ideas.length > 0) {
    lines.push('', '**Rejected Ideas:**');
    for (const rej of summary.rejected_ideas) {
      lines.push(`- ${rej.text} — reason: ${rej.reason}${formatSeqRefs(rej.seqRefs)}`);
    }
  }
  if (summary.user_prefs.length > 0) {
    lines.push('', '**User Preferences:**');
    for (const pref of summary.user_prefs) {
      if (pref.trim()) lines.push(`- ${pref.trim()}`);
    }
  }

  return lines.join('\n').trim();
}

export function verifyCompactionSummary(params: {
  rawCandidate: unknown;
  rawSourceText: string;
  rawTokensReplaced: number;
  providerModel: string;
  pinnedItems: PinnedMemoryRecord[];
  requiredCitationIds?: string[];
  maxCompressionRatio?: number;
}): {
  verification: CompactionVerificationResult;
  parsed?: StructuredCompactionSummary;
  renderedMarkdown: string;
} {
  const provider = getProviderFromModelId(params.providerModel);
  const zodRes = StructuredCompactionSummarySchema.safeParse(params.rawCandidate);
  const reasons: string[] = [];
  const schemaErrors: string[] = [];

  if (!zodRes.success) {
    for (const issue of zodRes.error.issues) {
      schemaErrors.push(`${issue.path.join('.') || 'root'}: ${issue.message}`);
    }
    reasons.push(`Schema validation failed (${schemaErrors.join('; ')})`);
    return {
      verification: {
        ok: false,
        schemaValid: false,
        schemaErrors,
        missingPinnedAnchors: [],
        missingCitationIds: params.requiredCitationIds ?? extractCitationIdsFromText(params.rawSourceText, 40),
        missingNumbers: [],
        compressionRatio: 1,
        summaryTokens: 0,
        rawTokensReplaced: params.rawTokensReplaced,
        reasons,
      },
      renderedMarkdown: '',
    };
  }

  const parsed = zodRes.data;
  const renderedMarkdown = renderCompactionSummaryMarkdown(parsed);
  if (!renderedMarkdown.trim()) {
    reasons.push('Rendered compaction summary is empty.');
  }

  const summaryTokens = estimateTextTokens(renderedMarkdown, provider, { safetyMargin: 1.0 });
  const rawTokens = Math.max(1, params.rawTokensReplaced);
  const compressionRatio = Math.round((summaryTokens / rawTokens) * 1000) / 1000;
  const maxRatio = params.maxCompressionRatio ?? 0.7;

  // Enforce strict compression ratio on realistic spans (>= 500 tokens).
  if (rawTokens >= 500 && summaryTokens >= Math.ceil(rawTokens * maxRatio)) {
    reasons.push(
      `Summary did not compress sufficiently (${summaryTokens} tok vs ${rawTokens} raw tok, ratio=${compressionRatio}).`,
    );
  }

  const haystack = [
    renderedMarkdown,
    parsed.goal,
    ...parsed.decisions.map((d) => d.text),
    ...parsed.facts.flatMap((f) => [f.text, ...f.citations]),
    ...parsed.sources.flatMap((s) => [s.evId, s.title, s.keyFinding]),
    ...parsed.open_items.map((o) => o.text),
    ...parsed.rejected_ideas.flatMap((r) => [r.text, r.reason]),
    ...parsed.user_prefs,
  ]
    .join('\n')
    .toLowerCase();
  const haystackNormalizedNums = haystack.replace(/,/g, '').replace(/\s+/g, '');

  const requiredCitations = Array.from(
    new Set(
      (params.requiredCitationIds ?? extractCitationIdsFromText(params.rawSourceText, 40)).map((id) =>
        id.toLowerCase().replace(/^artifact:/, ''),
      ),
    ),
  );
  const missingCitationIds: string[] = [];
  for (const citId of requiredCitations) {
    const escapedId = citId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const boundaryRe = new RegExp(`(?<![a-z0-9-])${escapedId}(?![a-z0-9-])`, 'i');
    if (!boundaryRe.test(haystack)) {
      missingCitationIds.push(citId);
    }
  }
  if (missingCitationIds.length > 0) {
    reasons.push(`Missing citation/artifact IDs: ${missingCitationIds.join(', ')}`);
  }

  const rawLower = params.rawSourceText.toLowerCase();
  const rawNormalizedNums = rawLower.replace(/,/g, '').replace(/\s+/g, '');
  const missingPinnedAnchors: string[] = [];
  const missingNumbers: string[] = [];

  for (const item of params.pinnedItems) {
    if (!item.active) continue;
    const anchors = extractPinnedAnchorTerms(item);
    for (const anchor of anchors) {
      if (rawLower.includes(anchor.toLowerCase()) && !haystack.includes(anchor.toLowerCase())) {
        // Check if this anchor is absent in the compacted summary
        if (!missingPinnedAnchors.includes(anchor)) {
          missingPinnedAnchors.push(anchor);
        }
      }
    }
    const nums = extractPinnedNumbers(item);
    for (const num of nums) {
      if (rawNormalizedNums.includes(num) && !haystackNormalizedNums.includes(num)) {
        if (!missingNumbers.includes(num)) {
          missingNumbers.push(num);
        }
      }
    }
  }

  if (missingPinnedAnchors.length > 0) {
    reasons.push(`Missing pinned memory anchor terms: ${missingPinnedAnchors.join(', ')}`);
  }
  if (missingNumbers.length > 0) {
    reasons.push(`Missing pinned numeric claims: ${missingNumbers.join(', ')}`);
  }

  const ok =
    renderedMarkdown.trim().length > 0 &&
    missingCitationIds.length === 0 &&
    missingPinnedAnchors.length === 0 &&
    missingNumbers.length === 0 &&
    (rawTokens < 500 || summaryTokens < Math.ceil(rawTokens * maxRatio));

  return {
    verification: {
      ok,
      schemaValid: true,
      schemaErrors,
      missingPinnedAnchors,
      missingCitationIds,
      missingNumbers,
      compressionRatio,
      summaryTokens,
      rawTokensReplaced: rawTokens,
      reasons,
    },
    parsed,
    renderedMarkdown,
  };
}

export function selectSummarizerModel(params: {
  sessionSummarizerModel?: string | null;
  explicitSummarizerModel?: string;
  activeModel: string;
  catalog?: ModelCatalogEntry[];
}): string {
  if (params.explicitSummarizerModel?.trim()) return params.explicitSummarizerModel.trim();
  if (params.sessionSummarizerModel?.trim()) return params.sessionSummarizerModel.trim();

  const catalog = params.catalog ?? getCachedModelCatalog().models;
  const available = catalog.filter((m) => m.available);

  for (const preferredId of PREFERRED_FAST_SUMMARIZERS) {
    const hit = available.find((m) => m.id === preferredId);
    if (hit) return hit.id;
  }

  const fastCandidates = available.filter((m) => m.tier === 'fast' || m.isFree);
  if (fastCandidates.length > 0) {
    const scored = fastCandidates
      .map((m) => {
        const info = resolveModelWindowAndPricing(m.id, catalog);
        const costScore =
          m.isFree || m.provider === 'ollama' || m.provider === 'lmstudio'
            ? 0
            : (info.inputCostPer1M ?? 0.5) + (info.outputCostPer1M ?? 1.5);
        return { id: m.id, costScore, ctx: info.inputTokenLimit };
      })
      .sort((a, b) => a.costScore - b.costScore || b.ctx - a.ctx);
    return scored[0].id;
  }

  return params.activeModel;
}

function buildCompactionSystemPrompt(): string {
  return [
    'You are a lossless, deterministic conversation compaction engine.',
    'Produce STRICT valid JSON matching exactly these top-level keys:',
    '{ "goal": string, "decisions": [{ "text": string, "seqRefs": number[] }], "facts": [{ "text": string, "citations": string[], "seqRefs": number[] }], "sources": [{ "evId": string, "title": string, "keyFinding": string }], "open_items": [{ "text": string, "owner"?: string, "seqRefs": number[] }], "rejected_ideas": [{ "text": string, "reason": string, "seqRefs": number[] }], "user_prefs": string[] }',
    'Hard rules:',
    '1. NEVER invent, guess, or alter facts, numbers, dates, or quotes.',
    '2. PRESERVE EVERY citation/evidence/artifact ID ([ev-N], [cit-N], art-XXX) verbatim in sources[].evId and facts[].citations.',
    '3. PRESERVE EVERY active pinned memory anchor term, constraint, and numeric claim verbatim.',
    '4. Compress aggressively (concise bullet-style entries), omitting filler and pleasantries.',
    '5. Output raw JSON only — no markdown fences, no commentary.',
  ].join('\n');
}

function formatMessagesForCompaction(messages: ChatMessage[]): string {
  return messages
    .map((m) => {
      const seqLabel = m.seq ?? 0;
      const body = (m.text || m.partialText || '').trim();
      const artNote = m.artifactIds?.length ? ` [artifacts: ${m.artifactIds.join(', ')}]` : '';
      return `[#${seqLabel} | ${m.role.toUpperCase()}${m.timestamp ? ` | ${m.timestamp.slice(0, 19)}` : ''}]${artNote}\n${body}`;
    })
    .join('\n\n');
}

function splitMessagesIntoTokenChunks(
  messages: ChatMessage[],
  maxChunkTokens: number,
  provider: ReturnType<typeof getProviderFromModelId>,
): ChatMessage[][] {
  if (messages.length === 0) return [];
  const chunks: ChatMessage[][] = [];
  let current: ChatMessage[] = [];
  let currentTokens = 0;

  for (const msg of messages) {
    const tok = estimateTextTokens(msg.text || msg.partialText || '', provider) + 12;
    if (current.length > 0 && currentTokens + tok > maxChunkTokens) {
      chunks.push(current);
      current = [];
      currentTokens = 0;
    }
    current.push(msg);
    currentTokens += tok;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

function findSafeCompactEndIndex(messages: ChatMessage[], minVerbatimTailTurns: number): number {
  const safeTail = Math.max(2, Math.floor(minVerbatimTailTurns));
  if (messages.length <= safeTail) return -1;
  let endIdx = messages.length - safeTail - 1;
  // Never split a user/assistant pair across the compaction boundary.
  if (endIdx >= 0 && messages[endIdx].role === 'user' && messages[endIdx + 1]?.role === 'assistant') {
    endIdx -= 1;
  }
  return endIdx;
}

function computeFallbackVerbatimCount(
  messages: ChatMessage[],
  usableInputBudget: number,
  provider: ReturnType<typeof getProviderFromModelId>,
): number {
  const tailBudget = Math.max(512, Math.floor(usableInputBudget * 0.65));
  let used = 0;
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const tok = estimateTextTokens(messages[i].text || messages[i].partialText || '', provider) + 6;
    if (count >= 2 && used + tok > tailBudget) break;
    used += tok;
    count += 1;
  }
  return count;
}

interface SummarizeBlockOutcome {
  ok: boolean;
  verificationStatus: CompactionVerificationStatus | 'failed';
  parsed?: StructuredCompactionSummary;
  renderedMarkdown: string;
  verification: CompactionVerificationResult;
  costUsd: number;
  promptTokens: number;
  completionTokens: number;
  usedModel: string;
  error?: string;
}

async function summarizeWithVerificationAndRetry(params: {
  councilId: string;
  rawText: string;
  rawTokensReplaced: number;
  pinnedItems: PinnedMemoryRecord[];
  requiredCitationIds: string[];
  summarizerModel: string;
  thinkingLevel: ThinkingLevelOption;
  callModel: (p: ModelGenerationParams) => Promise<ModelGenerationResult>;
  usesCustomCallModel: boolean;
  signal?: AbortSignal;
  label: string;
}): Promise<SummarizeBlockOutcome> {
  const pinnedBlock =
    params.pinnedItems.length > 0
      ? `ACTIVE PINNED MEMORY ANCHORS (must preserve verbatim):\n${params.pinnedItems
          .map((p) => `- [${p.kind}] ${p.title}: ${p.content}`)
          .join('\n')}`
      : '';
  const citListBlock =
    params.requiredCitationIds.length > 0
      ? `REQUIRED CITATION / ARTIFACT IDs (every ID below MUST appear in sources/citations):\n${params.requiredCitationIds.join(', ')}`
      : '';

  const basePrompt = [
    pinnedBlock,
    citListBlock,
    'RAW HISTORY TO COMPACT:',
    params.rawText,
  ]
    .filter(Boolean)
    .join('\n\n');

  let totalCostUsd = 0;
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let usedModel = params.summarizerModel;
  let lastVerification: CompactionVerificationResult = {
    ok: false,
    schemaValid: false,
    schemaErrors: ['Not attempted'],
    missingPinnedAnchors: [],
    missingCitationIds: params.requiredCitationIds,
    missingNumbers: [],
    compressionRatio: 1,
    summaryTokens: 0,
    rawTokensReplaced: params.rawTokensReplaced,
    reasons: ['Compaction not attempted.'],
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    checkSessionBudgetOrThrow(params.councilId);

    const deficitNote =
      attempt === 0
        ? ''
        : [
            '\n\nCORRECTION REQUIRED — YOUR PREVIOUS COMPACTION FAILED VERIFICATION:',
            lastVerification.schemaErrors.length > 0
              ? `- Schema errors: ${lastVerification.schemaErrors.join('; ')}`
              : '',
            lastVerification.missingCitationIds.length > 0
              ? `- Missing citation/artifact IDs (MUST include verbatim): ${lastVerification.missingCitationIds.join(', ')}`
              : '',
            lastVerification.missingPinnedAnchors.length > 0
              ? `- Missing pinned anchor terms (MUST include verbatim): ${lastVerification.missingPinnedAnchors.join(', ')}`
              : '',
            lastVerification.missingNumbers.length > 0
              ? `- Missing pinned numeric claims (MUST include verbatim): ${lastVerification.missingNumbers.join(', ')}`
              : '',
            'Regenerate the complete valid JSON now fixing every deficit above without inventing any facts.',
          ]
            .filter(Boolean)
            .join('\n');

    let res: ModelGenerationResult;
    try {
      res = await params.callModel({
        model: params.summarizerModel,
        thinkingLevel: params.thinkingLevel,
        systemInstruction: buildCompactionSystemPrompt(),
        contents: `${basePrompt}${deficitNote}`,
        responseMimeType: 'application/json',
        maxOutputTokens: Math.min(4_096, resolveModelWindowAndPricing(params.summarizerModel).outputTokenLimit),
        signal: params.signal,
        agentName: 'compactor',
        stage: 'compaction',
        bypassCache: true,
        idempotencyKey: `cmp:${params.councilId}:${params.label}:a${attempt}`,
      });
    } catch (err) {
      if (err instanceof BudgetExceededError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        verificationStatus: 'failed',
        renderedMarkdown: '',
        verification: {
          ...lastVerification,
          ok: false,
          reasons: [`Summarizer call failed: ${msg}`],
        },
        costUsd: totalCostUsd,
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
        usedModel,
        error: msg,
      };
    }

    usedModel = res.usedModel || params.summarizerModel;
    const provider = getProviderFromModelId(usedModel);
    const promptTok = res.usage?.promptTokens ?? estimateTextTokens(basePrompt + deficitNote, provider);
    const completionTok = res.usage?.completionTokens ?? estimateTextTokens(res.text, provider);
    const { estimatedCostUsd } = estimateCallCostUsd({
      provider,
      model: usedModel,
      promptTokens: promptTok,
      completionTokens: completionTok,
      cachedTokens: res.usage?.cachedTokens ?? 0,
    });
    totalPromptTokens += promptTok;
    totalCompletionTokens += completionTok;
    totalCostUsd += estimatedCostUsd;

    if (params.usesCustomCallModel) {
      recordSessionLlmUsage({
        councilId: params.councilId,
        provider,
        model: usedModel,
        agentName: 'compactor',
        stage: 'compaction',
        idempotencyKey: `cmp:${params.councilId}:${params.label}:a${attempt}`,
        usage: {
          promptTokens: promptTok,
          completionTokens: completionTok,
          cachedTokens: res.usage?.cachedTokens ?? 0,
          totalTokens: promptTok + completionTok,
          estimated: !res.usage,
        },
      });
    }

    const repairedCheck = parseAndValidateStructuredJson(
      res.text,
      StructuredCompactionSummarySchema,
    );
    const parsedJson = repairedCheck.ok ? repairedCheck.data : parseJsonObjectSafely(res.text);
    const checked = verifyCompactionSummary({
      rawCandidate: parsedJson,
      rawSourceText: params.rawText,
      rawTokensReplaced: params.rawTokensReplaced,
      providerModel: usedModel,
      pinnedItems: params.pinnedItems,
      requiredCitationIds: params.requiredCitationIds,
    });
    lastVerification = checked.verification;

    if (checked.verification.ok && checked.parsed) {
      return {
        ok: true,
        verificationStatus: attempt === 0 ? 'verified' : 'retried_verified',
        parsed: checked.parsed,
        renderedMarkdown: checked.renderedMarkdown,
        verification: checked.verification,
        costUsd: Math.round(totalCostUsd * 1_000_000) / 1_000_000,
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
        usedModel,
      };
    }
  }

  return {
    ok: false,
    verificationStatus: 'failed',
    renderedMarkdown: '',
    verification: lastVerification,
    costUsd: Math.round(totalCostUsd * 1_000_000) / 1_000_000,
    promptTokens: totalPromptTokens,
    completionTokens: totalCompletionTokens,
    usedModel,
    error: lastVerification.reasons.join(' | '),
  };
}

export async function rollupHierarchicalSummaries(params: {
  councilId: string;
  branchId: string;
  scope: 'chat' | 'board';
  summarizerModel: string;
  maxActiveSummaries?: number;
  layer3MaxTokens?: number;
  pinnedItems: PinnedMemoryRecord[];
  thinkingLevel: ThinkingLevelOption;
  callModel: (p: ModelGenerationParams) => Promise<ModelGenerationResult>;
  usesCustomCallModel: boolean;
  signal?: AbortSignal;
}): Promise<CompactionSummaryRecord | null> {
  const maxActive = Math.max(2, params.maxActiveSummaries ?? 4);
  const maxTokens = Math.max(1024, params.layer3MaxTokens ?? 16_000);
  const MAX_ROLLUP_ITERATIONS = 5;
  let lastRolled: CompactionSummaryRecord | null = null;
  let previousTotalTok = Number.POSITIVE_INFINITY;

  for (let iter = 0; iter < MAX_ROLLUP_ITERATIONS; iter += 1) {
    const active = listCompactionSummaries(params.councilId, {
      branchId: params.branchId,
      scope: params.scope,
      includeSuperseded: false,
    });
    const totalTok = active.reduce((sum, s) => sum + s.tokenEstimate, 0);
    if (active.length <= maxActive && totalTok <= maxTokens) break;
    if (active.length < 2) break;
    if (iter > 0 && active.length <= maxActive && totalTok >= previousTotalTok) break;
    previousTotalTok = totalTok;

    // Roll up the oldest contiguous batch of active summaries (at least 2).
    const batchCount = Math.min(active.length, Math.max(2, Math.min(4, active.length - 1)));
    const children = active.slice(0, batchCount);
    const nextLevel = children.reduce((mx, c) => Math.max(mx, c.level), 0) + 1;
    const startSeq = children[0].startSeq;
    const endSeq = children[children.length - 1].endSeq;
    const combinedText = children
      .map((c) => `[Summary ${c.id} | #${c.startSeq}-#${c.endSeq} | L${c.level}]\n${c.renderedMarkdown}`)
      .join('\n\n');
    const rawTokensReplaced = children.reduce((sum, c) => sum + c.tokenEstimate, 0);
    const requiredCitations = extractCitationIdsFromText(combinedText, 40);

    const outcome = await summarizeWithVerificationAndRetry({
      councilId: params.councilId,
      rawText: combinedText,
      rawTokensReplaced,
      pinnedItems: params.pinnedItems,
      requiredCitationIds: requiredCitations,
      summarizerModel: params.summarizerModel,
      thinkingLevel: params.thinkingLevel,
      callModel: params.callModel,
      usesCustomCallModel: params.usesCustomCallModel,
      signal: params.signal,
      label: `rollup-${params.scope}-${startSeq}-${endSeq}-L${nextLevel}`,
    });

    if (!outcome.ok || !outcome.parsed || outcome.verificationStatus === 'failed') {
      break;
    }

    const renderedWithHeader = renderCompactionSummaryMarkdown(outcome.parsed, {
      scope: params.scope,
      startSeq,
      endSeq,
      level: nextLevel,
    });

    lastRolled = insertCompactionSummary({
      councilId: params.councilId,
      branchId: params.branchId,
      scope: params.scope,
      level: nextLevel,
      startSeq,
      endSeq,
      childSummaryIds: children.map((c) => c.id),
      structured: outcome.parsed as unknown as Record<string, unknown>,
      renderedMarkdown: renderedWithHeader,
      tokenEstimate: estimateTextTokens(renderedWithHeader, getProviderFromModelId(outcome.usedModel)),
      rawTokensReplaced: children.reduce((sum, c) => sum + c.rawTokensReplaced, 0),
      summarizerModel: outcome.usedModel,
      verificationStatus: outcome.verificationStatus,
      verification: outcome.verification as unknown as Record<string, unknown>,
      costUsd: outcome.costUsd,
      promptTokens: outcome.promptTokens,
      completionTokens: outcome.completionTokens,
    });
  }

  return lastRolled;
}

export async function runSessionCompaction(
  params: RunSessionCompactionParams,
): Promise<RunSessionCompactionResult> {
  const scope = params.scope ?? 'chat';
  const branchId = params.branchId ?? 'main';
  const settings = getSessionCompactionSettings(params.councilId);
  const pinnedItems = listPinnedMemory(params.councilId, { activeOnly: true });
  const activeSummaries = listCompactionSummaries(params.councilId, {
    branchId,
    scope,
    includeSuperseded: false,
  });
  const compactedUpToSeq = activeSummaries.reduce((mx, s) => Math.max(mx, s.endSeq), 0);

  const loadUncompactedBoardMessages = (): ChatMessage[] => {
    const collected: ChatMessage[] = [];
    let beforeSeq: number | null = null;
    while (true) {
      const page = getBoardMessagesPage(params.councilId, { limit: 500, beforeSeq });
      if (page.messages.length === 0) break;
      let hitCompactedBoundary = false;
      for (let i = page.messages.length - 1; i >= 0; i -= 1) {
        const b = page.messages[i];
        if (b.seq <= compactedUpToSeq) {
          hitCompactedBoundary = true;
          break;
        }
        collected.push({
          id: `board-${b.seq}`,
          role: 'assistant' as const,
          text: `[#${b.channel}] ${b.author}: ${b.text}`,
          timestamp: b.timestamp,
          seq: b.seq,
        });
      }
      if (hitCompactedBoundary || !page.hasMore || page.nextBeforeSeq === null) break;
      beforeSeq = page.nextBeforeSeq;
    }
    collected.reverse();
    return collected;
  };

  const rawMessages: ChatMessage[] =
    scope === 'board'
      ? loadUncompactedBoardMessages()
      : getAllChatMessagesForBranch(params.councilId, branchId).filter(
          (m) => (m.seq ?? 0) > compactedUpToSeq,
        );

  const minTail = params.minVerbatimTailTurns ?? 6;
  const activeProvider = getProviderFromModelId(params.activeModel);
  const summarizerModel = selectSummarizerModel({
    sessionSummarizerModel: settings.summarizerModel,
    explicitSummarizerModel: params.summarizerModel,
    activeModel: params.activeModel,
    catalog: params.catalog,
  });
  const targetRatio = params.targetRatio ?? settings.tokenBudgetRatio;
  const systemTokens =
    typeof params.systemTokens === 'number'
      ? params.systemTokens
      : estimateTextTokens(loadCouncilSessionFromDb(params.councilId)?.researchBrief || '', activeProvider) + 250;
  const activeBudget = computeContextBudget({
    model: params.activeModel,
    tokenBudgetRatio: targetRatio,
    systemTokens,
    pinnedTokens: pinnedItems.reduce((sum, p) => sum + p.tokenEstimate, 0),
    summaryTokens: activeSummaries.reduce((sum, s) => sum + s.tokenEstimate, 0),
    recentTokens: rawMessages.reduce(
      (sum, m) => sum + estimateTextTokens(m.text || m.partialText || '', activeProvider) + 6,
      0,
    ),
  });

  if (!params.force && !activeBudget.shouldCompact) {
    return {
      compacted: false,
      status: 'skipped',
      verificationStatus: 'skipped',
      fallbackWindow: false,
      rawHistoryPreserved: true,
      costUsd: 0,
      promptTokens: 0,
      completionTokens: 0,
      summarizerModel,
      budget: activeBudget,
    };
  }

  const endIdx = findSafeCompactEndIndex(rawMessages, minTail);
  if (endIdx < 0) {
    // Even if no raw range is large enough to compact, check if summaries themselves should roll up.
    const callModel = params.callModel ?? callGeminiWithThinkingFallback;
    if (!params.skipRollup && activeSummaries.length >= Math.max(2, params.maxActiveSummaries ?? 4)) {
      try {
        const rolled = await rollupHierarchicalSummaries({
          councilId: params.councilId,
          branchId,
          scope,
          summarizerModel,
          maxActiveSummaries: params.maxActiveSummaries,
          layer3MaxTokens: params.layer3MaxTokens ?? Math.min(16_000, Math.floor(activeBudget.usableInputBudget * 0.2)),
          pinnedItems,
          thinkingLevel: params.thinkingLevel ?? 'LOW',
          callModel,
          usesCustomCallModel: Boolean(params.callModel),
          signal: params.signal,
        });
        if (rolled) {
          return {
            compacted: true,
            status: 'compacted',
            verificationStatus: rolled.verificationStatus,
            rolledUpSummary: rolled,
            summary: rolled,
            fallbackWindow: false,
            rawHistoryPreserved: true,
            costUsd: rolled.costUsd,
            promptTokens: rolled.promptTokens,
            completionTokens: rolled.completionTokens,
            summarizerModel: rolled.summarizerModel,
            budget: activeBudget,
          };
        }
      } catch (err) {
        if (err instanceof BudgetExceededError) {
          return {
            compacted: false,
            status: 'failed',
            verificationStatus: 'failed',
            fallbackWindow: true,
            rawHistoryPreserved: true,
            fallbackWindowMessageCount: computeFallbackVerbatimCount(
              rawMessages,
              activeBudget.usableInputBudget,
              activeProvider,
            ),
            costUsd: 0,
            promptTokens: 0,
            completionTokens: 0,
            summarizerModel,
            warning: err.message,
            budget: activeBudget,
          };
        }
      }
    }
    return {
      compacted: false,
      status: 'skipped',
      verificationStatus: 'skipped',
      fallbackWindow: false,
      rawHistoryPreserved: true,
      costUsd: 0,
      promptTokens: 0,
      completionTokens: 0,
      summarizerModel,
      budget: activeBudget,
    };
  }

  const messagesToCompact = rawMessages.slice(0, endIdx + 1);
  const startSeq = messagesToCompact[0].seq ?? 1;
  const endSeq = messagesToCompact[messagesToCompact.length - 1].seq ?? startSeq;
  const summarizerProvider = getProviderFromModelId(summarizerModel);
  const summarizerBudget = computeContextBudget({ model: summarizerModel });
  const maxChunkTokens = Math.max(1_024, Math.floor(summarizerBudget.usableInputBudget * 0.6));
  const chunks = splitMessagesIntoTokenChunks(messagesToCompact, maxChunkTokens, summarizerProvider);

  const callModel = params.callModel ?? callGeminiWithThinkingFallback;
  const usesCustomCallModel = Boolean(params.callModel);
  const thinkingLevel = params.thinkingLevel ?? 'LOW';

  try {
    checkSessionBudgetOrThrow(params.councilId);
  } catch (err) {
    return {
      compacted: false,
      status: 'failed',
      verificationStatus: 'failed',
      fallbackWindow: true,
      rawHistoryPreserved: true,
      fallbackWindowMessageCount: computeFallbackVerbatimCount(
        rawMessages,
        activeBudget.usableInputBudget,
        activeProvider,
      ),
      costUsd: 0,
      promptTokens: 0,
      completionTokens: 0,
      summarizerModel,
      warning: err instanceof Error ? err.message : 'Compaction deferred — budget cap reached.',
      budget: activeBudget,
    };
  }

  let totalCostUsd = 0;
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  const pendingSummaries: Array<{
    cStart: number;
    cEnd: number;
    parsed: StructuredCompactionSummary;
    renderedWithHeader: string;
    rawTokensReplaced: number;
    outcome: SummarizeBlockOutcome;
  }> = [];
  let lastOutcome: SummarizeBlockOutcome | undefined;

  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    const cStart = chunk[0].seq ?? startSeq;
    const cEnd = chunk[chunk.length - 1].seq ?? endSeq;
    const rawText = formatMessagesForCompaction(chunk);
    const rawTokensReplaced = chunk.reduce(
      (sum, m) => sum + estimateTextTokens(m.text || m.partialText || '', activeProvider) + 6,
      0,
    );
    const requiredCitations = extractCitationIdsFromText(rawText, 40);

    let outcome: SummarizeBlockOutcome;
    try {
      outcome = await summarizeWithVerificationAndRetry({
        councilId: params.councilId,
        rawText,
        rawTokensReplaced,
        pinnedItems,
        requiredCitationIds: requiredCitations,
        summarizerModel,
        thinkingLevel,
        callModel,
        usesCustomCallModel,
        signal: params.signal,
        label: `${scope}-${cStart}-${cEnd}-c${i}`,
      });
    } catch (err) {
      return {
        compacted: false,
        status: 'failed',
        verificationStatus: 'failed',
        fallbackWindow: true,
        rawHistoryPreserved: true,
        fallbackWindowMessageCount: computeFallbackVerbatimCount(
          rawMessages,
          activeBudget.usableInputBudget,
          activeProvider,
        ),
        costUsd: totalCostUsd,
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
        summarizerModel,
        warning: err instanceof Error ? err.message : 'Compaction deferred — using recent window',
        budget: activeBudget,
      };
    }

    lastOutcome = outcome;
    totalCostUsd += outcome.costUsd;
    totalPromptTokens += outcome.promptTokens;
    totalCompletionTokens += outcome.completionTokens;

    if (!outcome.ok || !outcome.parsed || outcome.verificationStatus === 'failed') {
      // Fail closed: NEVER commit partial chunks or replace raw history when verification fails after retry.
      return {
        compacted: false,
        status: 'failed',
        verificationStatus: 'failed',
        verification: outcome.verification,
        fallbackWindow: true,
        rawHistoryPreserved: true,
        fallbackWindowMessageCount: computeFallbackVerbatimCount(
          rawMessages,
          activeBudget.usableInputBudget,
          activeProvider,
        ),
        costUsd: Math.round(totalCostUsd * 1_000_000) / 1_000_000,
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
        summarizerModel: outcome.usedModel,
        warning: 'Compaction deferred — using recent window',
        budget: activeBudget,
      };
    }

    const renderedWithHeader = renderCompactionSummaryMarkdown(outcome.parsed, {
      scope,
      startSeq: cStart,
      endSeq: cEnd,
      level: 0,
    });
    pendingSummaries.push({
      cStart,
      cEnd,
      parsed: outcome.parsed,
      renderedWithHeader,
      rawTokensReplaced,
      outcome,
    });
  }

  // Commit all verified chunk summaries atomically so a later failure never leaves partial rows.
  const createdLeaves: CompactionSummaryRecord[] = runInTransaction((db) =>
    pendingSummaries.map((entry) =>
      insertCompactionSummary({
        councilId: params.councilId,
        branchId,
        scope,
        level: 0,
        startSeq: entry.cStart,
        endSeq: entry.cEnd,
        structured: entry.parsed as unknown as Record<string, unknown>,
        renderedMarkdown: entry.renderedWithHeader,
        tokenEstimate: estimateTextTokens(entry.renderedWithHeader, activeProvider),
        rawTokensReplaced: entry.rawTokensReplaced,
        summarizerModel: entry.outcome.usedModel,
        verificationStatus: entry.outcome.verificationStatus as CompactionVerificationStatus,
        verification: entry.outcome.verification as unknown as Record<string, unknown>,
        costUsd: entry.outcome.costUsd,
        promptTokens: entry.outcome.promptTokens,
        completionTokens: entry.outcome.completionTokens,
        db,
      }),
    ),
  );

  let rolledUpSummary: CompactionSummaryRecord | undefined;
  const layer3MaxTokens =
    params.layer3MaxTokens ?? Math.min(16_000, Math.floor(activeBudget.usableInputBudget * 0.2));

  if (!params.skipRollup) {
    try {
      const rolled = await rollupHierarchicalSummaries({
        councilId: params.councilId,
        branchId,
        scope,
        summarizerModel,
        maxActiveSummaries: params.maxActiveSummaries,
        layer3MaxTokens,
        pinnedItems,
        thinkingLevel,
        callModel,
        usesCustomCallModel,
        signal: params.signal,
      });
      if (rolled) {
        rolledUpSummary = rolled;
        totalCostUsd += rolled.costUsd;
        totalPromptTokens += rolled.promptTokens;
        totalCompletionTokens += rolled.completionTokens;
      }
    } catch {
      // Leave verified leaf summaries intact if optional roll-up defers (e.g., budget cap).
    }
  }

  const finalSummary = rolledUpSummary ?? createdLeaves[createdLeaves.length - 1];
  const updatedSummaries = listCompactionSummaries(params.councilId, {
    branchId,
    scope,
    includeSuperseded: false,
  });
  const updatedTail = rawMessages.slice(endIdx + 1);
  const postBudget = computeContextBudget({
    model: params.activeModel,
    tokenBudgetRatio: targetRatio,
    pinnedTokens: pinnedItems.reduce((sum, p) => sum + p.tokenEstimate, 0),
    summaryTokens: updatedSummaries.reduce((sum, s) => sum + s.tokenEstimate, 0),
    recentTokens: updatedTail.reduce(
      (sum, m) => sum + estimateTextTokens(m.text || m.partialText || '', activeProvider) + 6,
      0,
    ),
  });

  return {
    compacted: true,
    status: 'compacted',
    verificationStatus: lastOutcome?.verificationStatus ?? 'verified',
    summary: finalSummary,
    ...(rolledUpSummary ? { rolledUpSummary } : {}),
    verification: lastOutcome?.verification,
    fallbackWindow: false,
    rawHistoryPreserved: true,
    costUsd: Math.round(totalCostUsd * 1_000_000) / 1_000_000,
    promptTokens: totalPromptTokens,
    completionTokens: totalCompletionTokens,
    summarizerModel: finalSummary?.summarizerModel ?? summarizerModel,
    budget: postBudget,
  };
}
