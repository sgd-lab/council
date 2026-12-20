import type { ChatMessageStatus, OrchestrationStage } from '../../src/council/types';
import { hasCouncilSessionInDb, updateChatMessagePartialText } from '../chatsDb';

export interface StreamTokenDeltaEvent {
  councilId: string;
  messageId: string;
  runId: string;
  offset: number;
  delta: string;
}

export class PartialStreamError extends Error {
  public readonly partialText: string;
  public readonly usedModel?: string;
  public readonly offset: number;
  public readonly originalError: unknown;

  constructor(params: {
    message: string;
    partialText: string;
    usedModel?: string;
    originalError?: unknown;
  }) {
    super(params.message);
    this.name = 'PartialStreamError';
    this.partialText = params.partialText;
    this.usedModel = params.usedModel;
    this.offset = params.partialText.length;
    this.originalError = params.originalError;
  }
}

export interface PartialTextFlusher {
  appendDelta: (delta: string, offsetOverride?: number) => void;
  getText: () => string;
  getOffset: () => number;
  flush: (finalOptions?: {
    status?: ChatMessageStatus;
    stage?: OrchestrationStage;
    text?: string;
    errorMessage?: string | null;
    force?: boolean;
  }) => void;
  dispose: () => void;
}

export interface CreatePartialTextFlusherOptions {
  councilId: string;
  messageId: string;
  runId: string;
  throttleMs?: number;
  initialText?: string;
  isActive?: () => boolean;
  onEmitDelta?: (event: StreamTokenDeltaEvent) => void;
  onLocalUpdate?: (partialText: string, status?: ChatMessageStatus) => void;
}

export function createPartialTextFlusher(
  options: CreatePartialTextFlusherOptions,
): PartialTextFlusher {
  const throttleMs = Math.max(50, Math.floor(options.throttleMs ?? 500));
  let accumulated = options.initialText ?? '';
  let lastFlushedLen = accumulated.length;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const persistNow = (finalOptions?: {
    status?: ChatMessageStatus;
    stage?: OrchestrationStage;
    text?: string;
    errorMessage?: string | null;
    force?: boolean;
  }) => {
    if (options.isActive && !options.isActive()) return;
    if (!finalOptions?.force && !finalOptions?.status && accumulated.length === lastFlushedLen) {
      return;
    }
    lastFlushedLen = accumulated.length;
    options.onLocalUpdate?.(accumulated, finalOptions?.status);
    try {
      if (hasCouncilSessionInDb(options.councilId)) {
        updateChatMessagePartialText({
          councilId: options.councilId,
          messageId: options.messageId,
          partialText: accumulated,
          runId: options.runId,
          ...(finalOptions?.status ? { status: finalOptions.status } : {}),
          ...(finalOptions?.stage ? { stage: finalOptions.stage } : {}),
          ...(finalOptions?.text !== undefined ? { text: finalOptions.text } : {}),
          ...(finalOptions?.errorMessage !== undefined ? { errorMessage: finalOptions.errorMessage } : {}),
        });
      }
    } catch (err) {
      console.error(`[streaming] Failed to persist partial_text for ${options.councilId}/${options.messageId}:`, err);
    }
  };

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const appendDelta = (delta: string, offsetOverride?: number) => {
    if (disposed || !delta) return;
    if (options.isActive && !options.isActive()) return;
    const offset = offsetOverride !== undefined ? offsetOverride : accumulated.length;
    accumulated += delta;
    options.onEmitDelta?.({
      councilId: options.councilId,
      messageId: options.messageId,
      runId: options.runId,
      offset,
      delta,
    });
    if (timer === null) {
      timer = setTimeout(() => {
        timer = null;
        persistNow({ status: 'streaming' });
      }, throttleMs);
      timer.unref?.();
    }
  };

  const flush: PartialTextFlusher['flush'] = (finalOptions) => {
    clearTimer();
    persistNow({ ...finalOptions, force: finalOptions?.force ?? true });
  };

  const dispose = () => {
    clearTimer();
    disposed = true;
  };

  return {
    appendDelta,
    getText: () => accumulated,
    getOffset: () => accumulated.length,
    flush,
    dispose,
  };
}
