export class LiveStreamBufferError extends Error {
  readonly code = 'LIVE_STREAM_BUFFER_FULL';

  constructor(
    message = 'The live event buffer is full. Resume from the last received sequence.',
  ) {
    super(message);
    this.name = 'LiveStreamBufferError';
  }
}

export const LIVE_STREAM_MAX_ITEMS = 1_000;
export const LIVE_STREAM_MAX_SERIALIZED_BYTES = 8 * 1024 * 1024;
const MAX_ESTIMATE_DEPTH = 32;

export interface RetainedLiveItem<A> {
  readonly value: A;
  readonly serializedBytes: number;
}

export interface LiveStreamLimits {
  readonly maxItems?: number;
  readonly maxSerializedBytes?: number;
}

export interface LiveStreamUsage {
  readonly retainedItems: number;
  readonly retainedSerializedBytes: number;
}

// Escapes grow a string past its UTF-8 length: newlines double, control characters and lone surrogates take six bytes.
const JSON_STRING_ESCAPE = /["\\\u0000-\u001f]/;

export function jsonStringBytes(value: string): number {
  const len = value.length;
  if (len <= 64) {
    let bytes = 2;
    for (let i = 0; i < len; i += 1) {
      const code = value.charCodeAt(i);
      if (code >= 0x20 && code <= 0x7f) {
        bytes += code === 0x22 || code === 0x5c ? 2 : 1;
      } else if (code < 0x20) {
        bytes +=
          code === 0x0a || code === 0x0d || code === 0x09 || code === 0x08 || code === 0x0c
            ? 2
            : 6;
      } else if (code < 0x800) {
        bytes += 2;
      } else if (code >= 0xd800 && code <= 0xdfff) {
        if (code <= 0xdbff && i + 1 < len) {
          const next = value.charCodeAt(i + 1);
          if (next >= 0xdc00 && next <= 0xdfff) {
            bytes += 4;
            i += 1;
            continue;
          }
        }
        bytes += 6;
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }
  const maybeWellFormed = value as string & { isWellFormed?: () => boolean };
  const wellFormed =
    typeof maybeWellFormed.isWellFormed === 'function' ? maybeWellFormed.isWellFormed() : true;
  return JSON_STRING_ESCAPE.test(value) || !wellFormed
    ? Buffer.byteLength(JSON.stringify(value))
    : 2 + Buffer.byteLength(value);
}

export function estimateJsonBytes(value: unknown, depth = 0): number {
  switch (typeof value) {
    case 'string':
      return jsonStringBytes(value);
    case 'number': {
      if (!Number.isFinite(value)) return 4;
      if (Number.isInteger(value) && value >= 0 && value < 1_000_000_000) {
        if (value < 10) return 1;
        if (value < 100) return 2;
        if (value < 1_000) return 3;
        if (value < 10_000) return 4;
        if (value < 100_000) return 5;
        if (value < 1_000_000) return 6;
        if (value < 10_000_000) return 7;
        if (value < 100_000_000) return 8;
        return 9;
      }
      return String(value).length;
    }
    case 'boolean':
      return value ? 4 : 5;
    case 'object': {
      if (value === null) return 4;
      if (depth > MAX_ESTIMATE_DEPTH) {
        return Buffer.byteLength(JSON.stringify(value) ?? '');
      }
      if (value instanceof Date) return 26;
      if ('toJSON' in value && typeof (value as { toJSON?: unknown }).toJSON === 'function') {
        return estimateJsonBytes((value as { toJSON: () => unknown }).toJSON(), depth + 1);
      }
      if (Array.isArray(value)) {
        let total = 2;
        for (let index = 0; index < value.length; index += 1) {
          if (index > 0) total += 1;
          const entry: unknown = value[index];
          total +=
            entry === undefined || typeof entry === 'function' || typeof entry === 'symbol'
              ? 4
              : estimateJsonBytes(entry, depth + 1);
        }
        return total;
      }
      if (value instanceof Uint8Array) return 2 + value.byteLength * 2;
      let total = 2;
      let first = true;
      const record = value as Record<string, unknown>;
      for (const key in record) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
        const entry = record[key];
        if (entry === undefined || typeof entry === 'function' || typeof entry === 'symbol') {
          continue;
        }
        if (!first) total += 1;
        first = false;
        total += jsonStringBytes(key) + 1 + estimateJsonBytes(entry, depth + 1);
      }
      return total;
    }
    default:
      return 0;
  }
}

// Immutable events are shared across subscribers; cache sizes without retaining events or serialized copies.
const serializedSizes = new WeakMap<object, number>();

export function estimateSerializedBytes(value: object): number {
  const cached = serializedSizes.get(value);
  if (cached !== undefined) {
    return cached;
  }
  const bytes = estimateJsonBytes(value, 0);
  serializedSizes.set(value, bytes);
  return bytes;
}

export class LiveStreamBudget {
  readonly maxItems: number;
  readonly maxSerializedBytes: number;
  private readonly retained = new Set<RetainedLiveItem<unknown>>();
  private retainedSerializedBytes = 0;
  private failure: LiveStreamBufferError | null = null;
  private readonly failureListeners = new Set<(err: LiveStreamBufferError) => void>();

  constructor(limits?: LiveStreamLimits) {
    this.maxItems = Math.max(1, Math.floor(limits?.maxItems ?? LIVE_STREAM_MAX_ITEMS));
    this.maxSerializedBytes = Math.max(
      1,
      Math.floor(limits?.maxSerializedBytes ?? LIVE_STREAM_MAX_SERIALIZED_BYTES),
    );
  }

  onFailure(listener: (err: LiveStreamBufferError) => void): () => void {
    if (this.failure) {
      listener(this.failure);
      return () => {};
    }
    this.failureListeners.add(listener);
    return () => {
      this.failureListeners.delete(listener);
    };
  }

  check(): void {
    if (this.failure) {
      throw this.failure;
    }
  }

  getFailure(): LiveStreamBufferError | null {
    return this.failure;
  }

  private overflow(nextItems: number, nextSerializedBytes: number): never {
    if (!this.failure) {
      this.failure = new LiveStreamBufferError(
        `The live event buffer is full (items=${nextItems}/${this.maxItems}, bytes=${nextSerializedBytes}/${this.maxSerializedBytes}). Resume from the last received sequence.`,
      );
      for (const listener of this.failureListeners) {
        try {
          listener(this.failure);
        } catch {
          // Listeners must not break overflow teardown.
        }
      }
      this.failureListeners.clear();
    }
    throw this.failure;
  }

  retain<A extends object>(value: A, payload: object = value): RetainedLiveItem<A> {
    this.check();
    const serializedBytes = estimateSerializedBytes(payload);
    const nextItems = this.retained.size + 1;
    const nextSerializedBytes = this.retainedSerializedBytes + serializedBytes;
    if (nextItems > this.maxItems || nextSerializedBytes > this.maxSerializedBytes) {
      this.overflow(nextItems, nextSerializedBytes);
    }
    const item: RetainedLiveItem<A> = { value, serializedBytes };
    this.retained.add(item);
    this.retainedSerializedBytes = nextSerializedBytes;
    return item;
  }

  replace<A extends object>(
    previous: ReadonlyArray<RetainedLiveItem<unknown>>,
    values: ReadonlyArray<A>,
    payload: (value: A) => object = (value) => value,
  ): Array<RetainedLiveItem<A>> {
    this.check();
    const next = values.map((value) => ({
      value,
      serializedBytes: estimateSerializedBytes(payload(value)),
    }));
    let nextItems = this.retained.size + next.length;
    let nextSerializedBytes =
      this.retainedSerializedBytes + next.reduce((sum, item) => sum + item.serializedBytes, 0);
    for (const item of previous) {
      if (this.retained.has(item)) {
        nextItems -= 1;
        nextSerializedBytes -= item.serializedBytes;
      }
    }
    if (nextItems > this.maxItems || nextSerializedBytes > this.maxSerializedBytes) {
      this.overflow(nextItems, nextSerializedBytes);
    }
    this.release(previous);
    for (const item of next) {
      this.retained.add(item);
    }
    this.retainedSerializedBytes = nextSerializedBytes;
    return next;
  }

  release(items: Iterable<RetainedLiveItem<unknown>>): void {
    for (const item of items) {
      if (!this.retained.delete(item)) continue;
      this.retainedSerializedBytes = Math.max(
        0,
        this.retainedSerializedBytes - item.serializedBytes,
      );
    }
  }

  usage(): LiveStreamUsage {
    return {
      retainedItems: this.retained.size,
      retainedSerializedBytes: this.retainedSerializedBytes,
    };
  }

  releaseAll(): void {
    this.retained.clear();
    this.retainedSerializedBytes = 0;
  }
}

export function makeLiveStreamBudget(limits?: LiveStreamLimits): LiveStreamBudget {
  return new LiveStreamBudget(limits);
}
