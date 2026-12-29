import type { ThinkingLevelOption } from '../../src/council/types';
import { BudgetExceededError } from '../costLedger';
import { PiiBlockedError } from './piiScanner';
import { checkActiveBudgetBeforeLlmCall } from './engineUtils';
import type { ModelGenerationParams, ModelGenerationResult } from './modelGateway';

export const DEFAULT_CASCADE_MIN_CONFIDENCE = 0.8;

export type CascadeTier = 'fast' | 'frontier';

export interface CascadeValidationResult {
  ok: boolean;
  confidence: number;
  reason?: string;
}

export type CascadeValidator<TResult extends ModelGenerationResult = ModelGenerationResult> = (
  result: TResult,
) => CascadeValidationResult | Promise<CascadeValidationResult>;

export interface CascadingRouteParams extends Omit<ModelGenerationParams, 'model'> {
  /** Low-cost / low-latency model tried first. */
  fastModel: string;
  /** High-capability frontier model used only on escalation. */
  frontierModel: string;
  /** Deterministic or schema/confidence validator run on fastModel output. */
  validator?: CascadeValidator;
  /** Minimum validator confidence in [0, 1] required to accept fastModel output. Default: 0.8. */
  minConfidence?: number;
  /** Optional thinking level override for fast tier. */
  fastThinkingLevel?: ThinkingLevelOption;
  /** Optional thinking level override for frontier tier. */
  frontierThinkingLevel?: ThinkingLevelOption;
  /** Optional model invocation implementation (defaults to modelGateway.callGeminiWithThinkingFallback). */
  callModel?: (params: ModelGenerationParams) => Promise<ModelGenerationResult>;
  /** Optional hook notified immediately before escalating to frontierModel. */
  onEscalation?: (info: {
    fastModel: string;
    frontierModel: string;
    reason: string;
    fastConfidence?: number;
  }) => void;
}

export interface CascadingRouteResult extends ModelGenerationResult {
  tierUsed: CascadeTier;
  escalated: boolean;
  escalationReason?: string;
  fastConfidence?: number;
  fastDurationMs?: number;
  fastModelUsed?: string;
  parsedJson?: unknown;
}

type DefaultModelCaller = (params: ModelGenerationParams) => Promise<ModelGenerationResult>;

let registeredDefaultCaller: DefaultModelCaller | null = null;

/**
 * Registers the default gateway caller (invoked by `modelGateway.ts` on module load)
 * to avoid circular runtime imports.
 */
export function registerDefaultCascadingModelCaller(caller: DefaultModelCaller): void {
  registeredDefaultCaller = caller;
}

function createAbortError(message = 'Cascading model routing aborted.'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

/**
 * Parses a JSON payload returned in JSON mode, stripping `<think>` tags and markdown fences.
 * Returns `{ ok: true, value }` for valid JSON objects or arrays, or `{ ok: false }` otherwise.
 */
export function tryParseStructuredJson(rawText: string): { ok: boolean; value?: unknown } {
  if (!rawText || typeof rawText !== 'string') return { ok: false };
  const cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```(?:json)?\s*([\s\S]*?)```/gi, '$1')
    .trim();
  if (!cleaned) return { ok: false };

  const attempt = (candidate: string): { ok: boolean; value?: unknown } => {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed !== null && typeof parsed === 'object') {
        return { ok: true, value: parsed };
      }
      return { ok: false };
    } catch {
      return { ok: false };
    }
  };

  const direct = attempt(cleaned);
  if (direct.ok) return direct;

  const firstObj = cleaned.indexOf('{');
  const lastObj = cleaned.lastIndexOf('}');
  if (firstObj >= 0 && lastObj > firstObj) {
    const sliced = attempt(cleaned.slice(firstObj, lastObj + 1));
    if (sliced.ok) return sliced;
  }

  const firstArr = cleaned.indexOf('[');
  const lastArr = cleaned.lastIndexOf(']');
  if (firstArr >= 0 && lastArr > firstArr) {
    const sliced = attempt(cleaned.slice(firstArr, lastArr + 1));
    if (sliced.ok) return sliced;
  }

  return { ok: false };
}

function scopeIdempotencyKey(baseKey: string | undefined, tier: CascadeTier): string | undefined {
  const trimmed = baseKey?.trim();
  if (!trimmed) return undefined;
  return `${trimmed}:${tier}`;
}

async function resolveModelCaller(explicit?: DefaultModelCaller): Promise<DefaultModelCaller> {
  if (explicit) return explicit;
  if (registeredDefaultCaller) return registeredDefaultCaller;
  const mod = await import('./modelGateway');
  registeredDefaultCaller = mod.callGeminiWithThinkingFallback;
  return registeredDefaultCaller;
}

/**
 * Confidence-Gated Cascading Model Router:
 * 1. Runs `fastModel` first (respecting unifiedCache, providerCircuitBreaker, AbortSignal, and BudgetExceededError).
 * 2. Escalates to `frontierModel` ONLY when:
 *    - `truncated === true`
 *    - empty response text
 *    - JSON parsing fails (when `responseMimeType === 'application/json'`)
 *    - `validator` returns `ok === false` or `confidence < minConfidence` (default `0.8`)
 *    - `fastModel` throws a non-abort, non-budget error
 * 3. Scopes idempotency keys per tier (`${key}:fast`, `${key}:frontier`) so retries never double-bill
 *    and escalation never collides with the fast tier's ledger record.
 */
export async function executeCascadingModelRoute(
  params: CascadingRouteParams,
): Promise<CascadingRouteResult> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }
  checkActiveBudgetBeforeLlmCall();

  const {
    fastModel,
    frontierModel,
    validator,
    minConfidence: rawMinConfidence,
    fastThinkingLevel,
    frontierThinkingLevel,
    callModel: explicitCaller,
    onEscalation,
    idempotencyKey,
    ...sharedParams
  } = params;

  const minConfidence = Math.max(
    0,
    Math.min(1, Number.isFinite(rawMinConfidence) ? Number(rawMinConfidence) : DEFAULT_CASCADE_MIN_CONFIDENCE),
  );
  const callModel = await resolveModelCaller(explicitCaller);
  const isJsonMode = sharedParams.responseMimeType === 'application/json';
  const effectiveFastThinking = fastThinkingLevel ?? sharedParams.thinkingLevel;
  const effectiveFrontierThinking = frontierThinkingLevel ?? sharedParams.thinkingLevel;
  const sameEffectiveConfig =
    fastModel.trim() === frontierModel.trim() &&
    effectiveFastThinking === effectiveFrontierThinking;

  let fastResult: ModelGenerationResult | null = null;
  let escalationReason: string | undefined;
  let fastConfidence: number | undefined;
  let parsedFastJson: unknown;

  // ── Tier 1: Fast Model ──────────────────────────────────────────────────────
  try {
    fastResult = await callModel({
      ...sharedParams,
      model: fastModel,
      thinkingLevel: fastThinkingLevel ?? sharedParams.thinkingLevel,
      idempotencyKey: scopeIdempotencyKey(idempotencyKey, 'fast'),
    });
  } catch (err) {
    if (err instanceof BudgetExceededError) throw err;
    if (err instanceof PiiBlockedError) throw err;
    if (params.signal?.aborted || isAbortError(err)) throw createAbortError();
    if (sameEffectiveConfig) throw err;
    const msg = err instanceof Error ? err.message : String(err ?? 'fast model failed');
    escalationReason = `fast_model_error: ${msg.slice(0, 160)}`;
  }

  // Evaluate fast-tier result against strict acceptance gates
  if (fastResult && !escalationReason) {
    if (fastResult.truncated) {
      escalationReason = `truncated_output (${fastResult.finishReason || 'max_tokens'})`;
    } else if (!fastResult.text || !fastResult.text.trim()) {
      escalationReason = 'empty_output';
    } else if (isJsonMode) {
      const parsed = tryParseStructuredJson(fastResult.text);
      if (!parsed.ok) {
        escalationReason = 'json_parse_failed';
      } else {
        parsedFastJson = parsed.value;
      }
    }

    if (!escalationReason && validator) {
      try {
        const validation = await validator(fastResult);
        const conf = Number.isFinite(validation.confidence) ? validation.confidence : 0;
        fastConfidence = Math.max(0, Math.min(1, conf));
        if (!validation.ok) {
          escalationReason = validation.reason?.trim() || 'validator_rejected';
        } else if (fastConfidence < minConfidence) {
          escalationReason =
            validation.reason?.trim() ||
            `low_confidence (${fastConfidence.toFixed(2)} < ${minConfidence.toFixed(2)})`;
        }
      } catch (valErr) {
        fastConfidence = 0;
        const msg = valErr instanceof Error ? valErr.message : String(valErr ?? 'validator error');
        escalationReason = `validator_error: ${msg.slice(0, 160)}`;
      }
    }
  }

  // Accept fast tier if all gates passed (or if fastModel === frontierModel and we got a result)
  if (fastResult && (!escalationReason || sameEffectiveConfig)) {
    return {
      ...fastResult,
      tierUsed: 'fast',
      escalated: false,
      ...(fastConfidence !== undefined ? { fastConfidence } : {}),
      fastDurationMs: fastResult.durationMs,
      fastModelUsed: fastResult.usedModel,
      ...(parsedFastJson !== undefined ? { parsedJson: parsedFastJson } : {}),
    };
  }

  // ── Tier 2: Escalate to Frontier Model ──────────────────────────────────────
  if (params.signal?.aborted) {
    throw createAbortError();
  }
  checkActiveBudgetBeforeLlmCall();

  const finalReason = escalationReason || 'escalation_required';
  onEscalation?.({
    fastModel,
    frontierModel,
    reason: finalReason,
    fastConfidence,
  });

  const frontierResult = await callModel({
    ...sharedParams,
    model: frontierModel,
    thinkingLevel: frontierThinkingLevel ?? sharedParams.thinkingLevel,
    idempotencyKey: scopeIdempotencyKey(idempotencyKey, 'frontier'),
  });

  let parsedFrontierJson: unknown;
  if (isJsonMode && frontierResult.text) {
    const parsed = tryParseStructuredJson(frontierResult.text);
    if (parsed.ok) parsedFrontierJson = parsed.value;
  }

  return {
    ...frontierResult,
    durationMs: (fastResult?.durationMs ?? 0) + frontierResult.durationMs,
    tierUsed: 'frontier',
    escalated: true,
    escalationReason: finalReason,
    ...(fastConfidence !== undefined ? { fastConfidence } : {}),
    ...(fastResult ? { fastDurationMs: fastResult.durationMs, fastModelUsed: fastResult.usedModel } : {}),
    ...(parsedFrontierJson !== undefined ? { parsedJson: parsedFrontierJson } : {}),
  };
}
