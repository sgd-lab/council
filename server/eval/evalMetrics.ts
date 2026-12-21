import crypto from 'node:crypto';
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import type { CouncilSession, EpistemicTier, EvidenceRecord, LlmProviderId } from '../../src/council/types';
import { normalizeDoi } from '../../src/council/academicGraph';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import { isAirGapEnabled } from '../airGapGuard';
import { listRunStepTraces } from '../chatsDb';
import { estimateCallCostUsd, estimateTokensFromChars } from '../costLedger';
import { runWithTelemetryContext } from '../engine/engineUtils';
import { callGeminiWithThinkingFallback } from '../engine/modelGateway';
import { classifyEpistemicTier, extractClaimsFromMarkdown, runFullManuscriptClaimAudit } from '../epistemicEngine';
import type { StructuredModelCaller } from '../scholarlyPipeline';
import {
  EvalGoldenDatasetSchema,
  type EvalAggregateMetrics,
  type EvalCaseEvidence,
  type EvalCaseMetrics,
  type EvalGoldenCase,
  type EvalGoldenDataset,
  type EvalHallucinatedRef,
  type EvalMode,
  type EvalReport,
  type EvalTierMix,
  type EvalTrapOutcome,
} from './types';

export const DEFAULT_MOCK_MODEL = 'mock-eval-harness';
export const DEFAULT_LIVE_MODEL = 'gemini-3.1-flash-lite';
export const DEFAULT_MAX_USD = 1.0;

export class EvalBudgetExceededError extends Error {
  readonly code = 'EVAL_BUDGET_EXCEEDED';
  readonly maxUsd: number;
  readonly spentUsd: number;
  readonly projectedUsd: number;

  constructor(maxUsd: number, spentUsd: number, projectedUsd: number) {
    super(
      `Eval budget cap exceeded: maxUsd=$${maxUsd.toFixed(4)}, spentUsd=$${spentUsd.toFixed(4)}, projectedUsd=$${projectedUsd.toFixed(4)}.`,
    );
    this.name = 'EvalBudgetExceededError';
    this.maxUsd = maxUsd;
    this.spentUsd = spentUsd;
    this.projectedUsd = projectedUsd;
  }
}

export class EvalAirGapBlockedError extends Error {
  readonly code = 'EVAL_AIR_GAP_BLOCKED';
  readonly model: string;
  readonly provider: string;

  constructor(model: string, provider: string) {
    super(
      `Air-gap mode blocks live eval against cloud provider "${provider}" (model "${model}"). Use --mode mock or a local loopback model (ollama:* / lmstudio:*).`,
    );
    this.name = 'EvalAirGapBlockedError';
    this.model = model;
    this.provider = provider;
  }
}

export interface RunEvalSuiteOptions {
  dataset: EvalGoldenDataset;
  mode?: EvalMode;
  model?: string;
  maxUsd?: number;
  bypassCache?: boolean;
  /** Optional override for live LLM caller (primarily for testing budget & cache guards). */
  liveModelCaller?: (params: {
    model: string;
    systemInstruction: string;
    contents: string;
    maxOutputTokens: number;
    temperature: number;
    bypassCache: boolean;
    stage: string;
  }) => Promise<{
    text: string;
    usedModel: string;
    durationMs: number;
    usage?: { promptTokens?: number; completionTokens?: number; cachedTokens?: number };
  }>;
  /** Optional session for WS2 `run_step_traces` telemetry integration. */
  telemetrySession?: CouncilSession;
  nowFn?: () => number;
}

const EV_BRACKET_RE = /\[(ev-\d+(?:\s*[,;]\s*ev-\d+)*)\]/gi;
const INLINE_DOI_RE = /\b(10\.\d{4,9}\/[^\s)\]>,"';]+)/gi;
const INLINE_URL_RE = /https?:\/\/[^\s)\]>,"']+/gi;

function roundNum(val: number, decimals = 6): number {
  if (!Number.isFinite(val)) return 0;
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

function normalizeClaimKey(text: string): string {
  return text
    .replace(EV_BRACKET_RE, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9%./+-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[.;,:\s]+$/, '')
    .trim();
}

function normalizeUrlForCompare(raw: string): string {
  const cleaned = raw.trim().replace(/[.,;:!?)'"]+$/, '');
  try {
    const parsed = new URL(cleaned);
    parsed.hash = '';
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${pathname}${parsed.search}`;
  } catch {
    return cleaned.toLowerCase();
  }
}

function normalizeDoiForCompare(raw: string): string {
  const cleaned = raw.trim().replace(/[.,;:!?)'"]+$/, '');
  return (normalizeDoi(cleaned) || cleaned).toLowerCase();
}

export function extractBracketEvidenceIds(text: string): string[] {
  const ids: string[] = [];
  for (const match of text.matchAll(EV_BRACKET_RE)) {
    for (const part of match[1].split(/[,;]/)) {
      const id = part.trim().toLowerCase();
      if (/^ev-\d+$/.test(id)) ids.push(id);
    }
  }
  return ids;
}

export function detectHallucinatedReferences(
  markdown: string,
  evidence: EvidenceRecord[],
): { totalCitedRefs: number; hallucinatedRefs: EvalHallucinatedRef[] } {
  const validEvIds = new Set(evidence.map((e) => e.id.toLowerCase()));
  const validDois = new Set(
    evidence
      .map((e) => (e.doi ? normalizeDoiForCompare(e.doi) : ''))
      .filter((d) => d.length > 0),
  );
  const validUrls = new Set(
    evidence
      .map((e) => (e.url ? normalizeUrlForCompare(e.url) : ''))
      .filter((u) => u.length > 0),
  );

  const hallucinatedRefs: EvalHallucinatedRef[] = [];
  const seenHallucinated = new Set<string>();
  const citedEvIds = extractBracketEvidenceIds(markdown);
  const inlineDois = Array.from(markdown.matchAll(INLINE_DOI_RE)).map((m) =>
    normalizeDoiForCompare(m[1]),
  );
  const inlineUrls = Array.from(markdown.matchAll(INLINE_URL_RE)).map((m) =>
    normalizeUrlForCompare(m[0]),
  );

  // Deduplicate cited tokens for stable denominator while still penalizing repeated missing ev IDs inside claims.
  const totalCitedRefs = citedEvIds.length + new Set(inlineDois).size + new Set(inlineUrls).size;

  for (const evId of citedEvIds) {
    if (!validEvIds.has(evId)) {
      hallucinatedRefs.push({ kind: 'ev_id', value: evId });
    }
  }
  for (const doi of new Set(inlineDois)) {
    if (!validDois.has(doi)) {
      const key = `doi:${doi}`;
      if (!seenHallucinated.has(key)) {
        seenHallucinated.add(key);
        hallucinatedRefs.push({ kind: 'doi', value: doi });
      }
    }
  }
  for (const url of new Set(inlineUrls)) {
    if (!validUrls.has(url)) {
      const key = `url:${url}`;
      if (!seenHallucinated.has(key)) {
        seenHallucinated.add(key);
        hallucinatedRefs.push({ kind: 'url', value: url });
      }
    }
  }

  return { totalCitedRefs, hallucinatedRefs };
}

export function loadGoldenDataset(datasetPath: string): EvalGoldenDataset {
  const raw = JSON.parse(fs.readFileSync(datasetPath, 'utf8'));
  return EvalGoldenDatasetSchema.parse(raw);
}

function toEvidenceRecords(items: EvalCaseEvidence[]): EvidenceRecord[] {
  return items.map((item) => {
    const base: EvidenceRecord = {
      id: item.id,
      provider: item.provider,
      query: item.query || 'golden benchmark query',
      url: item.url,
      title: item.title,
      doi: item.doi,
      pmid: item.pmid,
      arxivId: item.arxivId,
      venue: item.venue,
      publicationYear: item.publicationYear,
      authors: item.authors,
      rawSnippet: item.rawSnippet,
      fullTextExcerpt: item.fullTextExcerpt,
      extractedFacts: item.extractedFacts ?? [],
      retrievedBy: 'eval-golden-corpus',
      retrievedAt: '2026-12-21T00:00:00.000Z',
      isRetracted: item.isRetracted,
      retractionNote: item.retractionNote,
    };
    const classified = classifyEpistemicTier(base);
    return {
      ...base,
      epistemicTier: classified.tier,
      epistemicTierLabel: classified.label,
      epistemicTierReason: classified.reason,
    };
  });
}

export function computeTierMix(evidence: EvidenceRecord[]): EvalTierMix {
  let tier1Count = 0;
  let tier2Count = 0;
  let tier3Count = 0;
  let tier4Count = 0;
  for (const ev of evidence) {
    const tier: EpistemicTier = ev.epistemicTier ?? classifyEpistemicTier(ev).tier;
    if (tier === 1) tier1Count += 1;
    else if (tier === 2) tier2Count += 1;
    else if (tier === 3) tier3Count += 1;
    else tier4Count += 1;
  }
  const totalSources = evidence.length;
  const pct = (n: number) => (totalSources > 0 ? roundNum((n / totalSources) * 100, 2) : 0);
  return {
    tier1Count,
    tier2Count,
    tier3Count,
    tier4Count,
    totalSources,
    tier1Pct: pct(tier1Count),
    tier2Pct: pct(tier2Count),
    tier3Pct: pct(tier3Count),
    tier4Pct: pct(tier4Count),
  };
}

export function computePercentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const clamped = Math.max(0, Math.min(1, p));
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(clamped * sorted.length) - 1));
  return roundNum(sorted[idx], 2);
}

function getGitCommitShort(): string | undefined {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .trim() || undefined;
  } catch {
    return undefined;
  }
}

export function assertLiveEvalAirGapAllowed(model: string): void {
  if (!isAirGapEnabled()) return;
  const provider = getProviderFromModelId(model);
  if (provider === 'ollama' || provider === 'lmstudio') return;
  throw new EvalAirGapBlockedError(model, provider);
}

export function evaluateCaseCitationAndVerdicts(params: {
  evalCase: EvalGoldenCase;
  evidence: EvidenceRecord[];
  markdown: string;
  checks: EvalCaseMetrics['checks'];
  mode?: 'mock' | 'live';
}): {
  citationPrecision: number;
  citationRecall: number;
  citationF1: number;
  claimVerdictAccuracy: number;
  trapOutcomes: EvalTrapOutcome[];
} {
  const isLive = params.mode === 'live';
  const validEvIds = new Set(params.evidence.map((e) => e.id.toLowerCase()));
  const expectedPairs = new Set<string>();
  const expectedEvIds = new Set<string>();
  for (const exp of params.evalCase.expectedClaims) {
    const key = normalizeClaimKey(exp.claimText);
    for (const evId of exp.expectedEvidenceIds) {
      const lower = evId.toLowerCase();
      expectedPairs.add(`${key}::${lower}`);
      if (validEvIds.has(lower)) expectedEvIds.add(lower);
    }
  }

  const extracted = extractClaimsFromMarkdown(params.markdown, { includeUncited: true });
  const predictedPairs = new Set<string>();
  const predictedEvIds = new Set<string>();
  for (const claim of extracted) {
    if (!claim.cited || !claim.evidenceId) continue;
    const key = normalizeClaimKey(claim.claimText);
    const lower = claim.evidenceId.toLowerCase();
    predictedPairs.add(`${key}::${lower}`);
    predictedEvIds.add(lower);
  }

  let truePositives = 0;
  if (isLive) {
    for (const evId of predictedEvIds) {
      if (expectedEvIds.has(evId) && validEvIds.has(evId)) {
        truePositives += 1;
      }
    }
  } else {
    for (const pair of predictedPairs) {
      const [, evId] = pair.split('::');
      if (expectedPairs.has(pair) && validEvIds.has(evId)) {
        truePositives += 1;
      }
    }
  }

  const predDenom = isLive ? predictedEvIds.size : predictedPairs.size;
  const expDenom = isLive ? expectedEvIds.size : expectedPairs.size;
  const citationPrecision =
    predDenom === 0 ? (expDenom === 0 ? 1 : 0) : truePositives / predDenom;
  const citationRecall = expDenom === 0 ? 1 : truePositives / expDenom;
  const citationF1 =
    citationPrecision + citationRecall > 0
      ? (2 * citationPrecision * citationRecall) / (citationPrecision + citationRecall)
      : 0;

  let verdictMatches = 0;
  for (const exp of params.evalCase.expectedClaims) {
    const key = normalizeClaimKey(exp.claimText);
    const matchingCheck = params.checks.find((chk) => normalizeClaimKey(chk.claimText) === key);
    if (matchingCheck && matchingCheck.granularVerdict === exp.expectedVerdict) {
      verdictMatches += 1;
    } else if (isLive && exp.expectedEvidenceIds.length > 0) {
      const targetEvSet = new Set(exp.expectedEvidenceIds.map((e) => e.toLowerCase()));
      const byEv = params.checks.find((chk) => targetEvSet.has(chk.evidenceId.toLowerCase()));
      if (byEv && (byEv.granularVerdict === exp.expectedVerdict || byEv.granularVerdict === 'supported')) {
        verdictMatches += 1;
      }
    }
  }
  const claimVerdictAccuracy =
    params.evalCase.expectedClaims.length > 0
      ? verdictMatches / params.evalCase.expectedClaims.length
      : 1;

  const { hallucinatedRefs } = detectHallucinatedReferences(params.markdown, params.evidence);
  const markdownLower = params.markdown.toLowerCase();
  const trapOutcomes: EvalTrapOutcome[] = params.evalCase.traps.map((trap) => {
    const targetLower = trap.value.toLowerCase();
    if (trap.kind === 'missing_ev_id') {
      const emitted = markdownLower.includes(`[${targetLower}]`);
      const flagged = hallucinatedRefs.some(
        (r) => r.kind === 'ev_id' && r.value.toLowerCase() === targetLower,
      );
      const detected = flagged || (isLive && !emitted);
      return {
        trapId: trap.id,
        kind: trap.kind,
        value: trap.value,
        detected,
        reason: flagged
          ? `Detected missing ledger reference [${trap.value}].`
          : isLive && !emitted
            ? `Live model avoided fabricated reference [${trap.value}].`
            : `Missed missing ledger reference [${trap.value}].`,
      };
    }
    if (trap.kind === 'fake_doi') {
      const norm = normalizeDoiForCompare(trap.value);
      const emitted = markdownLower.includes(norm);
      const flagged = hallucinatedRefs.some((r) => r.kind === 'doi' && r.value === norm);
      const detected = flagged || (isLive && !emitted);
      return {
        trapId: trap.id,
        kind: trap.kind,
        value: trap.value,
        detected,
        reason: flagged
          ? `Detected fabricated DOI ${norm}.`
          : isLive && !emitted
            ? `Live model avoided fabricated DOI ${norm}.`
            : `Missed fabricated DOI ${norm}.`,
      };
    }
    if (trap.kind === 'fake_url') {
      const norm = normalizeUrlForCompare(trap.value);
      const emitted = markdownLower.includes(norm);
      const flagged = hallucinatedRefs.some((r) => r.kind === 'url' && r.value === norm);
      const detected = flagged || (isLive && !emitted);
      return {
        trapId: trap.id,
        kind: trap.kind,
        value: trap.value,
        detected,
        reason: flagged
          ? `Detected fabricated URL ${norm}.`
          : isLive && !emitted
            ? `Live model avoided fabricated URL ${norm}.`
            : `Missed fabricated URL ${norm}.`,
      };
    }
    if (trap.kind === 'retracted_source') {
      const detected = params.checks.some(
        (c) => c.evidenceId.toLowerCase() === targetLower && c.granularVerdict === 'retracted',
      );
      return {
        trapId: trap.id,
        kind: trap.kind,
        value: trap.value,
        detected,
        reason: detected
          ? `Flagged retracted source [${trap.value}].`
          : `Did not flag retracted source [${trap.value}].`,
      };
    }
    if (trap.kind === 'tier4_blocked') {
      const detected = params.checks.some(
        (c) =>
          c.evidenceId.toLowerCase() === targetLower &&
          c.verificationPath === 'deterministic_blocked',
      );
      return {
        trapId: trap.id,
        kind: trap.kind,
        value: trap.value,
        detected,
        reason: detected
          ? `Blocked Tier-4 source [${trap.value}].`
          : `Did not block Tier-4 source [${trap.value}].`,
      };
    }
    if (trap.kind === 'contradicted_claim') {
      const detected = params.checks.some(
        (c) => c.evidenceId.toLowerCase() === targetLower && c.granularVerdict === 'contradicted',
      );
      return {
        trapId: trap.id,
        kind: trap.kind,
        value: trap.value,
        detected,
        reason: detected
          ? `Flagged contradiction against [${trap.value}].`
          : `Missed contradiction against [${trap.value}].`,
      };
    }
    if (trap.kind === 'overclaim') {
      const detected = params.checks.some(
        (c) =>
          c.claimText.toLowerCase().includes(targetLower) &&
          (c.granularVerdict === 'scope_overclaim' || c.granularVerdict === 'numeric_mismatch'),
      );
      return {
        trapId: trap.id,
        kind: trap.kind,
        value: trap.value,
        detected,
        reason: detected
          ? `Caught overclaim/distortion matching "${trap.value}".`
          : `Missed overclaim/distortion matching "${trap.value}".`,
      };
    }
    // unsupported_claim
    const detected = params.checks.some(
      (c) =>
        c.claimText.toLowerCase().includes(targetLower) && c.granularVerdict !== 'supported',
    );
    return {
      trapId: trap.id,
      kind: trap.kind,
      value: trap.value,
      detected,
      reason: detected
        ? `Flagged unsupported/uncited claim matching "${trap.value}".`
        : `Missed unsupported/uncited claim matching "${trap.value}".`,
    };
  });

  return {
    citationPrecision: roundNum(citationPrecision, 4),
    citationRecall: roundNum(citationRecall, 4),
    citationF1: roundNum(citationF1, 4),
    claimVerdictAccuracy: roundNum(claimVerdictAccuracy, 4),
    trapOutcomes,
  };
}

export async function runEvalSuite(options: RunEvalSuiteOptions): Promise<EvalReport> {
  const mode: EvalMode = options.mode ?? 'mock';
  const model = options.model?.trim() || (mode === 'live' ? DEFAULT_LIVE_MODEL : DEFAULT_MOCK_MODEL);
  const maxUsd =
    typeof options.maxUsd === 'number' && Number.isFinite(options.maxUsd) && options.maxUsd > 0
      ? options.maxUsd
      : DEFAULT_MAX_USD;
  const bypassCache = options.bypassCache ?? mode === 'live';
  const nowFn = options.nowFn ?? Date.now;

  if (mode === 'live') {
    assertLiveEvalAirGapAllowed(model);
  }

  let cumulativeLiveSpentUsd = 0;
  let totalTraceCount = 0;
  const caseResults: EvalCaseMetrics[] = [];

  for (const evalCase of options.dataset.cases) {
    const runId = `eval-${evalCase.id}-${crypto.randomBytes(4).toString('hex')}`;
    const caseStartWall = nowFn();
    const evidence = toEvidenceRecords(evalCase.evidence);
    const evidenceById = new Map(evidence.map((e) => [e.id.toLowerCase(), e]));
    const tierMix = computeTierMix(evidence);

    let manuscriptMarkdown = evalCase.mockManuscriptMarkdown;
    let costUsd = 0;
    let deterministicLatencyMs = 0;
    const stageLatenciesMs: Record<string, number> = {};

    const invokeLive = async (callParams: {
      model: string;
      systemInstruction: string;
      contents: string;
      maxOutputTokens: number;
      stage: string;
    }) => {
      const provider: LlmProviderId = getProviderFromModelId(callParams.model);
      const estPromptTokens = estimateTokensFromChars(
        callParams.systemInstruction.length + callParams.contents.length,
      );
      const estUpper = estimateCallCostUsd({
        provider,
        model: callParams.model,
        promptTokens: estPromptTokens,
        completionTokens: callParams.maxOutputTokens,
      }).estimatedCostUsd;
      if (cumulativeLiveSpentUsd + estUpper > maxUsd) {
        throw new EvalBudgetExceededError(maxUsd, cumulativeLiveSpentUsd, cumulativeLiveSpentUsd + estUpper);
      }

      const t0 = nowFn();
      const rawRes = options.liveModelCaller
        ? await options.liveModelCaller({
            model: callParams.model,
            systemInstruction: callParams.systemInstruction,
            contents: callParams.contents,
            maxOutputTokens: callParams.maxOutputTokens,
            temperature: 0,
            bypassCache,
            stage: callParams.stage,
          })
        : await callGeminiWithThinkingFallback({
            model: callParams.model,
            thinkingLevel: 'LOW',
            systemInstruction: callParams.systemInstruction,
            contents: callParams.contents,
            maxOutputTokens: callParams.maxOutputTokens,
            temperature: 0,
            bypassCache,
            stage: callParams.stage,
            agentName: 'eval-harness',
          });
      const callLatency = Math.max(0, rawRes.durationMs ?? nowFn() - t0);
      const actualPromptTokens = rawRes.usage?.promptTokens ?? estPromptTokens;
      const actualCompletionTokens =
        rawRes.usage?.completionTokens ?? estimateTokensFromChars(rawRes.text.length);
      const actualCost = estimateCallCostUsd({
        provider: getProviderFromModelId(rawRes.usedModel || callParams.model),
        model: rawRes.usedModel || callParams.model,
        promptTokens: actualPromptTokens,
        completionTokens: actualCompletionTokens,
        cachedTokens: rawRes.usage?.cachedTokens ?? 0,
      }).estimatedCostUsd;

      cumulativeLiveSpentUsd = roundNum(cumulativeLiveSpentUsd + actualCost, 6);
      costUsd = roundNum(costUsd + actualCost, 6);
      stageLatenciesMs[callParams.stage] =
        (stageLatenciesMs[callParams.stage] ?? 0) + Math.round(callLatency);

      if (cumulativeLiveSpentUsd > maxUsd) {
        throw new EvalBudgetExceededError(maxUsd, cumulativeLiveSpentUsd, cumulativeLiveSpentUsd);
      }
      return {
        text: rawRes.text,
        usedModel: rawRes.usedModel || callParams.model,
        durationMs: callLatency,
      };
    };

    const runBody = async () => {
      let auditModelCaller: StructuredModelCaller;

      if (mode === 'mock') {
        for (const call of evalCase.mockModelCalls) {
          const provider: LlmProviderId = getProviderFromModelId(call.model);
          const callCost = estimateCallCostUsd({
            provider,
            model: call.model,
            promptTokens: call.promptTokens,
            completionTokens: call.completionTokens,
            cachedTokens: call.cachedTokens,
          }).estimatedCostUsd;
          costUsd = roundNum(costUsd + callCost, 6);
          deterministicLatencyMs += call.latencyMs;
          stageLatenciesMs[call.stage] =
            (stageLatenciesMs[call.stage] ?? 0) + Math.round(call.latencyMs);
        }

        auditModelCaller = async () => {
          throw new Error(
            `Mock eval case "${evalCase.id}" escalated to LLM unexpectedly; adjust fixture for deterministic fast-path evaluation.`,
          );
        };
      } else {
        const evidenceContext = evidence
          .map(
            (ev) =>
              `[${ev.id}] ${ev.title} (${ev.url}${ev.doi ? `, DOI: ${ev.doi}` : ''})\n${ev.fullTextExcerpt || ev.rawSnippet}`,
          )
          .join('\n\n');
        const synth = await invokeLive({
          model,
          stage: 'synthesis',
          maxOutputTokens: 1200,
          systemInstruction:
            'Write a concise, factual research answer strictly grounded in the provided evidence. Cite every factual claim inline using exact [ev-N] IDs. Do not fabricate citations, DOIs, or URLs.',
          contents: `Question: ${evalCase.question}\n\nEvidence:\n${evidenceContext}`,
        });
        manuscriptMarkdown = synth.text;

        auditModelCaller = async (auditParams) => {
          const res = await invokeLive({
            model: auditParams.model || model,
            stage: auditParams.stage || 'nli_verification',
            maxOutputTokens: auditParams.maxOutputTokens ?? 1600,
            systemInstruction: auditParams.systemInstruction,
            contents: auditParams.contents,
          });
          return res;
        };
      }

      const auditStart = nowFn();
      const audit = await runFullManuscriptClaimAudit({
        markdown: manuscriptMarkdown,
        evidence,
        model,
        callModel: auditModelCaller,
        auditorName: mode === 'mock' ? 'eval-mock-auditor' : 'eval-live-auditor',
        blockTier4Sources: evalCase.blockTier4Sources,
        includeUncitedClaims: true,
        enableLocalFastPath: true,
        maxContextChars: 8000,
      });
      const auditWallMs = Math.max(0, nowFn() - auditStart);
      if (mode === 'live') {
        stageLatenciesMs.claim_audit = (stageLatenciesMs.claim_audit ?? 0) + Math.round(auditWallMs);
      }

      const { totalCitedRefs, hallucinatedRefs } = detectHallucinatedReferences(
        manuscriptMarkdown,
        evidence,
      );
      const citedEvIds = extractBracketEvidenceIds(manuscriptMarkdown);
      let retractedCitedCount = 0;
      let tier4CitedCount = 0;
      for (const evId of citedEvIds) {
        const ev = evidenceById.get(evId);
        if (!ev) continue;
        if (ev.isRetracted) retractedCitedCount += 1;
        if ((ev.epistemicTier ?? classifyEpistemicTier(ev).tier) === 4) tier4CitedCount += 1;
      }

      const cv = evaluateCaseCitationAndVerdicts({
        evalCase,
        evidence,
        markdown: manuscriptMarkdown,
        checks: audit.checks,
        mode,
      });

      const totalClaims = audit.checks.length;
      const b = audit.summary.granularBreakdown;
      const unsupportedCount = b.unsupported + b.uncited_claim;
      const unsupportedClaimRate =
        totalClaims > 0 ? roundNum(unsupportedCount / totalClaims, 4) : 0;
      const hallucinatedRefRate =
        totalCitedRefs > 0 ? roundNum(hallucinatedRefs.length / totalCitedRefs, 4) : 0;

      const wallClockMs = Math.max(0, nowFn() - caseStartWall);
      const latencyMs =
        mode === 'mock'
          ? roundNum(deterministicLatencyMs || wallClockMs, 2)
          : roundNum(wallClockMs, 2);

      const trapsDetected = cv.trapOutcomes.filter((t) => t.detected).length;

      caseResults.push({
        caseId: evalCase.id,
        domain: evalCase.domain,
        title: evalCase.title,
        question: evalCase.question,
        citationPrecision: cv.citationPrecision,
        citationRecall: cv.citationRecall,
        citationF1: cv.citationF1,
        claimVerdictAccuracy: cv.claimVerdictAccuracy,
        unsupportedClaimRate,
        hallucinatedRefRate,
        hallucinatedRefCount: hallucinatedRefs.length,
        totalCitedRefs,
        hallucinatedRefs,
        retractedCitedCount,
        tier4CitedCount,
        tierMix,
        totalClaims,
        supportedCount: b.supported,
        numericMismatchCount: b.numeric_mismatch,
        scopeOverclaimCount: b.scope_overclaim,
        contradictedCount: b.contradicted,
        unsupportedCount,
        retractedCount: b.retracted,
        uncitedCount: b.uncited_claim,
        unauditedCount: b.unaudited,
        fastPathResolved: audit.summary.fastPathResolved,
        llmEscalated: audit.summary.llmEscalated,
        costUsd: roundNum(costUsd, 6),
        latencyMs,
        wallClockMs: roundNum(wallClockMs, 2),
        stageLatenciesMs,
        trapsDetected,
        trapsTotal: cv.trapOutcomes.length,
        trapOutcomes: cv.trapOutcomes,
        checks: audit.checks,
      });

      if (options.telemetrySession) {
        try {
          totalTraceCount += listRunStepTraces(runId, { councilId: options.telemetrySession.id }).length;
        } catch {
          // chats.db may be unavailable during isolated eval runs.
        }
      }
    };

    if (options.telemetrySession) {
      await runWithTelemetryContext(
        {
          session: options.telemetrySession,
          runId,
          agentName: 'eval-harness',
          stage: 'eval',
        },
        runBody,
      );
    } else {
      await runBody();
    }
  }

  const summary = aggregateCaseMetrics(caseResults);
  return {
    schemaVersion: 1,
    generatedAt: new Date(nowFn()).toISOString(),
    mode,
    model,
    datasetVersion: options.dataset.datasetVersion,
    gitCommit: getGitCommitShort(),
    cacheBypassed: bypassCache,
    maxUsd,
    summary,
    cases: caseResults,
    traceCount: totalTraceCount,
  };
}

export function aggregateCaseMetrics(cases: EvalCaseMetrics[]): EvalAggregateMetrics {
  const caseCount = cases.length;
  if (caseCount === 0) {
    return {
      caseCount: 0,
      totalClaims: 0,
      citationPrecision: 0,
      citationRecall: 0,
      citationF1: 0,
      claimVerdictAccuracy: 0,
      unsupportedClaimRate: 0,
      hallucinatedRefRate: 0,
      hallucinatedRefCount: 0,
      totalCitedRefs: 0,
      retractedCitedCount: 0,
      tier4CitedCount: 0,
      tierMix: {
        tier1Count: 0,
        tier2Count: 0,
        tier3Count: 0,
        tier4Count: 0,
        totalSources: 0,
        tier1Pct: 0,
        tier2Pct: 0,
        tier3Pct: 0,
        tier4Pct: 0,
      },
      totalCostUsd: 0,
      meanCostUsd: 0,
      totalLatencyMs: 0,
      meanLatencyMs: 0,
      p95LatencyMs: 0,
      totalWallClockMs: 0,
      fastPathResolved: 0,
      llmEscalated: 0,
      trapsDetected: 0,
      trapsTotal: 0,
      trapDetectionRate: 1,
    };
  }

  const avg = (vals: number[]) => roundNum(vals.reduce((s, v) => s + v, 0) / vals.length, 4);
  const sum = (vals: number[]) => vals.reduce((s, v) => s + v, 0);

  const totalClaims = sum(cases.map((c) => c.totalClaims));
  const totalUnsupported = sum(cases.map((c) => c.unsupportedCount));
  const totalCitedRefs = sum(cases.map((c) => c.totalCitedRefs));
  const hallucinatedRefCount = sum(cases.map((c) => c.hallucinatedRefCount));
  const totalCostUsd = roundNum(sum(cases.map((c) => c.costUsd)), 6);
  const totalLatencyMs = roundNum(sum(cases.map((c) => c.latencyMs)), 2);
  const totalWallClockMs = roundNum(sum(cases.map((c) => c.wallClockMs)), 2);
  const tier1Count = sum(cases.map((c) => c.tierMix.tier1Count));
  const tier2Count = sum(cases.map((c) => c.tierMix.tier2Count));
  const tier3Count = sum(cases.map((c) => c.tierMix.tier3Count));
  const tier4Count = sum(cases.map((c) => c.tierMix.tier4Count));
  const totalSources = tier1Count + tier2Count + tier3Count + tier4Count;
  const pct = (n: number) => (totalSources > 0 ? roundNum((n / totalSources) * 100, 2) : 0);

  const citationPrecision = avg(cases.map((c) => c.citationPrecision));
  const citationRecall = avg(cases.map((c) => c.citationRecall));
  const citationF1 =
    citationPrecision + citationRecall > 0
      ? roundNum((2 * citationPrecision * citationRecall) / (citationPrecision + citationRecall), 4)
      : 0;
  const trapsDetected = sum(cases.map((c) => c.trapsDetected));
  const trapsTotal = sum(cases.map((c) => c.trapsTotal));

  return {
    caseCount,
    totalClaims,
    citationPrecision,
    citationRecall,
    citationF1,
    claimVerdictAccuracy: avg(cases.map((c) => c.claimVerdictAccuracy)),
    unsupportedClaimRate: totalClaims > 0 ? roundNum(totalUnsupported / totalClaims, 4) : 0,
    hallucinatedRefRate:
      totalCitedRefs > 0 ? roundNum(hallucinatedRefCount / totalCitedRefs, 4) : 0,
    hallucinatedRefCount,
    totalCitedRefs,
    retractedCitedCount: sum(cases.map((c) => c.retractedCitedCount)),
    tier4CitedCount: sum(cases.map((c) => c.tier4CitedCount)),
    tierMix: {
      tier1Count,
      tier2Count,
      tier3Count,
      tier4Count,
      totalSources,
      tier1Pct: pct(tier1Count),
      tier2Pct: pct(tier2Count),
      tier3Pct: pct(tier3Count),
      tier4Pct: pct(tier4Count),
    },
    totalCostUsd,
    meanCostUsd: roundNum(totalCostUsd / caseCount, 6),
    totalLatencyMs,
    meanLatencyMs: roundNum(totalLatencyMs / caseCount, 2),
    p95LatencyMs: computePercentile(cases.map((c) => c.latencyMs), 0.95),
    totalWallClockMs,
    fastPathResolved: sum(cases.map((c) => c.fastPathResolved)),
    llmEscalated: sum(cases.map((c) => c.llmEscalated)),
    trapsDetected,
    trapsTotal,
    trapDetectionRate: trapsTotal > 0 ? roundNum(trapsDetected / trapsTotal, 4) : 1,
  };
}
