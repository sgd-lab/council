import crypto from 'node:crypto';
import type { LlmProviderId, ThinkingLevelOption } from '../../src/council/types';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import {
  getProviderKeyDefinition,
  getProviderLimits,
  getResolvedApiKey,
  getResolvedProviderBaseUrl,
  isProviderConfiguredInStore,
  LLM_PROVIDER_IDS,
} from '../providerKeyStore';
import {
  BudgetExceededError,
  checkSessionBudgetOrThrow,
  recordSessionLlmUsage,
  reserveSessionBudget,
  settleSessionBudgetReservation,
} from '../costLedger';
import {
  callGeminiWithThinkingFallback,
  streamUniversalModelCompletion,
  type ModelGenerationParams,
  type ModelGenerationResult,
} from '../engine/modelGateway';
import { llmResponseCache, type CachedLlmResponse } from '../engine/llmResponseCache';
import { extractRetryAfterMsFromError, ProviderHttpError } from '../engine/providerReliability';
import { hybridSearchLibrary } from '../libraryDb';
import type { TwoTierCache } from '../engine/unifiedCache';
import type { LlmChatMessage } from '../llmProviderClient';
import type {
  ConversationMessage,
  HistoricalMessage,
  MessageId,
  ModelSelection,
  NodeId,
  OrchestrationProviderFailure,
  OrchestrationProviderFailureClass,
  OrchestrationProviderRetry,
  ProviderCapabilities,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderInteractionMode,
  ProviderSession,
  ProviderSessionId,
  ProviderThread,
  ProviderThreadId,
  ProviderTurn,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeMode,
  RuntimeRequest,
  RuntimeRequestId,
  ThreadId,
  TurnItem,
} from '../orchestration/types';
import type {
  ProviderSelectionTransitionPlan,
} from '../orchestration/ProviderSessionTransitionPolicy';

export const MAX_PROVIDER_FAILURE_MESSAGE_LENGTH = 4_096;
const MAX_PROVIDER_FAILURE_CODE_LENGTH = 128;
export const PROVIDER_RETRY_BUDGET_MS = 10 * 60 * 1000;
const DEFAULT_USAGE_LIMIT_COOLDOWN_MS = 30_000;

const REQUEST_TOO_LARGE_STATUS = /^\s*(?:(?:API Error|Error|HTTP|status)(?:\s*:)?\s*)?413\b/iu;
const REQUEST_TOO_LARGE_REASON = /\b(?:Request Entity|Payload|Content) Too Large\b/u;
const REQUEST_TOO_LARGE_MESSAGE =
  "This thread's request is too large for the provider (HTTP 413), so retrying fails the same way. Start a fresh session or compact history.";

function redactUrl(match: string): string {
  const trailing = /[),.;!?]+$/u.exec(match)?.[0] ?? '';
  const candidate = trailing.length === 0 ? match : match.slice(0, -trailing.length);
  try {
    const url = new URL(candidate);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return `${url.toString()}${trailing}`;
  } catch {
    return '[REDACTED_URL]';
  }
}

function replaceUnsafeControlCharacters(value: string): string {
  const sanitized: string[] = [];
  for (const ch of value) {
    const codePoint = ch.codePointAt(0) ?? 0;
    sanitized.push(
      codePoint <= 0x08 ||
        (codePoint >= 0x0b && codePoint <= 0x0c) ||
        (codePoint >= 0x0e && codePoint <= 0x1f) ||
        codePoint === 0x7f
        ? ' '
        : ch,
    );
  }
  return sanitized.join('');
}

export function redactProviderFailureText(value: string): string {
  return replaceUnsafeControlCharacters(value)
    .replace(/\bhttps?:\/\/[^\s<>"']+/giu, redactUrl)
    .replace(/\b(Bearer|Basic)\s+[^\s,;]+/giu, '$1 [REDACTED]')
    .replace(
      /(["'][\w-]*(?:access[_-]?token|api[_-]?key|authorization|credential|password|secret|token)["']\s*:\s*["'])[^"']*(["'])/giu,
      '$1[REDACTED]$2',
    )
    .replace(
      /((?<![\w-])[\w-]*(?:access[_-]?token|api[_-]?key|authorization|credential|password|secret|token)\b\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/giu,
      '$1[REDACTED]',
    )
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/gu, '[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/gu, '[REDACTED]')
    .replace(/\b(?:gsk_|hf_|r8_|xai-|tvly-|pplx-|fc-)[A-Za-z0-9_-]{12,}\b/gu, '[REDACTED]')
    .trim();
}

function boundedText(value: string, maxLength: number): string {
  const redacted = redactProviderFailureText(value);
  if (redacted.length <= maxLength) return redacted;
  return `${redacted.slice(0, maxLength - 1)}…`;
}

export function makeProviderFailure(input: {
  readonly cause?: unknown;
  readonly message?: string;
  readonly code?: string | null;
  readonly class?: OrchestrationProviderFailureClass;
  readonly retryable?: boolean | null;
  readonly resetAt?: string | null;
  readonly verificationUrl?: string;
}): OrchestrationProviderFailure {
  const rawMessage =
    input.message ??
    (input.cause instanceof Error
      ? input.cause.message
      : typeof input.cause === 'string'
        ? input.cause
        : 'Provider turn failed.');
  const requestTooLarge =
    REQUEST_TOO_LARGE_STATUS.test(rawMessage) || REQUEST_TOO_LARGE_REASON.test(rawMessage);
  const message =
    boundedText(
      requestTooLarge ? REQUEST_TOO_LARGE_MESSAGE : rawMessage,
      MAX_PROVIDER_FAILURE_MESSAGE_LENGTH,
    ) || 'Provider turn failed.';
  const rawCode =
    input.code ??
    (input.cause && typeof input.cause === 'object' && 'code' in input.cause && typeof (input.cause as { code?: unknown }).code === 'string'
      ? (input.cause as { code: string }).code
      : null);
  const code =
    rawCode === null ? null : boundedText(rawCode, MAX_PROVIDER_FAILURE_CODE_LENGTH) || null;
  const failureClass: OrchestrationProviderFailureClass = input.class ?? 'unknown';
  const resetAtValid =
    failureClass === 'usage_limit' &&
    input.resetAt != null &&
    Number.isFinite(Date.parse(input.resetAt));
  return {
    class: failureClass,
    message,
    code,
    retryable: requestTooLarge ? false : (input.retryable ?? null),
    ...(resetAtValid ? { resetAt: new Date(Date.parse(input.resetAt!)).toISOString() } : {}),
    ...(input.verificationUrl ? { verificationUrl: input.verificationUrl } : {}),
  };
}

export function classifyByokProviderFailure(
  err: unknown,
  nowMs = Date.now(),
): {
  readonly failure: OrchestrationProviderFailure;
  readonly rateLimited: boolean;
  readonly modelCooldown?: {
    readonly resetAt: string | null;
    readonly accountResetAt?: string | null;
  };
} {
  if (err instanceof BudgetExceededError) {
    return {
      failure: makeProviderFailure({
        cause: err,
        class: 'permission_error',
        code: 'BUDGET_EXCEEDED',
        retryable: false,
        message: err.message,
      }),
      rateLimited: false,
    };
  }

  const msg = err instanceof Error ? err.message : String(err ?? '');
  const status =
    err instanceof ProviderHttpError
      ? err.status
      : err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
        ? (err as { status: number }).status
        : undefined;
  const retryAfterMs = extractRetryAfterMsFromError(err);

  if (
    status === 429 ||
    /\b429\b|too many requests|resource_exhausted|rate[ _-]?limit|usage[ _-]?limit|quota exceeded/i.test(
      msg,
    )
  ) {
    const cooldownMs = retryAfterMs && retryAfterMs > 0 ? retryAfterMs : DEFAULT_USAGE_LIMIT_COOLDOWN_MS;
    const resetAt = new Date(nowMs + cooldownMs).toISOString();
    return {
      failure: makeProviderFailure({
        cause: err,
        class: 'usage_limit',
        code: status === 429 ? '429' : 'rate_limit',
        retryable: true,
        resetAt,
        message: msg || 'Provider HTTP 429 rate limit exceeded.',
      }),
      rateLimited: true,
      modelCooldown: {
        resetAt,
      },
    };
  }

  if (
    status === 401 ||
    status === 403 ||
    /\b(401|403)\b|invalid api key|unauthorized|permission_denied/i.test(msg)
  ) {
    return {
      failure: makeProviderFailure({
        cause: err,
        class: 'permission_error',
        code: status ? String(status) : 'PROVIDER_AUTH',
        retryable: false,
        message: msg,
      }),
      rateLimited: false,
    };
  }

  if (
    status === 400 ||
    status === 413 ||
    status === 422 ||
    REQUEST_TOO_LARGE_STATUS.test(msg) ||
    REQUEST_TOO_LARGE_REASON.test(msg)
  ) {
    return {
      failure: makeProviderFailure({
        cause: err,
        class: 'validation_error',
        code: status ? String(status) : 'VALIDATION_ERROR',
        retryable: false,
        message: msg,
      }),
      rateLimited: false,
    };
  }

  if (
    (err instanceof Error && (err.name === 'TimeoutError' || /timeout|etimedout|econnreset|econnrefused|fetch failed|network/i.test(msg)))
  ) {
    return {
      failure: makeProviderFailure({
        cause: err,
        class: 'transport_error',
        code: 'TRANSPORT_ERROR',
        retryable: true,
        message: msg,
      }),
      rateLimited: false,
    };
  }

  return {
    failure: makeProviderFailure({
      cause: err,
      class: 'provider_error',
      code: status ? String(status) : 'PROVIDER_ERROR',
      retryable: typeof status === 'number' ? status >= 500 : null,
      message: msg,
    }),
    rateLimited: false,
  };
}

export interface ProviderAdapterRuntimePolicy {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly cwd: string | null;
}

export interface ProviderAdapterOpenSessionInput {
  readonly threadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly modelSelection: ModelSelection;
  readonly runtimePolicy: ProviderAdapterRuntimePolicy;
}

export interface ProviderAdapterEnsureThreadInput {
  readonly threadId: ThreadId;
  readonly title?: string;
  readonly modelSelection: ModelSelection;
  readonly runtimePolicy: ProviderAdapterRuntimePolicy;
  readonly existingProviderThread?: ProviderThread;
  readonly forceNewNativeThread?: boolean;
}

export interface ProviderAdapterTurnInput {
  readonly councilId: string;
  readonly budgetCapUsd?: number | null;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly runOrdinal: number;
  readonly attemptId: RunAttemptId;
  readonly rootNodeId: NodeId;
  readonly providerThread: ProviderThread;
  readonly message: {
    readonly messageId: MessageId;
    readonly text: string;
    readonly systemInstruction?: string;
  };
  readonly modelSelection: ModelSelection;
  readonly runtimePolicy: ProviderAdapterRuntimePolicy;
  readonly delegated?: boolean;
  readonly temperature?: number;
  readonly maxOutputTokens?: number;
  readonly signal?: AbortSignal;
  readonly onEvent?: (event: ProviderAdapterEvent) => void | Promise<void>;
}

export interface ProviderAdapterForkThreadInput {
  readonly sourceProviderThread: ProviderThread;
  readonly sourceProviderTurns?: ReadonlyArray<ProviderTurn>;
  readonly providerTurnId?: ProviderTurnId;
  readonly targetThreadId: ThreadId;
  readonly modelSelection?: ModelSelection;
}

export interface ProviderAdapterRollbackThreadInput {
  readonly providerThread: ProviderThread;
  readonly target:
    | { readonly type: 'thread_start'; readonly appRunOrdinal: 0 }
    | { readonly type: 'provider_turn'; readonly appRunOrdinal: number; readonly providerTurn: ProviderTurn };
  readonly providerThreadTurns: ReadonlyArray<ProviderTurn>;
}

export interface ProviderAdapterThreadSnapshot {
  readonly providerThread: ProviderThread;
  readonly messages: ReadonlyArray<ConversationMessage>;
  readonly runtimeRequests: ReadonlyArray<RuntimeRequest>;
}

export type ProviderAdapterEvent =
  | { readonly type: 'provider_session.updated'; readonly driver: ProviderDriverKind; readonly providerSession: ProviderSession }
  | { readonly type: 'provider_thread.updated'; readonly driver: ProviderDriverKind; readonly providerThread: ProviderThread }
  | { readonly type: 'provider_turn.updated'; readonly driver: ProviderDriverKind; readonly threadId: ThreadId; readonly providerTurn: ProviderTurn }
  | {
      readonly type: 'message.updated';
      readonly driver: ProviderDriverKind;
      readonly message: ConversationMessage;
    }
  | {
      readonly type: 'turn_item.updated';
      readonly driver: ProviderDriverKind;
      readonly turnItem: TurnItem;
      readonly rateLimited?: boolean;
      readonly retryModel?: string;
    }
  | {
      readonly type: 'turn.terminal';
      readonly driver: ProviderDriverKind;
      readonly threadId: ThreadId;
      readonly providerThreadId: ProviderThreadId;
      readonly providerTurnId: ProviderTurnId;
      readonly runOrdinal: number;
      readonly status: 'completed' | 'interrupted' | 'cancelled';
      readonly failure: null;
      readonly threadDisposition: 'reusable' | 'broken';
    }
  | {
      readonly type: 'turn.terminal';
      readonly driver: ProviderDriverKind;
      readonly threadId: ThreadId;
      readonly providerThreadId: ProviderThreadId;
      readonly providerTurnId: ProviderTurnId;
      readonly runOrdinal: number;
      readonly status: 'failed';
      readonly failure: OrchestrationProviderFailure;
      readonly rateLimited?: boolean;
      readonly modelCooldown?: {
        readonly resetAt: string | null;
        readonly accountResetAt?: string | null;
      };
      readonly threadDisposition: 'reusable' | 'broken';
    };

export interface ProviderAdapterSessionRuntime {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly providerSessionId: ProviderSessionId;
  readonly providerSession: ProviderSession;
  readonly ensureThread: (input: ProviderAdapterEnsureThreadInput) => Promise<ProviderThread>;
  readonly resumeThread: (input: {
    readonly providerThread: ProviderThread;
    readonly modelSelection?: ModelSelection;
  }) => Promise<ProviderThread>;
  readonly injectHistory: (input: {
    readonly messages: ReadonlyArray<HistoricalMessage>;
    readonly context: string;
    readonly providerThread: ProviderThread;
  }) => Promise<boolean>;
  readonly startTurn: (input: ProviderAdapterTurnInput) => Promise<void>;
  readonly steerTurn: (input: {
    readonly providerThread: ProviderThread;
    readonly providerTurnId: ProviderTurnId;
    readonly text: string;
  }) => Promise<void>;
  readonly applyModelSelection: (input: {
    readonly providerThread: ProviderThread;
    readonly modelSelection: ModelSelection;
  }) => Promise<void>;
  readonly applyThreadTitle: (input: {
    readonly providerThread: ProviderThread;
    readonly title: string;
  }) => Promise<void>;
  readonly interruptTurn: (input: {
    readonly providerThread: ProviderThread;
    readonly providerTurnId: ProviderTurnId;
  }) => Promise<void>;
  readonly readThreadSnapshot: (input: {
    readonly providerThread: ProviderThread;
  }) => Promise<ProviderAdapterThreadSnapshot>;
  readonly rollbackThread: (
    input: ProviderAdapterRollbackThreadInput,
  ) => Promise<ProviderAdapterThreadSnapshot>;
  readonly forkThread: (input: ProviderAdapterForkThreadInput) => Promise<ProviderThread>;
  readonly close: () => Promise<void>;
}

export interface ProviderAdapter {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly getCapabilities: () => Promise<ProviderCapabilities>;
  readonly planSelectionTransition: (input: {
    readonly current: ModelSelection;
    readonly target: ModelSelection;
    readonly sessionCapabilities: ProviderCapabilities;
  }) => Promise<ProviderSelectionTransitionPlan>;
  readonly openSession: (
    input: ProviderAdapterOpenSessionInput,
  ) => Promise<ProviderAdapterSessionRuntime>;
}

interface ThreadHistoryState {
  providerThread: ProviderThread;
  modelSelection: ModelSelection;
  title?: string;
  messages: ConversationMessage[];
  chatHistory: Array<LlmChatMessage & { readonly providerTurnId?: ProviderTurnId; readonly runOrdinal?: number }>;
  pendingSteers: string[];
  injectedContext: string | null;
  turns: ProviderTurn[];
}

export interface ByokProviderAdapterOptions {
  readonly provider: LlmProviderId;
  readonly instanceId?: ProviderInstanceId;
  readonly fetchImpl?: typeof fetch;
  readonly responseCache?: TwoTierCache<CachedLlmResponse>;
  /** Optional custom gateway caller for testing; defaults strictly to Council's real modelGateway. */
  readonly callModel?: (params: ModelGenerationParams) => Promise<ModelGenerationResult>;
  readonly streamModel?: (params: ModelGenerationParams) => Promise<ModelGenerationResult>;
  readonly defaultSystemInstruction?: string;
}

const BYOK_CAPABILITIES: ProviderCapabilities = {
  supportsStreaming: true,
  supportsHotModelSwitch: true,
  supportsFork: true,
  supportsRollback: true,
  supportsHistoryInjection: true,
  supportsSteering: true,
  supportsSubagents: true,
  supportsCompaction: true,
  maxContextTokens: 128_000,
};

/**
 * Enterprise BYOK API-key `ProviderAdapter` with ZERO CLI/ACP subprocesses.
 * Backed directly by:
 * - `server/providerKeyStore.ts` (AES-256-GCM key vault & provider limits)
 * - `server/engine/modelGateway.ts` (retries, circuit breakers, streaming, failover)
 * - `server/costLedger.ts` (hard USD circuit breaker & reservation accounting)
 * - `server/engine/unifiedCache.ts` (`llmResponseCache` 2-tier L1/L2 cache)
 */
export class ByokProviderAdapter implements ProviderAdapter {
  readonly provider: LlmProviderId;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;

  private readonly fetchImpl?: typeof fetch;
  private readonly responseCache: TwoTierCache<CachedLlmResponse>;
  private readonly callModelFn: (params: ModelGenerationParams) => Promise<ModelGenerationResult>;
  private readonly streamModelFn: (params: ModelGenerationParams) => Promise<ModelGenerationResult>;
  private readonly defaultSystemInstruction: string;

  /** Shared thread-state store so forked/resumed sessions preserve history across opens. */
  private readonly threads = new Map<ProviderThreadId, ThreadHistoryState>();
  private readonly activeTurnControllers = new Map<ProviderTurnId, AbortController>();

  constructor(options: ByokProviderAdapterOptions) {
    this.provider = options.provider;
    this.instanceId = options.instanceId ?? `byok:${options.provider}`;
    this.driver = options.provider;
    this.fetchImpl = options.fetchImpl;
    this.responseCache = options.responseCache ?? llmResponseCache;
    this.callModelFn = options.callModel ?? callGeminiWithThinkingFallback;
    this.streamModelFn = options.streamModel ?? streamUniversalModelCompletion;
    this.defaultSystemInstruction =
      options.defaultSystemInstruction ??
      'You are a rigorous Council research agent. Ground claims in provided evidence, be concise, and report verifiable findings.';
  }

  getProviderDiagnostics() {
    const def = getProviderKeyDefinition(this.provider);
    const configured = isProviderConfiguredInStore(this.provider);
    const hasKey = Boolean(getResolvedApiKey(this.provider));
    const rawBaseUrl = getResolvedProviderBaseUrl(this.provider);
    let safeBaseUrl: string | null = null;
    if (rawBaseUrl) {
      try {
        const parsed = new URL(rawBaseUrl);
        parsed.username = '';
        parsed.password = '';
        parsed.search = '';
        parsed.hash = '';
        safeBaseUrl = parsed.toString().replace(/\/+$/, '');
      } catch {
        safeBaseUrl = null;
      }
    }
    const limits = getProviderLimits(this.provider);
    return {
      provider: this.provider,
      instanceId: this.instanceId,
      configured,
      hasApiKey: hasKey,
      baseUrl: safeBaseUrl,
      requiresKey: def.requiresKey,
      rpmLimit: limits.rpmLimit,
      concurrencyLimit: limits.concurrencyLimit,
    };
  }

  async getCapabilities(): Promise<ProviderCapabilities> {
    return { ...BYOK_CAPABILITIES };
  }

  async planSelectionTransition(input: {
    readonly current: ModelSelection;
    readonly target: ModelSelection;
    readonly sessionCapabilities: ProviderCapabilities;
  }): Promise<ProviderSelectionTransitionPlan> {
    if (input.current.instanceId !== input.target.instanceId) {
      return { type: 'create_with_handoff' };
    }
    if (input.sessionCapabilities.supportsHotModelSwitch) {
      return { type: 'apply_on_next_turn' };
    }
    return { type: 'restart_session' };
  }

  private normalizeModelId(model: string): string {
    const trimmed = model.trim();
    if (!trimmed) return model;
    if (trimmed.includes(':')) return trimmed;
    if (this.provider === 'gemini') return trimmed;
    return `${this.provider}:${trimmed}`;
  }

  async openSession(
    input: ProviderAdapterOpenSessionInput,
  ): Promise<ProviderAdapterSessionRuntime> {
    const now = new Date().toISOString();
    let session: ProviderSession = {
      id: input.providerSessionId,
      threadId: input.threadId,
      providerInstanceId: this.instanceId,
      driver: this.driver,
      status: 'ready',
      cwd: input.runtimePolicy.cwd,
      capabilities: {
        ...BYOK_CAPABILITIES,
        negotiatedModel: this.normalizeModelId(input.modelSelection.model),
      },
      modelSelection: input.modelSelection,
      runtimeMode: input.runtimePolicy.runtimeMode,
      interactionMode: input.runtimePolicy.interactionMode,
      createdAt: now,
      updatedAt: now,
    };

    const sessionTurnControllers = new Map<ProviderTurnId, AbortController>();
    const sessionThreadIds = new Set<ProviderThreadId>();

    const ensureThread = async (req: ProviderAdapterEnsureThreadInput): Promise<ProviderThread> => {
      if (!req.forceNewNativeThread && req.existingProviderThread) {
        sessionThreadIds.add(req.existingProviderThread.id);
        const existing = this.threads.get(req.existingProviderThread.id);
        if (existing) {
          existing.modelSelection = req.modelSelection;
          if (req.title) existing.title = req.title;
          return existing.providerThread;
        }
        this.threads.set(req.existingProviderThread.id, {
          providerThread: req.existingProviderThread,
          modelSelection: req.modelSelection,
          title: req.title,
          messages: [],
          chatHistory: [],
          pendingSteers: [],
          injectedContext: null,
          turns: [],
        });
        return req.existingProviderThread;
      }

      const id = `pth-${crypto.randomBytes(6).toString('hex')}`;
      const ts = new Date().toISOString();
      const created: ProviderThread = {
        id,
        appThreadId: req.threadId,
        providerInstanceId: this.instanceId,
        driver: this.driver,
        nativeThreadRef: {
          nativeId: `byok-thread-${id}`,
          driver: this.driver,
          instanceId: this.instanceId,
        },
        status: 'active',
        contextUsage: null,
        lastRunOrdinal: 0,
        createdAt: ts,
        updatedAt: ts,
      };
      sessionThreadIds.add(id);
      this.threads.set(id, {
        providerThread: created,
        modelSelection: req.modelSelection,
        title: req.title,
        messages: [],
        chatHistory: [],
        pendingSteers: [],
        injectedContext: null,
        turns: [],
      });
      return created;
    };

    const getOrCreateState = (pt: ProviderThread, modelSelection: ModelSelection): ThreadHistoryState => {
      let state = this.threads.get(pt.id);
      if (!state) {
        state = {
          providerThread: pt,
          modelSelection,
          messages: [],
          chatHistory: [],
          pendingSteers: [],
          injectedContext: null,
          turns: [],
        };
        sessionThreadIds.add(pt.id);
        this.threads.set(pt.id, state);
      }
      return state;
    };

    const runtime: ProviderAdapterSessionRuntime = {
      instanceId: this.instanceId,
      driver: this.driver,
      providerSessionId: input.providerSessionId,
      get providerSession() {
        return session;
      },

      ensureThread,

      resumeThread: async ({ providerThread, modelSelection }) => {
        const state = getOrCreateState(providerThread, modelSelection ?? session.modelSelection);
        if (modelSelection) {
          state.modelSelection = modelSelection;
        }
        state.providerThread = {
          ...state.providerThread,
          status: 'active',
          updatedAt: new Date().toISOString(),
        };
        return state.providerThread;
      },

      injectHistory: async ({ messages, context, providerThread }) => {
        const state = getOrCreateState(providerThread, session.modelSelection);
        state.injectedContext = context;
        const imported: Array<LlmChatMessage> = messages.map((m) => ({
          role: m.role,
          content: m.text,
        }));
        state.chatHistory = [...imported, ...state.chatHistory];
        const ts = new Date().toISOString();
        const convMsgs: ConversationMessage[] = messages.map((m, idx) => ({
          id: `hist-${providerThread.id}-${idx}-${m.itemId}`,
          threadId: providerThread.appThreadId ?? input.threadId,
          runId: m.runId,
          role: m.role,
          text: m.text,
          streaming: false,
          attachments: [],
          createdBy: m.role === 'user' ? 'user' : 'agent',
          creationSource: 'handoff',
          createdAt: ts,
          updatedAt: ts,
        }));
        state.messages = [...convMsgs, ...state.messages];
        state.providerThread = {
          ...state.providerThread,
          updatedAt: ts,
        };
        return true;
      },

      applyModelSelection: async ({ providerThread, modelSelection }) => {
        const state = getOrCreateState(providerThread, modelSelection);
        state.modelSelection = modelSelection;
        const ts = new Date().toISOString();
        session = {
          ...session,
          modelSelection,
          capabilities: {
            ...session.capabilities,
            negotiatedModel: this.normalizeModelId(modelSelection.model),
          },
          updatedAt: ts,
        };
      },

      applyThreadTitle: async ({ providerThread, title }) => {
        const state = getOrCreateState(providerThread, session.modelSelection);
        state.title = title;
      },

      steerTurn: async ({ providerThread, text }) => {
        const state = getOrCreateState(providerThread, session.modelSelection);
        state.pendingSteers.push(text);
      },

      interruptTurn: async ({ providerTurnId }) => {
        const ctrl = this.activeTurnControllers.get(providerTurnId);
        if (ctrl && !ctrl.signal.aborted) {
          ctrl.abort(new Error(`Turn ${providerTurnId} interrupted`));
        }
      },

      readThreadSnapshot: async ({ providerThread }) => {
        const state = getOrCreateState(providerThread, session.modelSelection);
        return {
          providerThread: state.providerThread,
          messages: [...state.messages],
          runtimeRequests: [],
        };
      },

      rollbackThread: async ({ providerThread, target }) => {
        const state = getOrCreateState(providerThread, session.modelSelection);
        if (target.type === 'thread_start') {
          state.turns = [];
          state.chatHistory = [];
          state.messages = [];
          state.pendingSteers = [];
          state.providerThread = {
            ...state.providerThread,
            lastRunOrdinal: 0,
            updatedAt: new Date().toISOString(),
          };
        } else {
          const cutoffOrdinal = target.appRunOrdinal;
          state.turns = state.turns.filter((t) => t.ordinal <= cutoffOrdinal);
          const keptTurnIds = new Set(state.turns.map((t) => t.id));
          state.chatHistory = state.chatHistory.filter(
            (m) =>
              (m.runOrdinal !== undefined && m.runOrdinal <= cutoffOrdinal) ||
              (m.providerTurnId !== undefined && keptTurnIds.has(m.providerTurnId)) ||
              (m.runOrdinal === undefined && m.providerTurnId === undefined),
          );
          const maxMsgCount = Math.min(state.messages.length, state.chatHistory.length);
          state.messages = state.messages.slice(0, maxMsgCount);
          state.providerThread = {
            ...state.providerThread,
            lastRunOrdinal: cutoffOrdinal,
            updatedAt: new Date().toISOString(),
          };
        }
        return {
          providerThread: state.providerThread,
          messages: [...state.messages],
          runtimeRequests: [],
        };
      },

      forkThread: async (forkInput) => {
        const source = getOrCreateState(forkInput.sourceProviderThread, session.modelSelection);
        const cutoffTurnIdx = forkInput.providerTurnId
          ? source.turns.findIndex((t) => t.id === forkInput.providerTurnId)
          : source.turns.length - 1;
        const keptTurns =
          cutoffTurnIdx >= 0 ? source.turns.slice(0, cutoffTurnIdx + 1) : [...source.turns];
        const keptTurnIds = new Set(keptTurns.map((t) => t.id));
        const maxOrdinal = keptTurns.reduce((m, t) => Math.max(m, t.ordinal), 0);

        const forkedChat = source.chatHistory
          .filter(
            (entry) =>
              entry.providerTurnId === undefined ||
              keptTurnIds.has(entry.providerTurnId) ||
              (entry.runOrdinal !== undefined && entry.runOrdinal <= maxOrdinal),
          )
          .map((entry) => ({ ...entry }));

        const newId = `pth-${crypto.randomBytes(6).toString('hex')}`;
        const ts = new Date().toISOString();
        const forkedProviderThread: ProviderThread = {
          id: newId,
          appThreadId: forkInput.targetThreadId,
          providerInstanceId: this.instanceId,
          driver: this.driver,
          nativeThreadRef: {
            nativeId: `byok-fork-${newId}`,
            driver: this.driver,
            instanceId: this.instanceId,
          },
          status: 'active',
          contextUsage: source.providerThread.contextUsage,
          lastRunOrdinal: maxOrdinal,
          createdAt: ts,
          updatedAt: ts,
        };
        sessionThreadIds.add(newId);
        this.threads.set(newId, {
          providerThread: forkedProviderThread,
          modelSelection: forkInput.modelSelection ?? source.modelSelection,
          title: source.title,
          messages: source.messages.slice(0, forkedChat.length).map((m) => ({
            ...m,
            threadId: forkInput.targetThreadId,
          })),
          chatHistory: forkedChat,
          pendingSteers: [],
          injectedContext: source.injectedContext,
          turns: keptTurns.map((t) => ({
            ...t,
            providerThreadId: newId,
            threadId: forkInput.targetThreadId,
          })),
        });
        return forkedProviderThread;
      },

      startTurn: async (turnInput) => {
        const state = getOrCreateState(turnInput.providerThread, turnInput.modelSelection);
        const turnId: ProviderTurnId = `pturn-${crypto.randomBytes(6).toString('hex')}`;
        const assistantMsgId: MessageId = `amsg-${turnInput.runId}`;
        const assistantItemId = `item-assistant-${turnInput.runId}`;
        const reasoningItemId = `item-reasoning-${turnInput.runId}`;
        const startedAt = new Date().toISOString();
        const turnCtrl = new AbortController();
        this.activeTurnControllers.set(turnId, turnCtrl);
        sessionTurnControllers.set(turnId, turnCtrl);

        const onOuterAbort = () => {
          if (!turnCtrl.signal.aborted) {
            turnCtrl.abort(turnInput.signal?.reason ?? new Error('Turn aborted'));
          }
        };
        if (turnInput.signal?.aborted) onOuterAbort();
        else turnInput.signal?.addEventListener('abort', onOuterAbort, { once: true });

        const emit = async (ev: ProviderAdapterEvent) => {
          await turnInput.onEvent?.(ev);
        };

        // Always enforce hard USD budget circuit breaker BEFORE opening any upstream call.
        let reservationId: string | null = null;
        try {
          checkSessionBudgetOrThrow(turnInput.councilId, turnInput.budgetCapUsd ?? undefined);
          const effectiveModel = this.normalizeModelId(
            state.modelSelection.model || turnInput.modelSelection.model,
          );
          const effectiveProvider = getProviderFromModelId(effectiveModel);
          const steerBlock =
            state.pendingSteers.length > 0
              ? `\n\n[Additional steering instructions]\n${state.pendingSteers.splice(0).join('\n')}`
              : '';
          const userPrompt = `${turnInput.message.text}${steerBlock}`;
          const systemInstruction = state.injectedContext
            ? `${turnInput.message.systemInstruction ?? this.defaultSystemInstruction}\n\n${state.injectedContext}`
            : (turnInput.message.systemInstruction ?? this.defaultSystemInstruction);

          const promptChars =
            systemInstruction.length +
            userPrompt.length +
            state.chatHistory.reduce((acc, m) => acc + m.content.length, 0);

          const resv = reserveSessionBudget({
            councilId: turnInput.councilId,
            estimatedMaxCostUsd: 0.0001,
            overrideCap: turnInput.budgetCapUsd ?? undefined,
          });
          reservationId = resv.reservationId;

          const turn: ProviderTurn = {
            id: turnId,
            threadId: turnInput.threadId,
            providerThreadId: state.providerThread.id,
            runId: turnInput.runId,
            runAttemptId: turnInput.attemptId,
            nodeId: turnInput.rootNodeId,
            ordinal: turnInput.runOrdinal,
            status: 'running',
            nativeTurnId: turnId,
            startedAt,
            completedAt: null,
            updatedAt: startedAt,
          };
          state.turns.push(turn);
          state.providerThread = {
            ...state.providerThread,
            lastRunOrdinal: turnInput.runOrdinal,
            updatedAt: startedAt,
          };
          state.chatHistory.push({
            role: 'user',
            content: userPrompt,
            providerTurnId: turnId,
            runOrdinal: turnInput.runOrdinal,
          });
          state.messages.push({
            id: turnInput.message.messageId,
            threadId: turnInput.threadId,
            runId: turnInput.runId,
            role: 'user',
            text: userPrompt,
            streaming: false,
            attachments: [],
            createdBy: 'user',
            creationSource: turnInput.delegated ? 'delegation' : 'api',
            createdAt: startedAt,
            updatedAt: startedAt,
          });

          session = { ...session, status: 'running', updatedAt: startedAt };
          await emit({ type: 'provider_session.updated', driver: this.driver, providerSession: session });
          await emit({ type: 'provider_thread.updated', driver: this.driver, providerThread: state.providerThread });
          await emit({
            type: 'provider_turn.updated',
            driver: this.driver,
            threadId: turnInput.threadId,
            providerTurn: turn,
          });

          let accumulatedText = '';
          let accumulatedThought = '';
          let latestResult: ModelGenerationResult | null = null;
          let stepOrdinal = 0;
          const MAX_STEER_CONTINUATIONS = 6;
          let activeUserPrompt = userPrompt;
          let totalPromptChars = promptChars;

          while (!turnCtrl.signal.aborted) {
            if (stepOrdinal > 0) {
              checkSessionBudgetOrThrow(turnInput.councilId, turnInput.budgetCapUsd ?? undefined);
              const steerText = state.pendingSteers.splice(0).join('\n').trim();
              if (!steerText) break;
              activeUserPrompt = steerText;
              totalPromptChars += steerText.length;
              state.chatHistory.push({
                role: 'user',
                content: steerText,
                providerTurnId: turnId,
                runOrdinal: turnInput.runOrdinal,
              });
              // Separate consecutive assistant chunks cleanly when continuing after a mid-run steer.
              if (accumulatedText && !accumulatedText.endsWith('\n')) {
                accumulatedText += '\n\n';
              }
            }

            // For delegated subagents, automatically ground against the Council Knowledge Vault
            // and emit structured `search` + `resource_read` work-log items (enabling 1-click PDF jump).
            let vaultContextBlock = '';
            if (turnInput.delegated && turnInput.councilId && stepOrdinal === 0) {
              try {
                const tSearchStart = Date.now();
                const searchRes = hybridSearchLibrary({
                  query: activeUserPrompt.slice(0, 400),
                  councilId: turnInput.councilId,
                  topK: 4,
                });
                if (searchRes.hits.length > 0) {
                  const searchNow = new Date().toISOString();
                  await emit({
                    type: 'turn_item.updated',
                    driver: this.driver,
                    turnItem: {
                      id: `item-vsearch-${turnId}`,
                      threadId: turnInput.threadId,
                      runId: turnInput.runId,
                      nodeId: turnInput.rootNodeId,
                      providerThreadId: state.providerThread.id,
                      providerTurnId: turnId,
                      nativeItemRef: null,
                      parentItemId: null,
                      ordinal: 0,
                      status: 'completed',
                      title: `Vault search “${activeUserPrompt.slice(0, 64)}”`,
                      startedAt,
                      completedAt: searchNow,
                      updatedAt: searchNow,
                      type: 'search',
                      engine: 'vault',
                      query: activeUserPrompt.slice(0, 160),
                      provider: 'Knowledge Vault',
                      resultCount: searchRes.hits.length,
                      durationMs: Math.max(1, Date.now() - tSearchStart),
                      sources: searchRes.hits.map((h) => ({
                        title: h.docTitle || h.filename || h.docId,
                        url: `vault://${h.docId}#page=${h.pageNumber}`,
                        domain: 'vault',
                        snippet: h.text.slice(0, 260),
                      })),
                    },
                  });

                  const excerpts: string[] = [];
                  for (let hi = 0; hi < Math.min(3, searchRes.hits.length); hi += 1) {
                    const hit = searchRes.hits[hi]!;
                    excerpts.push(
                      `[Vault: ${hit.docTitle || hit.filename} · p.${hit.pageNumber}]\n${hit.text.slice(0, 700)}`,
                    );
                    await emit({
                      type: 'turn_item.updated',
                      driver: this.driver,
                      turnItem: {
                        id: `item-vread-${turnId}-${hi}`,
                        threadId: turnInput.threadId,
                        runId: turnInput.runId,
                        nodeId: turnInput.rootNodeId,
                        providerThreadId: state.providerThread.id,
                        providerTurnId: turnId,
                        nativeItemRef: null,
                        parentItemId: null,
                        ordinal: 0,
                        status: 'completed',
                        title: `Read ${hit.docTitle || hit.filename} (p. ${hit.pageNumber})`,
                        startedAt,
                        completedAt: searchNow,
                        updatedAt: searchNow,
                        type: 'resource_read',
                        resourceKind: 'pdf_page',
                        uri: hit.filename || hit.docTitle,
                        docId: hit.docId,
                        pageNumber: hit.pageNumber,
                        snippet: hit.text.slice(0, 320),
                      },
                    });
                  }
                  vaultContextBlock = `\n\n--- Grounded Knowledge Vault Excerpts ---\n${excerpts.join('\n\n')}`;
                }
              } catch {
                // Vault DB may not be initialized in unit/isolated tests; degrade silently.
              }
            }

            const messagesForGateway: LlmChatMessage[] = state.chatHistory.map((m, idx) => ({
              role: m.role,
              content:
                vaultContextBlock && idx === state.chatHistory.length - 1 && m.role === 'user'
                  ? `${m.content}${vaultContextBlock}`
                  : m.content,
            }));

            const genParams: ModelGenerationParams = {
              model: effectiveModel,
              thinkingLevel: (state.modelSelection.thinkingLevel ?? 'AUTO') as ThinkingLevelOption,
              systemInstruction,
              contents: vaultContextBlock ? `${activeUserPrompt}${vaultContextBlock}` : activeUserPrompt,
              messages: messagesForGateway,
              isSubAgent: Boolean(turnInput.delegated),
              maxOutputTokens: turnInput.maxOutputTokens,
              temperature: turnInput.temperature,
              signal: turnCtrl.signal,
              fetchImpl: this.fetchImpl,
              responseCache: this.responseCache,
              councilId: turnInput.councilId,
              onDelta: async (delta, _offset, thoughtDelta) => {
                if (turnCtrl.signal.aborted) return;
                const nowIso = new Date().toISOString();
                if (thoughtDelta) {
                  accumulatedThought += thoughtDelta;
                  await emit({
                    type: 'turn_item.updated',
                    driver: this.driver,
                    turnItem: {
                      id: reasoningItemId,
                      threadId: turnInput.threadId,
                      runId: turnInput.runId,
                      nodeId: turnInput.rootNodeId,
                      providerThreadId: state.providerThread.id,
                      providerTurnId: turnId,
                      nativeItemRef: null,
                      parentItemId: null,
                      ordinal: 1,
                      status: 'running',
                      title: 'Reasoning',
                      startedAt,
                      completedAt: null,
                      updatedAt: nowIso,
                      type: 'reasoning',
                      text: accumulatedThought,
                      streaming: true,
                    },
                  });
                }
                if (delta) {
                  accumulatedText += delta;
                  await emit({
                    type: 'message.updated',
                    driver: this.driver,
                    message: {
                      id: assistantMsgId,
                      threadId: turnInput.threadId,
                      runId: turnInput.runId,
                      role: 'assistant',
                      text: accumulatedText,
                      streaming: true,
                      attachments: [],
                      createdBy: 'agent',
                      creationSource: 'api',
                      createdAt: startedAt,
                      updatedAt: nowIso,
                    },
                  });
                  await emit({
                    type: 'turn_item.updated',
                    driver: this.driver,
                    turnItem: {
                      id: assistantItemId,
                      threadId: turnInput.threadId,
                      runId: turnInput.runId,
                      nodeId: turnInput.rootNodeId,
                      providerThreadId: state.providerThread.id,
                      providerTurnId: turnId,
                      nativeItemRef: null,
                      parentItemId: null,
                      ordinal: 2,
                      status: 'running',
                      title: 'Assistant Response',
                      startedAt,
                      completedAt: null,
                      updatedAt: nowIso,
                      type: 'assistant_message',
                      messageId: assistantMsgId,
                      text: accumulatedText,
                      streaming: true,
                    },
                  });
                }
              },
            };

            const stepResult =
              turnInput.temperature !== undefined && turnInput.temperature <= 0.2
                ? await this.callModelFn({ ...genParams, onDelta: undefined })
                : await this.streamModelFn(genParams);
            latestResult = stepResult;

            recordSessionLlmUsage({
              councilId: turnInput.councilId,
              provider: effectiveProvider,
              model: stepResult.usedModel || effectiveModel,
              agentName: turnInput.delegated ? turnInput.threadId : 'orchestrator',
              stage: 'orchestration_turn',
              usage: stepResult.usage,
              promptChars: stepOrdinal === 0 ? promptChars : Math.max(0, totalPromptChars - promptChars),
              completionChars: (stepResult.text || '').length,
              truncated: stepResult.truncated,
              budgetCapUsd: turnInput.budgetCapUsd,
            });

            if (turnInput.temperature !== undefined && turnInput.temperature <= 0.2 && stepResult.text) {
              accumulatedText += stepResult.text;
            }
            if (!accumulatedThought && stepResult.thinkingText) {
              accumulatedThought = stepResult.thinkingText;
            }

            stepOrdinal += 1;
            if (state.pendingSteers.length === 0 || stepOrdinal >= MAX_STEER_CONTINUATIONS) {
              break;
            }
          }

          const result = latestResult ?? {
            text: accumulatedText,
            usedModel: effectiveModel,
            durationMs: 0,
            truncated: false,
          };
          const finalText = accumulatedText || result.text;
          const completedAt = new Date().toISOString();

          if (accumulatedThought || result.thinkingText) {
            await emit({
              type: 'turn_item.updated',
              driver: this.driver,
              turnItem: {
                id: reasoningItemId,
                threadId: turnInput.threadId,
                runId: turnInput.runId,
                nodeId: turnInput.rootNodeId,
                providerThreadId: state.providerThread.id,
                providerTurnId: turnId,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1,
                status: 'completed',
                title: 'Reasoning',
                startedAt,
                completedAt,
                updatedAt: completedAt,
                type: 'reasoning',
                text: result.thinkingText ?? accumulatedThought,
                streaming: false,
              },
            });
          }

          const finalMessage: ConversationMessage = {
            id: assistantMsgId,
            threadId: turnInput.threadId,
            runId: turnInput.runId,
            role: 'assistant',
            text: finalText,
            streaming: false,
            attachments: [],
            createdBy: 'agent',
            creationSource: 'api',
            createdAt: startedAt,
            updatedAt: completedAt,
          };
          state.messages.push(finalMessage);
          state.chatHistory.push({
            role: 'assistant',
            content: finalText,
            providerTurnId: turnId,
            runOrdinal: turnInput.runOrdinal,
          });

          const totalUsedTokens = result.usage?.totalTokens ?? Math.ceil((totalPromptChars + finalText.length) / 4);
          const completedTurn: ProviderTurn = {
            ...turn,
            status: 'completed',
            tokenUsage: {
              usedTokens: totalUsedTokens,
              promptTokens: result.usage?.promptTokens,
              completionTokens: result.usage?.completionTokens,
              cachedTokens: result.usage?.cachedTokens,
              updatedAt: completedAt,
            },
            completedAt,
            updatedAt: completedAt,
          };
          const turnIdx = state.turns.findIndex((t) => t.id === turnId);
          if (turnIdx >= 0) state.turns[turnIdx] = completedTurn;
          state.providerThread = {
            ...state.providerThread,
            contextUsage: {
              usedTokens: totalUsedTokens,
              maxTokens: BYOK_CAPABILITIES.maxContextTokens,
              updatedAt: completedAt,
            },
            updatedAt: completedAt,
          };

          await emit({ type: 'message.updated', driver: this.driver, message: finalMessage });
          await emit({
            type: 'turn_item.updated',
            driver: this.driver,
            turnItem: {
              id: assistantItemId,
              threadId: turnInput.threadId,
              runId: turnInput.runId,
              nodeId: turnInput.rootNodeId,
              providerThreadId: state.providerThread.id,
              providerTurnId: turnId,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: 'completed',
              title: 'Assistant Response',
              startedAt,
              completedAt,
              updatedAt: completedAt,
              type: 'assistant_message',
              messageId: assistantMsgId,
              text: finalText,
              streaming: false,
            },
          });
          await emit({
            type: 'provider_turn.updated',
            driver: this.driver,
            threadId: turnInput.threadId,
            providerTurn: completedTurn,
          });
          await emit({
            type: 'provider_thread.updated',
            driver: this.driver,
            providerThread: state.providerThread,
          });
          await emit({
            type: 'turn.terminal',
            driver: this.driver,
            threadId: turnInput.threadId,
            providerThreadId: state.providerThread.id,
            providerTurnId: turnId,
            runOrdinal: turnInput.runOrdinal,
            status: 'completed',
            failure: null,
            threadDisposition: 'reusable',
          });
        } catch (err) {
          const endedAt = new Date().toISOString();
          const failedTurnIdx = state.turns.findIndex((t) => t.id === turnId);
          if (turnCtrl.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
            if (failedTurnIdx >= 0) {
              state.turns[failedTurnIdx] = {
                ...state.turns[failedTurnIdx],
                status: 'interrupted',
                completedAt: endedAt,
                updatedAt: endedAt,
              };
            }
            state.providerThread = { ...state.providerThread, updatedAt: endedAt };
            await emit({
              type: 'turn.terminal',
              driver: this.driver,
              threadId: turnInput.threadId,
              providerThreadId: state.providerThread.id,
              providerTurnId: turnId,
              runOrdinal: turnInput.runOrdinal,
              status: 'interrupted',
              failure: null,
              threadDisposition: 'reusable',
            });
            return;
          }

          const classified = classifyByokProviderFailure(err);
          if (failedTurnIdx >= 0) {
            state.turns[failedTurnIdx] = {
              ...state.turns[failedTurnIdx],
              status: 'failed',
              completedAt: endedAt,
              updatedAt: endedAt,
            };
          }
          state.providerThread = { ...state.providerThread, updatedAt: endedAt };
          await emit({
            type: 'turn_item.updated',
            driver: this.driver,
            rateLimited: classified.rateLimited,
            turnItem: {
              id: `item-error-${turnInput.runId}`,
              threadId: turnInput.threadId,
              runId: turnInput.runId,
              nodeId: turnInput.rootNodeId,
              providerThreadId: state.providerThread.id,
              providerTurnId: turnId,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 3,
              status: 'failed',
              title: classified.failure.class === 'usage_limit' ? 'Usage limit reached' : 'Provider error',
              startedAt,
              completedAt: endedAt,
              updatedAt: endedAt,
              type: 'error',
              failure: classified.failure,
            },
          });
          await emit({
            type: 'turn.terminal',
            driver: this.driver,
            threadId: turnInput.threadId,
            providerThreadId: state.providerThread.id,
            providerTurnId: turnId,
            runOrdinal: turnInput.runOrdinal,
            status: 'failed',
            failure: classified.failure,
            rateLimited: classified.rateLimited,
            ...(classified.modelCooldown ? { modelCooldown: classified.modelCooldown } : {}),
            threadDisposition: 'reusable',
          });
          if (err instanceof BudgetExceededError) throw err;
        } finally {
          if (reservationId) {
            settleSessionBudgetReservation(turnInput.councilId, reservationId);
          }
          turnInput.signal?.removeEventListener('abort', onOuterAbort);
          this.activeTurnControllers.delete(turnId);
          sessionTurnControllers.delete(turnId);
          session = { ...session, status: 'ready', updatedAt: new Date().toISOString() };
        }
      },

      close: async () => {
        for (const [turnId, ctrl] of sessionTurnControllers.entries()) {
          if (!ctrl.signal.aborted) ctrl.abort(new Error('Session closed'));
          this.activeTurnControllers.delete(turnId);
        }
        sessionTurnControllers.clear();
        for (const threadId of sessionThreadIds) {
          this.threads.delete(threadId);
        }
        sessionThreadIds.clear();
        session = { ...session, status: 'stopped', updatedAt: new Date().toISOString() };
      },
    };

    return runtime;
  }
}

export function createByokAdaptersForAllProviders(
  options?: Omit<ByokProviderAdapterOptions, 'provider' | 'instanceId'>,
): Array<ByokProviderAdapter> {
  return LLM_PROVIDER_IDS.map((provider) => new ByokProviderAdapter({ ...options, provider }));
}
