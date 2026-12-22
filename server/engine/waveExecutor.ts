export type WaveTaskStatus = 'completed' | 'failed' | 'aborted' | 'skipped';

export interface WaveTaskExecutionContext<TItem> {
  item: TItem;
  id: string;
  index: number;
  waveIndex: number;
  attempt: number;
  model: string;
  signal: AbortSignal;
}

export interface WaveTaskOutcome<TResult> {
  id: string;
  index: number;
  waveIndex: number;
  status: WaveTaskStatus;
  value?: TResult;
  error?: string;
  attempts: number;
  modelUsed: string;
  durationMs: number;
}

export interface WaveCheckpoint<TResult> {
  waveIndex: number;
  totalWaves: number;
  waveOutcomes: WaveTaskOutcome<TResult>[];
  completedCount: number;
  failedCount: number;
  abortedCount: number;
  skippedCount: number;
  effectiveConcurrency: number;
  rateLimitHits: number;
}

export interface WaveFallbackContext<TItem> {
  item: TItem;
  id: string;
  attempt: number;
  failedModel: string;
  nextModel: string;
  error: unknown;
  isRateLimit: boolean;
}

export interface WaveExecutionParams<TItem, TResult> {
  items: TItem[];
  getItemId?: (item: TItem, index: number) => string;
  getInitialModel?: (item: TItem, index: number) => string;
  getFallbackModels?: (item: TItem, index: number) => string[];
  execute: (ctx: WaveTaskExecutionContext<TItem>) => Promise<TResult>;
  concurrency?: number;
  minConcurrency?: number;
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  jitterRatio?: number;
  signal?: AbortSignal;
  completedIds?: ReadonlySet<string>;
  previousResults?: ReadonlyMap<string, TResult>;
  onRetryWithFallback?: (info: WaveFallbackContext<TItem>) => string | void | Promise<string | void>;
  onWaveComplete?: (checkpoint: WaveCheckpoint<TResult>) => void | Promise<void>;
  onTaskComplete?: (outcome: WaveTaskOutcome<TResult>) => void | Promise<void>;
}

export interface WaveExecutionSummary<TResult> {
  outcomes: WaveTaskOutcome<TResult>[];
  completed: WaveTaskOutcome<TResult>[];
  failed: WaveTaskOutcome<TResult>[];
  aborted: WaveTaskOutcome<TResult>[];
  skipped: WaveTaskOutcome<TResult>[];
  totalItems: number;
  totalWaves: number;
  maxObservedConcurrency: number;
  rateLimitHits: number;
  totalDurationMs: number;
  abortedEarly: boolean;
}

const DEFAULT_CONCURRENCY = 6;
const DEFAULT_MIN_CONCURRENCY = 1;
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_BASE_BACKOFF_MS = 250;
const DEFAULT_MAX_BACKOFF_MS = 8_000;
const DEFAULT_JITTER_RATIO = 0.25;

class TaskTimeoutError extends Error {
  readonly code = 'ETIMEDOUT';
  readonly isTimeout = true;
  constructor(timeoutMs: number) {
    super(`Task timed out after ${timeoutMs}ms`);
    this.name = 'TaskTimeoutError';
  }
}

class OuterAbortError extends Error {
  readonly isOuterAbort = true;
  constructor() {
    super('Wave execution aborted by caller signal');
    this.name = 'OuterAbortError';
  }
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function getErrorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const record = error as Record<string, unknown>;
  const direct = record.status ?? record.statusCode ?? record.httpStatus;
  if (typeof direct === 'number') return direct;
  if (record.response && typeof record.response === 'object') {
    const nested = (record.response as Record<string, unknown>).status;
    if (typeof nested === 'number') return nested;
  }
  return undefined;
}

export function isRateLimitError(error: unknown): boolean {
  const status = getErrorStatus(error);
  if (status === 429) return true;
  const msg = getErrorMessage(error).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('rate limit') ||
    msg.includes('rate_limit') ||
    msg.includes('too many requests') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota exceeded')
  );
}

export function isTransientProviderError(error: unknown): boolean {
  if (error instanceof OuterAbortError) return false;
  if (error instanceof TaskTimeoutError) return true;
  if (isRateLimitError(error)) return true;
  const status = getErrorStatus(error);
  if (typeof status === 'number' && status >= 500 && status <= 599) return true;
  const msg = getErrorMessage(error).toLowerCase();
  return (
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('etimedout') ||
    msg.includes('econnreset') ||
    msg.includes('econnrefused') ||
    msg.includes('fetch failed') ||
    msg.includes('network error') ||
    msg.includes('overloaded') ||
    msg.includes('service unavailable') ||
    msg.includes('internal server error') ||
    msg.includes('bad gateway') ||
    /\b50[0234]\b/.test(msg)
  );
}

function computeBackoffMs(
  attempt: number,
  baseBackoffMs: number,
  maxBackoffMs: number,
  jitterRatio: number,
): number {
  if (baseBackoffMs <= 0) return 0;
  const exp = Math.min(maxBackoffMs, baseBackoffMs * 2 ** Math.max(0, attempt - 1));
  if (jitterRatio <= 0) return Math.round(exp);
  const delta = exp * jitterRatio;
  const jittered = exp + (Math.random() * 2 - 1) * delta;
  return Math.max(0, Math.round(jittered));
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(new OuterAbortError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new OuterAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function runAttemptWithTimeout<TItem, TResult>(
  execute: (ctx: WaveTaskExecutionContext<TItem>) => Promise<TResult>,
  ctxWithoutSignal: Omit<WaveTaskExecutionContext<TItem>, 'signal'>,
  timeoutMs: number,
  outerSignal?: AbortSignal,
): Promise<TResult> {
  if (outerSignal?.aborted) {
    throw new OuterAbortError();
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onOuterAbort: (() => void) | undefined;

  const racePromise = new Promise<never>((_, reject) => {
    onOuterAbort = () => {
      controller.abort(outerSignal?.reason);
      reject(new OuterAbortError());
    };
    if (outerSignal) {
      outerSignal.addEventListener('abort', onOuterAbort, { once: true });
    }
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        const timeoutErr = new TaskTimeoutError(timeoutMs);
        controller.abort(timeoutErr);
        reject(timeoutErr);
      }, timeoutMs);
    }
  });

  try {
    const executionPromise = Promise.resolve().then(() =>
      execute({
        ...ctxWithoutSignal,
        signal: controller.signal,
      }),
    );
    // Prevent unhandledRejection when timeout/abort wins the race before execute() settles.
    executionPromise.catch(() => undefined);
    return await Promise.race([executionPromise, racePromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    if (outerSignal && onOuterAbort) {
      outerSignal.removeEventListener('abort', onOuterAbort);
    }
  }
}

export async function executeBoundedWaves<TItem, TResult>(
  params: WaveExecutionParams<TItem, TResult>,
): Promise<WaveExecutionSummary<TResult>> {
  const startedAt = Date.now();
  const items = params.items;
  const maxConcurrency = Math.max(1, Math.floor(params.concurrency ?? DEFAULT_CONCURRENCY));
  const minConcurrency = Math.max(1, Math.min(maxConcurrency, Math.floor(params.minConcurrency ?? DEFAULT_MIN_CONCURRENCY)));
  const timeoutMs = params.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = Math.max(0, Math.floor(params.maxRetries ?? DEFAULT_MAX_RETRIES));
  const baseBackoffMs = Math.max(0, params.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS);
  const maxBackoffMs = Math.max(baseBackoffMs, params.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS);
  const jitterRatio = Math.max(0, Math.min(1, params.jitterRatio ?? DEFAULT_JITTER_RATIO));
  const getItemId = params.getItemId ?? ((_item, index) => `task-${index + 1}`);
  const getInitialModel = params.getInitialModel ?? (() => 'default');
  const getFallbackModels = params.getFallbackModels ?? (() => []);

  const outcomes: WaveTaskOutcome<TResult>[] = new Array(items.length);
  const pendingIndices: number[] = [];

  let completedCount = 0;
  let failedCount = 0;
  let abortedCount = 0;
  let skippedCount = 0;
  let rateLimitHits = 0;
  let maxObservedConcurrency = 0;
  let activeInFlight = 0;
  let abortedEarly = false;

  for (let i = 0; i < items.length; i += 1) {
    const id = getItemId(items[i], i);
    if (params.completedIds?.has(id)) {
      const outcome: WaveTaskOutcome<TResult> = {
        id,
        index: i,
        waveIndex: -1,
        status: 'skipped',
        value: params.previousResults?.get(id),
        attempts: 0,
        modelUsed: getInitialModel(items[i], i),
        durationMs: 0,
      };
      outcomes[i] = outcome;
      skippedCount += 1;
      if (params.onTaskComplete) {
        await params.onTaskComplete(outcome);
      }
    } else {
      pendingIndices.push(i);
    }
  }

  let cursor = 0;
  let waveIndex = 0;
  let effectiveConcurrency = maxConcurrency;

  while (cursor < pendingIndices.length) {
    if (params.signal?.aborted) {
      abortedEarly = true;
      for (let j = cursor; j < pendingIndices.length; j += 1) {
        const idx = pendingIndices[j];
        const id = getItemId(items[idx], idx);
        const outcome: WaveTaskOutcome<TResult> = {
          id,
          index: idx,
          waveIndex,
          status: 'aborted',
          error: 'Aborted before wave start',
          attempts: 0,
          modelUsed: getInitialModel(items[idx], idx),
          durationMs: 0,
        };
        outcomes[idx] = outcome;
        abortedCount += 1;
        if (params.onTaskComplete) {
          await params.onTaskComplete(outcome);
        }
      }
      break;
    }

    const waveSlice = pendingIndices.slice(cursor, cursor + effectiveConcurrency);
    cursor += waveSlice.length;
    let waveRateLimitHits = 0;

    const waveOutcomes = await Promise.all(
      waveSlice.map(async (itemIndex): Promise<WaveTaskOutcome<TResult>> => {
        const item = items[itemIndex];
        const id = getItemId(item, itemIndex);
        const taskStartedAt = Date.now();
        let currentModel = getInitialModel(item, itemIndex);
        const fallbackModels = getFallbackModels(item, itemIndex).filter((m) => m && m !== currentModel);
        let fallbackCursor = 0;
        let attempts = 0;
        let lastError: unknown;

        activeInFlight += 1;
        if (activeInFlight > maxObservedConcurrency) {
          maxObservedConcurrency = activeInFlight;
        }

        try {
          while (attempts <= maxRetries) {
            if (params.signal?.aborted) {
              return {
                id,
                index: itemIndex,
                waveIndex,
                status: 'aborted',
                error: 'Aborted by caller signal',
                attempts,
                modelUsed: currentModel,
                durationMs: Date.now() - taskStartedAt,
              };
            }

            attempts += 1;
            try {
              const value = await runAttemptWithTimeout(
                params.execute,
                {
                  item,
                  id,
                  index: itemIndex,
                  waveIndex,
                  attempt: attempts,
                  model: currentModel,
                },
                timeoutMs,
                params.signal,
              );
              return {
                id,
                index: itemIndex,
                waveIndex,
                status: 'completed',
                value,
                attempts,
                modelUsed: currentModel,
                durationMs: Date.now() - taskStartedAt,
              };
            } catch (error) {
              lastError = error;
              if (error instanceof OuterAbortError || params.signal?.aborted) {
                return {
                  id,
                  index: itemIndex,
                  waveIndex,
                  status: 'aborted',
                  error: getErrorMessage(error),
                  attempts,
                  modelUsed: currentModel,
                  durationMs: Date.now() - taskStartedAt,
                };
              }

              const hitRateLimit = isRateLimitError(error);
              if (hitRateLimit) {
                waveRateLimitHits += 1;
                rateLimitHits += 1;
              }

              const retryable = isTransientProviderError(error);
              if (!retryable || attempts > maxRetries) {
                break;
              }

              const failedModel = currentModel;
              let nextModel = currentModel;
              if (fallbackCursor < fallbackModels.length) {
                nextModel = fallbackModels[fallbackCursor];
                fallbackCursor += 1;
              }

              if (params.onRetryWithFallback) {
                try {
                  const overrideModel = await params.onRetryWithFallback({
                    item,
                    id,
                    attempt: attempts,
                    failedModel,
                    nextModel,
                    error,
                    isRateLimit: hitRateLimit,
                  });
                  if (typeof overrideModel === 'string' && overrideModel.trim().length > 0) {
                    nextModel = overrideModel.trim();
                  }
                } catch {
                  // Fall back to default nextModel if hook throws
                }
              }

              currentModel = nextModel;
              const delayMs = computeBackoffMs(attempts, baseBackoffMs, maxBackoffMs, jitterRatio);
              try {
                await sleepWithSignal(delayMs, params.signal);
              } catch (sleepError) {
                return {
                  id,
                  index: itemIndex,
                  waveIndex,
                  status: 'aborted',
                  error: getErrorMessage(sleepError),
                  attempts,
                  modelUsed: currentModel,
                  durationMs: Date.now() - taskStartedAt,
                };
              }
            }
          }

          return {
            id,
            index: itemIndex,
            waveIndex,
            status: 'failed',
            error: getErrorMessage(lastError),
            attempts,
            modelUsed: currentModel,
            durationMs: Date.now() - taskStartedAt,
          };
        } finally {
          activeInFlight -= 1;
        }
      }),
    );

    for (const outcome of waveOutcomes) {
      outcomes[outcome.index] = outcome;
      if (outcome.status === 'completed') completedCount += 1;
      else if (outcome.status === 'failed') failedCount += 1;
      else if (outcome.status === 'aborted') abortedCount += 1;
      if (params.onTaskComplete) {
        await params.onTaskComplete(outcome);
      }
    }

    if (waveRateLimitHits > 0) {
      effectiveConcurrency = Math.max(minConcurrency, Math.floor(effectiveConcurrency / 2));
    } else if (effectiveConcurrency < maxConcurrency) {
      effectiveConcurrency = Math.min(maxConcurrency, effectiveConcurrency + 1);
    }

    const remainingPending = pendingIndices.length - cursor;
    const estimatedRemainingWaves = remainingPending > 0 ? Math.ceil(remainingPending / effectiveConcurrency) : 0;

    if (params.onWaveComplete) {
      await params.onWaveComplete({
        waveIndex,
        totalWaves: waveIndex + 1 + estimatedRemainingWaves,
        waveOutcomes,
        completedCount,
        failedCount,
        abortedCount,
        skippedCount,
        effectiveConcurrency,
        rateLimitHits,
      });
    }

    waveIndex += 1;
  }

  const completed: WaveTaskOutcome<TResult>[] = [];
  const failed: WaveTaskOutcome<TResult>[] = [];
  const aborted: WaveTaskOutcome<TResult>[] = [];
  const skipped: WaveTaskOutcome<TResult>[] = [];

  for (const outcome of outcomes) {
    if (!outcome) continue;
    if (outcome.status === 'completed') completed.push(outcome);
    else if (outcome.status === 'failed') failed.push(outcome);
    else if (outcome.status === 'aborted') aborted.push(outcome);
    else if (outcome.status === 'skipped') skipped.push(outcome);
  }

  return {
    outcomes,
    completed,
    failed,
    aborted,
    skipped,
    totalItems: items.length,
    totalWaves: waveIndex,
    maxObservedConcurrency,
    rateLimitHits,
    totalDurationMs: Date.now() - startedAt,
    abortedEarly,
  };
}
