import type { ThinkingLevelOption } from '../../src/council/types';
import { normalizeThinkingLevel } from '../../src/council/protocol';
import {
  getGeminiClient,
  isDailyQuotaErrorMessage,
  isGeminiModelExhausted,
  markGeminiModelExhausted,
} from '../researchMesh';
import {
  getProviderFromModelId,
  isNonGeminiModelId,
} from '../../src/council/modelCapabilities';
import {
  buildFallbackModelCandidates,
  classifyModelError,
  quarantineModel,
} from '../../src/council/modelResilience';
import { getCachedModelCatalog } from '../modelCatalog';
import { getActiveModelPolicy } from '../coarenaFetchInterceptor';
import {
  callUniversalNonGeminiCompletion,
  extractGeminiUsage,
  isLlmProviderConfigured,
  isTruncatedFinishReason,
  llmRateScheduler,
  type LlmTokenUsage,
} from '../llmProviderClient';
import { BudgetExceededError } from '../costLedger';
import {
  DEFAULT_MODEL,
  FAST_MODEL,
  checkActiveBudgetBeforeLlmCall,
  recordActiveLlmTelemetry,
  toSdkThinkingLevel,
} from './engineUtils';

function extractThoughtsFromResponse(response: {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
}): string | undefined {
  const parts = response.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return undefined;
  const thoughts = parts
    .filter((p) => Boolean(p?.thought) && typeof p?.text === 'string' && p.text.trim().length > 0)
    .map((p) => p.text!.trim())
    .join('\n\n')
    .trim();
  return thoughts || undefined;
}

function extractGeminiFinishReason(response: unknown): string | undefined {
  const candidates = (
    response as { candidates?: Array<{ finishReason?: string | null }> } | undefined
  )?.candidates;
  const raw = candidates?.[0]?.finishReason;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

export interface ModelGenerationParams {
  model: string;
  thinkingLevel: ThinkingLevelOption;
  contents: string;
  systemInstruction: string;
  responseMimeType?: string;
  responseSchema?: Record<string, unknown>;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  isSubAgent?: boolean;
  agentName?: string;
  stage?: string;
}

export interface ModelGenerationResult {
  text: string;
  usedModel: string;
  thinkingText?: string;
  durationMs: number;
  fallbackNote?: string;
  finishReason?: string;
  truncated: boolean;
  usage?: LlmTokenUsage;
}

export function stitchContinuationText(accumulated: string, continuation: string): string {
  const cleanCont = continuation
    .replace(/^```(?:markdown|md)?\s*\n/i, '')
    .replace(/\n```\s*$/i, '');
  if (!cleanCont.trim()) return accumulated;
  if (!accumulated) return cleanCont;

  const tailWindow = accumulated.slice(-160);
  const maxOverlap = Math.min(tailWindow.length, cleanCont.length);
  for (let len = maxOverlap; len >= 12; len -= 1) {
    if (tailWindow.endsWith(cleanCont.slice(0, len))) {
      return accumulated + cleanCont.slice(len);
    }
  }
  const needsSpace =
    !/[\s\n]$/.test(accumulated) &&
    !/^[\s\n.,;:!?)\]]/.test(cleanCont) &&
    !accumulated.endsWith('-') &&
    !cleanCont.startsWith('-');
  return needsSpace ? `${accumulated}${cleanCont.startsWith('#') ? '\n\n' : ''}${cleanCont}` : `${accumulated}${cleanCont}`;
}

export async function callWithBoundedContinuation(
  params: ModelGenerationParams,
  options?: {
    maxContinuations?: number;
    callModel?: (p: ModelGenerationParams) => Promise<ModelGenerationResult>;
  },
): Promise<ModelGenerationResult & { continuationsUsed: number }> {
  const callModel = options?.callModel ?? callGeminiWithThinkingFallback;
  const maxContinuations = Math.max(0, Math.min(4, options?.maxContinuations ?? 2));

  const first = await callModel(params);
  let combinedText = first.text;
  let lastFinishReason = first.finishReason;
  let truncated = first.truncated;
  let totalDurationMs = first.durationMs;
  const usedModel = first.usedModel;
  const thinkingParts = first.thinkingText ? [first.thinkingText] : [];
  let continuationsUsed = 0;

  while (truncated && continuationsUsed < maxContinuations && !params.signal?.aborted) {
    checkActiveBudgetBeforeLlmCall();
    continuationsUsed += 1;
    const tailSnippet = combinedText.slice(-2400);
    const contRes = await callModel({
      ...params,
      model: usedModel,
      contents: `${params.contents}\n\n---\nPARTIAL DRAFT ALREADY GENERATED (stopped mid-output due to token limit). Continue seamlessly from the EXACT cutoff point below without repeating any earlier headings, tables, or sentences. If the cutoff happened mid-word or mid-sentence, finish that word/sentence directly and complete the remaining sections.\n\nTRAILING END OF ALREADY-GENERATED DRAFT:\n${tailSnippet}`,
    });
    totalDurationMs += contRes.durationMs;
    if (contRes.thinkingText) thinkingParts.push(contRes.thinkingText);
    const beforeLen = combinedText.length;
    combinedText = stitchContinuationText(combinedText, contRes.text);
    lastFinishReason = contRes.finishReason;
    truncated = contRes.truncated;
    if (combinedText.length <= beforeLen) {
      break;
    }
  }

  return {
    text: combinedText,
    usedModel,
    ...(thinkingParts.length > 0 ? { thinkingText: thinkingParts.join('\n\n') } : {}),
    durationMs: totalDurationMs,
    ...(first.fallbackNote ? { fallbackNote: first.fallbackNote } : {}),
    ...(lastFinishReason ? { finishReason: lastFinishReason } : {}),
    truncated,
    continuationsUsed,
  };
}

export async function callGeminiWithThinkingFallback(
  params: ModelGenerationParams,
): Promise<ModelGenerationResult> {
  checkActiveBudgetBeforeLlmCall();
  const startedAt = Date.now();
  const promptChars = (params.systemInstruction?.length ?? 0) + (params.contents?.length ?? 0);
  const rawPolicy = getActiveModelPolicy();
  const activePolicy =
    params.isSubAgent && rawPolicy?.subAgentAllowedModelIds?.length
      ? { ...rawPolicy, allowedModelIds: rawPolicy.subAgentAllowedModelIds }
      : rawPolicy;

  if (isNonGeminiModelId(params.model)) {
    const primaryProv = getProviderFromModelId(params.model);
    const catalog = getCachedModelCatalog().models;
    const candidates = buildFallbackModelCandidates({
      primaryModel: params.model,
      catalog,
      policy: activePolicy,
      geminiConfigured: isLlmProviderConfigured('gemini'),
      subqConfigured: isLlmProviderConfigured('subq'),
      coarenaConfigured: isLlmProviderConfigured('coarena'),
      crowllmConfigured: isLlmProviderConfigured('crowllm'),
      maxCandidates: 5,
    });
    if (!candidates.includes(params.model) && isLlmProviderConfigured(primaryProv)) {
      candidates.unshift(params.model);
    }

    let lastErr: unknown;
    for (const candidate of candidates) {
      if (params.signal?.aborted) {
        const abortErr = new Error('Model generation aborted.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      checkActiveBudgetBeforeLlmCall();
      try {
        if (isNonGeminiModelId(candidate)) {
          const res = await callUniversalNonGeminiCompletion({
            model: candidate,
            contents: params.contents,
            systemInstruction: params.systemInstruction,
            thinkingLevel: params.thinkingLevel,
            jsonMode: params.responseMimeType === 'application/json',
            maxOutputTokens: params.maxOutputTokens,
            signal: params.signal,
          });
          recordActiveLlmTelemetry({
            model: res.usedModel,
            agentName: params.agentName,
            stage: params.stage,
            usage: res.usage,
            promptChars,
            completionChars: res.text.length,
            truncated: res.truncated,
          });
          return {
            text: res.text,
            usedModel: res.usedModel,
            durationMs: res.durationMs,
            ...(res.thoughtText ? { thinkingText: res.thoughtText } : {}),
            ...(res.finishReason ? { finishReason: res.finishReason } : {}),
            truncated: res.truncated,
            ...(res.usage ? { usage: res.usage } : {}),
            fallbackNote:
              candidate !== params.model
                ? `${params.model} hit rate or tier limits; completed this step with ${res.usedModel}.`
                : undefined,
          };
        }

        const ai = getGeminiClient();
        const sdkLvl =
          String(params.thinkingLevel).toUpperCase() === 'AUTO'
            ? undefined
            : toSdkThinkingLevel(normalizeThinkingLevel(candidate, params.thinkingLevel));
        const resp = await ai.models.generateContent({
          model: candidate,
          contents: params.contents,
          config: {
            systemInstruction: params.systemInstruction,
            ...(sdkLvl ? { thinkingConfig: { thinkingLevel: sdkLvl } } : {}),
            ...(params.maxOutputTokens ? { maxOutputTokens: params.maxOutputTokens } : {}),
            ...(params.responseMimeType ? { responseMimeType: params.responseMimeType } : {}),
            ...(params.responseSchema ? { responseSchema: params.responseSchema } : {}),
          },
        });
        const finishReason = extractGeminiFinishReason(resp);
        const text = (resp.text ?? '').trim();
        const truncated = isTruncatedFinishReason(finishReason);
        const usage = extractGeminiUsage(resp);
        recordActiveLlmTelemetry({
          model: candidate,
          agentName: params.agentName,
          stage: params.stage,
          usage,
          promptChars,
          completionChars: text.length,
          truncated,
        });
        return {
          text,
          usedModel: candidate,
          durationMs: Date.now() - startedAt,
          ...(finishReason ? { finishReason } : {}),
          truncated,
          ...(usage ? { usage } : {}),
          fallbackNote: `${params.model} unavailable; completed this step with ${candidate}.`,
        };
      } catch (err) {
        if (err instanceof BudgetExceededError) throw err;
        lastErr = err;
        const classified = classifyModelError(err);
        if (classified.quarantineMs > 0) {
          quarantineModel(candidate, classified.reason, classified.quarantineMs, classified.kind);
        }
        if (!classified.retryable) throw err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Model generation failed.');
  }

  const ai = getGeminiClient();
  const isAutoThinking = String(params.thinkingLevel ?? 'AUTO').trim().toUpperCase() === 'AUTO';
  const buildConfig = (modelId: string, lvl: ThinkingLevelOption, includeThoughts: boolean) => {
    const sdkLevel = isAutoThinking ? undefined : toSdkThinkingLevel(normalizeThinkingLevel(modelId, lvl));
    return {
      systemInstruction: params.systemInstruction,
      ...(sdkLevel
        ? {
            thinkingConfig: {
              thinkingLevel: sdkLevel,
              ...(includeThoughts ? { includeThoughts: true } : {}),
            },
          }
        : {}),
      ...(params.maxOutputTokens ? { maxOutputTokens: params.maxOutputTokens } : {}),
      ...(params.responseMimeType ? { responseMimeType: params.responseMimeType } : {}),
      ...(params.responseSchema ? { responseSchema: params.responseSchema } : {}),
    };
  };

  const cascade = Array.from(
    new Set([params.model, DEFAULT_MODEL, FAST_MODEL, 'gemini-2.5-flash']),
  ).filter((m) => !isGeminiModelExhausted(m));
  const candidates = cascade.length > 0 ? cascade : [params.model, FAST_MODEL];

  let lastErr: unknown;
  for (let i = 0; i < candidates.length; i += 1) {
    if (params.signal?.aborted) {
      const abortErr = new Error('Model generation aborted.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    checkActiveBudgetBeforeLlmCall();
    const candidate = candidates[i];
    const supportsThoughtStream = !isAutoThinking && /^gemini-(3|4)/i.test(candidate);
    await llmRateScheduler.acquireSlot('gemini', { signal: params.signal, maxWaitMs: 30_000 });
    try {
      let resp;
      try {
        resp = await ai.models.generateContent({
          model: candidate,
          contents: params.contents,
          config: buildConfig(candidate, params.thinkingLevel, supportsThoughtStream),
        });
      } catch (thoughtErr) {
        const msg = thoughtErr instanceof Error ? thoughtErr.message : String(thoughtErr);
        if (supportsThoughtStream && /includeThoughts|thinkingConfig|400|INVALID_ARGUMENT/i.test(msg)) {
          resp = await ai.models.generateContent({
            model: candidate,
            contents: params.contents,
            config: buildConfig(candidate, params.thinkingLevel, false),
          });
        } else {
          throw thoughtErr;
        }
      }
      const thinkingText = extractThoughtsFromResponse(
        resp as unknown as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
        },
      );
      const finishReason = extractGeminiFinishReason(resp);
      const text = (resp.text ?? '').trim();
      const truncated = isTruncatedFinishReason(finishReason);
      const usage = extractGeminiUsage(resp);
      const durationMs = Date.now() - startedAt;
      llmRateScheduler.recordOutcome('gemini', durationMs, undefined);
      recordActiveLlmTelemetry({
        model: candidate,
        agentName: params.agentName,
        stage: params.stage,
        usage,
        promptChars,
        completionChars: text.length,
        truncated,
      });
      return {
        text,
        usedModel: candidate,
        thinkingText,
        durationMs,
        ...(finishReason ? { finishReason } : {}),
        truncated,
        ...(usage ? { usage } : {}),
        fallbackNote:
          candidate !== params.model
            ? `${params.model} hit quota or billing limits; completed this step with ${candidate}.`
            : undefined,
      };
    } catch (err) {
      if (err instanceof BudgetExceededError) throw err;
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      llmRateScheduler.recordOutcome('gemini', Date.now() - startedAt, msg);
      if (isDailyQuotaErrorMessage(msg)) {
        markGeminiModelExhausted(candidate);
      } else if (/429|RESOURCE_EXHAUSTED/i.test(msg)) {
        llmRateScheduler.markRateLimited('gemini', 20_000);
      }
      if (
        /(403|429|404|PERMISSION_DENIED|RESOURCE_EXHAUSTED|NOT_FOUND|quota|billing)/i.test(msg)
      ) {
        continue;
      }
      throw err;
    } finally {
      llmRateScheduler.release('gemini');
    }
  }

  const catalogModels = getCachedModelCatalog().models;
  const crossCandidates = buildFallbackModelCandidates({
    primaryModel: params.model,
    catalog: catalogModels,
    policy: {
      ...(activePolicy ?? {}),
      blockedProviders: Array.from(new Set([...(activePolicy?.blockedProviders ?? []), 'gemini'])),
    },
    geminiConfigured: false,
    subqConfigured: isLlmProviderConfigured('subq'),
    coarenaConfigured: isLlmProviderConfigured('coarena'),
    crowllmConfigured: isLlmProviderConfigured('crowllm'),
    maxCandidates: 2,
  });

  const blockedSet = new Set(activePolicy?.blockedProviders ?? []);
  for (const m of catalogModels) {
    if (crossCandidates.length >= 4) break;
    const prov = m.provider ?? getProviderFromModelId(m.id);
    if (prov === 'gemini' || blockedSet.has(prov)) continue;
    if (!m.available || !isLlmProviderConfigured(prov)) continue;
    if (!crossCandidates.includes(m.id)) {
      crossCandidates.push(m.id);
    }
  }

  for (const fallbackId of crossCandidates) {
    checkActiveBudgetBeforeLlmCall();
    try {
      const res = await callUniversalNonGeminiCompletion({
        model: fallbackId,
        contents: params.contents,
        systemInstruction: params.systemInstruction,
        thinkingLevel: params.thinkingLevel,
        jsonMode: params.responseMimeType === 'application/json',
        maxOutputTokens: params.maxOutputTokens,
        signal: params.signal,
      });
      recordActiveLlmTelemetry({
        model: res.usedModel,
        agentName: params.agentName,
        stage: params.stage,
        usage: res.usage,
        promptChars,
        completionChars: res.text.length,
        truncated: res.truncated,
      });
      return {
        text: res.text,
        usedModel: res.usedModel,
        durationMs: res.durationMs,
        ...(res.thoughtText ? { thinkingText: res.thoughtText } : {}),
        ...(res.finishReason ? { finishReason: res.finishReason } : {}),
        truncated: res.truncated,
        ...(res.usage ? { usage: res.usage } : {}),
        fallbackNote: `Gemini exhausted; seamlessly failed over to ${res.usedModel}.`,
      };
    } catch (err) {
      if (err instanceof BudgetExceededError) throw err;
      lastErr = err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Model generation failed.');
}
