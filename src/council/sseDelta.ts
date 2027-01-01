import type { CouncilSession } from './types';

export type DeltaOp =
  | { k: 'r'; v: unknown }
  | { k: 'o'; s?: Record<string, DeltaOp>; d?: string[] }
  | { k: 'sd'; p: number; s: number; m: string }
  | { k: 'aa'; i: unknown[] }
  | { k: 'ai'; p: Array<[number, DeltaOp]> }
  | {
      k: 'ak';
      f: string;
      a?: unknown[];
      u?: Array<[string | number, DeltaOp]>;
      rm?: Array<string | number>;
      ord?: Array<string | number>;
    };

export interface SessionSnapshotPacket {
  kind: 'session_snapshot';
  councilId: string;
  seq: number;
  session: CouncilSession;
}

export interface SessionDeltaPacket {
  kind: 'session_delta';
  councilId: string;
  seq: number;
  prevSeq: number;
  changedAt: string;
  hasChanges: boolean;
  op: DeltaOp | null;
}

export interface ChatTokenDeltaPacket {
  kind: 'chat_token_delta';
  councilId: string;
  messageId: string;
  runId: string;
  offset: number;
  delta: string;
  seq: number;
}

export type SessionStreamPacket = SessionSnapshotPacket | SessionDeltaPacket | ChatTokenDeltaPacket;

export class DeltaApplyError extends Error {
  readonly opKind: string;
  constructor(opKind: string, message: string) {
    super(`Invalid delta op "${opKind}": ${message}`);
    this.name = 'DeltaApplyError';
    this.opKind = opKind;
  }
}

export interface TokenDeltaApplyResult {
  session: CouncilSession;
  applied: boolean;
  needsResync: boolean;
}

const KEY_CANDIDATES = ['id', 'name', 'slug', 'evidenceId', 'seq'] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPrimitiveKey(value: unknown): value is string | number {
  return (typeof value === 'string' && value.length > 0) || (typeof value === 'number' && Number.isFinite(value));
}

function detectKeyField(prev: unknown[], next: unknown[]): string | null {
  if (prev.length === 0 && next.length === 0) return null;
  for (const field of KEY_CANDIDATES) {
    const prevKeys = new Set<string | number>();
    let valid = true;
    for (const item of prev) {
      if (!isPlainObject(item) || !isPrimitiveKey(item[field]) || prevKeys.has(item[field])) {
        valid = false;
        break;
      }
      prevKeys.add(item[field]);
    }
    if (!valid) continue;
    const nextKeys = new Set<string | number>();
    for (const item of next) {
      if (!isPlainObject(item) || !isPrimitiveKey(item[field]) || nextKeys.has(item[field])) {
        valid = false;
        break;
      }
      nextKeys.add(item[field]);
    }
    if (valid) return field;
  }
  return null;
}

function computeStringDiff(prev: string, next: string): DeltaOp {
  if (prev.length < 256 && next.length < 256) {
    return { k: 'r', v: next };
  }
  const minLen = Math.min(prev.length, next.length);
  let p = 0;
  while (p < minLen && prev.charCodeAt(p) === next.charCodeAt(p)) {
    p++;
  }
  let s = 0;
  const maxSuffix = minLen - p;
  while (
    s < maxSuffix &&
    prev.charCodeAt(prev.length - 1 - s) === next.charCodeAt(next.length - 1 - s)
  ) {
    s++;
  }
  const m = next.slice(p, next.length - s);
  if (m.length + 28 < next.length) {
    return { k: 'sd', p, s, m };
  }
  return { k: 'r', v: next };
}

function diffKeyedArrays(prev: unknown[], next: unknown[], keyField: string): DeltaOp | null {
  const prevMap = new Map<string | number, unknown>();
  const prevOrder: Array<string | number> = [];
  for (const item of prev) {
    const key = (item as Record<string, unknown>)[keyField] as string | number;
    prevMap.set(key, item);
    prevOrder.push(key);
  }

  const nextMap = new Map<string | number, unknown>();
  const nextOrder: Array<string | number> = [];
  for (const item of next) {
    const key = (item as Record<string, unknown>)[keyField] as string | number;
    nextMap.set(key, item);
    nextOrder.push(key);
  }

  const removed: Array<string | number> = [];
  const survivingPrevOrder: Array<string | number> = [];
  for (const key of prevOrder) {
    if (!nextMap.has(key)) {
      removed.push(key);
    } else {
      survivingPrevOrder.push(key);
    }
  }

  const appended: unknown[] = [];
  const appendedKeys: Array<string | number> = [];
  const patches: Array<[string | number, DeltaOp]> = [];

  for (const item of next) {
    const key = (item as Record<string, unknown>)[keyField] as string | number;
    if (!prevMap.has(key)) {
      appended.push(item);
      appendedKeys.push(key);
    } else {
      const itemOp = diffValues(prevMap.get(key), item);
      if (itemOp !== null) {
        patches.push([key, itemOp]);
      }
    }
  }

  const expectedOrder = [...survivingPrevOrder, ...appendedKeys];
  let needsOrder = expectedOrder.length !== nextOrder.length;
  if (!needsOrder) {
    for (let i = 0; i < nextOrder.length; i++) {
      if (expectedOrder[i] !== nextOrder[i]) {
        needsOrder = true;
        break;
      }
    }
  }

  if (removed.length === 0 && appended.length === 0 && patches.length === 0 && !needsOrder) {
    return null;
  }

  if (removed.length === 0 && patches.length === 0 && !needsOrder && appended.length > 0) {
    return { k: 'aa', i: appended };
  }

  const op: Extract<DeltaOp, { k: 'ak' }> = { k: 'ak', f: keyField };
  if (appended.length > 0) op.a = appended;
  if (patches.length > 0) op.u = patches;
  if (removed.length > 0) op.rm = removed;
  if (needsOrder) op.ord = nextOrder;
  return op;
}

function diffArrays(prev: unknown[], next: unknown[]): DeltaOp | null {
  if (prev === next) return null;
  if (prev.length === 0 && next.length === 0) return null;
  if (prev.length === 0) return { k: 'r', v: next };

  // Fast-path structurally shared prefix: avoids detectKeyField Set/Map allocations
  // when unchanged leading elements keep identical object references.
  if (next.length >= prev.length) {
    let refPrefixIdentical = true;
    for (let i = 0; i < prev.length; i++) {
      if (!Object.is(prev[i], next[i])) {
        refPrefixIdentical = false;
        break;
      }
    }
    if (refPrefixIdentical) {
      if (next.length === prev.length) return null;
      return { k: 'aa', i: next.slice(prev.length) };
    }
  }

  const keyField = detectKeyField(prev, next);
  if (keyField) {
    return diffKeyedArrays(prev, next, keyField);
  }

  if (next.length >= prev.length) {
    let prefixIdentical = true;
    for (let i = 0; i < prev.length; i++) {
      if (diffValues(prev[i], next[i]) !== null) {
        prefixIdentical = false;
        break;
      }
    }
    if (prefixIdentical) {
      if (next.length === prev.length) return null;
      return { k: 'aa', i: next.slice(prev.length) };
    }
  }

  if (prev.length === next.length) {
    const patches: Array<[number, DeltaOp]> = [];
    for (let i = 0; i < prev.length; i++) {
      const itemOp = diffValues(prev[i], next[i]);
      if (itemOp !== null) {
        patches.push([i, itemOp]);
      }
    }
    if (patches.length === 0) return null;
    if (patches.length * 2 < next.length) {
      return { k: 'ai', p: patches };
    }
  }

  return { k: 'r', v: next };
}

function diffObjects(
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
): DeltaOp | null {
  if (prev === next) return null;
  const set: Record<string, DeltaOp> = {};
  const del: string[] = [];
  let hasSet = false;

  for (const key of Object.keys(prev)) {
    if (prev[key] !== undefined && (!(key in next) || next[key] === undefined)) {
      del.push(key);
    }
  }

  for (const key of Object.keys(next)) {
    const nextVal = next[key];
    if (nextVal === undefined) continue;
    const prevVal = prev[key];
    if (prevVal === undefined) {
      set[key] = { k: 'r', v: nextVal };
      hasSet = true;
    } else {
      const childOp = diffValues(prevVal, nextVal);
      if (childOp !== null) {
        set[key] = childOp;
        hasSet = true;
      }
    }
  }

  if (!hasSet && del.length === 0) return null;
  const op: Extract<DeltaOp, { k: 'o' }> = { k: 'o' };
  if (hasSet) op.s = set;
  if (del.length > 0) op.d = del;
  return op;
}

export function diffValues(prev: unknown, next: unknown): DeltaOp | null {
  if (Object.is(prev, next)) return null;
  if (typeof prev === 'string' && typeof next === 'string') {
    return computeStringDiff(prev, next);
  }
  if (Array.isArray(prev) && Array.isArray(next)) {
    return diffArrays(prev, next);
  }
  if (isPlainObject(prev) && isPlainObject(next)) {
    return diffObjects(prev, next);
  }
  return { k: 'r', v: next };
}

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function deepClone<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => deepClone(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_OBJECT_KEYS.has(k)) continue;
    if (v !== undefined) {
      out[k] = deepClone(v);
    }
  }
  return out as T;
}

export function applyDeltaOp(prev: unknown, op: DeltaOp): unknown {
  if (!op || typeof op !== 'object' || typeof (op as { k?: unknown }).k !== 'string') {
    throw new DeltaApplyError('unknown', 'delta operation must be an object with string discriminator "k"');
  }
  switch (op.k) {
    case 'r':
      return deepClone(op.v);
    case 'sd': {
      if (typeof prev !== 'string') {
        throw new DeltaApplyError('sd', `expected string base, got ${typeof prev}`);
      }
      if (
        !Number.isInteger(op.p) ||
        !Number.isInteger(op.s) ||
        op.p < 0 ||
        op.s < 0 ||
        typeof op.m !== 'string'
      ) {
        throw new DeltaApplyError('sd', `invalid string patch parameters (p=${op.p}, s=${op.s})`);
      }
      if (op.p + op.s > prev.length) {
        throw new DeltaApplyError(
          'sd',
          `offset/suffix out of bounds (p=${op.p}, s=${op.s}, len=${prev.length})`,
        );
      }
      const prefix = prev.slice(0, op.p);
      const suffix = op.s > 0 ? prev.slice(prev.length - op.s) : '';
      return `${prefix}${op.m}${suffix}`;
    }
    case 'aa': {
      if (!Array.isArray(prev)) {
        throw new DeltaApplyError('aa', 'expected array base');
      }
      if (!Array.isArray(op.i)) {
        throw new DeltaApplyError('aa', 'expected appended items array "i"');
      }
      return [...prev, ...op.i.map((item) => deepClone(item))];
    }
    case 'ai': {
      if (!Array.isArray(prev)) {
        throw new DeltaApplyError('ai', 'expected array base');
      }
      if (!Array.isArray(op.p)) {
        throw new DeltaApplyError('ai', 'expected patches array "p"');
      }
      const base = [...prev];
      for (const patch of op.p) {
        if (!Array.isArray(patch) || patch.length !== 2) {
          throw new DeltaApplyError('ai', 'each patch entry must be a [index, op] tuple');
        }
        const [idx, itemOp] = patch;
        if (!Number.isInteger(idx) || idx < 0 || idx >= base.length) {
          throw new DeltaApplyError(
            'ai',
            `patch index ${String(idx)} out of bounds for array length ${base.length}`,
          );
        }
        base[idx] = applyDeltaOp(base[idx], itemOp);
      }
      return base;
    }
    case 'ak': {
      if (!Array.isArray(prev)) {
        throw new DeltaApplyError('ak', 'expected array base');
      }
      if (typeof op.f !== 'string' || op.f.length === 0) {
        throw new DeltaApplyError('ak', 'missing key field "f"');
      }
      const removedSet = new Set<string | number>(op.rm ?? []);
      const patchMap = new Map<string | number, DeltaOp>();
      if (op.u !== undefined) {
        if (!Array.isArray(op.u)) {
          throw new DeltaApplyError('ak', 'expected patches array "u"');
        }
        for (const entry of op.u) {
          if (!Array.isArray(entry) || entry.length !== 2 || !isPrimitiveKey(entry[0])) {
            throw new DeltaApplyError('ak', 'invalid update entry in "u"');
          }
          patchMap.set(entry[0], entry[1]);
        }
      }

      const itemMap = new Map<string | number, unknown>();
      const survivingOrder: Array<string | number> = [];

      for (const item of prev) {
        if (!isPlainObject(item) || !isPrimitiveKey(item[op.f])) {
          throw new DeltaApplyError('ak', `base element missing valid key field "${op.f}"`);
        }
        const key = item[op.f] as string | number;
        if (removedSet.has(key)) continue;
        const itemOp = patchMap.get(key);
        const nextItem = itemOp ? applyDeltaOp(item, itemOp) : item;
        itemMap.set(key, nextItem);
        survivingOrder.push(key);
      }

      // Ensure every patched key existed in base (unless explicitly removed)
      for (const key of patchMap.keys()) {
        if (!itemMap.has(key) && !removedSet.has(key)) {
          throw new DeltaApplyError('ak', `patch target key "${String(key)}" not found in base array`);
        }
      }

      const appendedKeys: Array<string | number> = [];
      if (op.a !== undefined) {
        if (!Array.isArray(op.a)) {
          throw new DeltaApplyError('ak', 'expected appended items array "a"');
        }
        for (const rawItem of op.a) {
          const cloned = deepClone(rawItem);
          if (!isPlainObject(cloned) || !isPrimitiveKey(cloned[op.f])) {
            throw new DeltaApplyError('ak', `appended element missing valid key field "${op.f}"`);
          }
          const key = cloned[op.f] as string | number;
          itemMap.set(key, cloned);
          appendedKeys.push(key);
        }
      }

      const finalOrder = op.ord ?? [...survivingOrder, ...appendedKeys];
      if (!Array.isArray(finalOrder)) {
        throw new DeltaApplyError('ak', 'expected order array "ord"');
      }
      const result: unknown[] = [];
      for (const key of finalOrder) {
        if (!isPrimitiveKey(key) || !itemMap.has(key)) {
          throw new DeltaApplyError('ak', `ord references missing or invalid key "${String(key)}"`);
        }
        result.push(itemMap.get(key));
      }
      return result;
    }
    case 'o': {
      if (prev !== undefined && !isPlainObject(prev)) {
        throw new DeltaApplyError('o', `expected plain object base, got ${typeof prev}`);
      }
      const base = isPlainObject(prev) ? { ...prev } : {};
      if (op.d !== undefined) {
        if (!Array.isArray(op.d)) {
          throw new DeltaApplyError('o', 'expected deletion key array "d"');
        }
        for (const key of op.d) {
          if (FORBIDDEN_OBJECT_KEYS.has(key)) continue;
          delete base[key];
        }
      }
      if (op.s !== undefined) {
        if (!isPlainObject(op.s)) {
          throw new DeltaApplyError('o', 'expected object map "s"');
        }
        for (const [key, childOp] of Object.entries(op.s)) {
          if (FORBIDDEN_OBJECT_KEYS.has(key)) continue;
          base[key] = applyDeltaOp(base[key], childOp);
        }
      }
      return base;
    }
    default:
      throw new DeltaApplyError(String((op as { k: unknown }).k), 'unsupported delta op kind');
  }
}

export function computeSessionDelta(
  prev: CouncilSession,
  next: CouncilSession,
  options?: { seq?: number; prevSeq?: number },
): SessionDeltaPacket {
  const op = diffValues(prev, next);
  const seq = options?.seq ?? 1;
  const prevSeq = options?.prevSeq ?? Math.max(0, seq - 1);
  return {
    kind: 'session_delta',
    councilId: next.id,
    seq,
    prevSeq,
    changedAt: next.updatedAt || new Date().toISOString(),
    hasChanges: op !== null,
    op,
  };
}

export function applySessionDelta(
  prev: CouncilSession,
  delta: SessionDeltaPacket,
): CouncilSession {
  if (!delta || typeof delta !== 'object') {
    throw new DeltaApplyError('packet', 'delta packet must be an object');
  }
  if (!Number.isSafeInteger(delta.seq) || !Number.isSafeInteger(delta.prevSeq)) {
    throw new DeltaApplyError('packet', `invalid seq/prevSeq (${String(delta.seq)}/${String(delta.prevSeq)})`);
  }
  if (!delta.hasChanges || delta.op === null) {
    return prev;
  }
  return applyDeltaOp(prev, delta.op) as CouncilSession;
}

/**
 * Shallowly patches a `chat_token_delta` frame into the target message's `partialText`
 * without deep-cloning the session (C-24, C-29, A-03).
 */
export function applyChatTokenDelta(
  prev: CouncilSession,
  packet: ChatTokenDeltaPacket,
): TokenDeltaApplyResult {
  if (
    !packet ||
    packet.kind !== 'chat_token_delta' ||
    typeof packet.messageId !== 'string' ||
    typeof packet.delta !== 'string' ||
    !Number.isInteger(packet.offset) ||
    packet.offset < 0
  ) {
    throw new DeltaApplyError('chat_token_delta', 'malformed chat_token_delta packet');
  }

  const chat = prev.chat;
  const idx = chat.findIndex((m) => m.id === packet.messageId);
  if (idx < 0) {
    return { session: prev, applied: false, needsResync: true };
  }

  const target = chat[idx];
  const existing = target.partialText ?? '';
  // Duplicate / already-applied chunk (e.g. replayed frame)
  if (packet.offset + packet.delta.length <= existing.length && existing.slice(packet.offset, packet.offset + packet.delta.length) === packet.delta) {
    return { session: prev, applied: false, needsResync: false };
  }
  // Offset mismatch (gap or divergent buffer) — request server resync
  if (packet.offset > existing.length) {
    return { session: prev, applied: false, needsResync: true };
  }

  const nextPartial =
    packet.offset === existing.length
      ? `${existing}${packet.delta}`
      : `${existing.slice(0, packet.offset)}${packet.delta}`;

  const nextStatus =
    target.status === 'complete' ||
    target.status === 'stopped' ||
    target.status === 'error' ||
    target.status === 'aborted'
      ? target.status
      : 'streaming';

  const nextChat = chat.slice();
  nextChat[idx] = {
    ...target,
    partialText: nextPartial,
    status: nextStatus,
    runId: packet.runId || target.runId,
    updatedAt: new Date().toISOString(),
  };

  return {
    session: {
      ...prev,
      chat: nextChat,
    },
    applied: true,
    needsResync: false,
  };
}

/**
 * Applies a batch of `chat_token_delta` packets in a single shallow session clone,
 * avoiding per-token React state churn while preserving exact gap/duplicate semantics.
 */
export function applyChatTokenDeltaBatch(
  prev: CouncilSession,
  packets: readonly ChatTokenDeltaPacket[],
): TokenDeltaApplyResult {
  if (packets.length === 0) {
    return { session: prev, applied: false, needsResync: false };
  }
  if (packets.length === 1) {
    return applyChatTokenDelta(prev, packets[0]);
  }

  let nextChat: CouncilSession['chat'] | null = null;
  const indexById = new Map<string, number>();
  let appliedAny = false;
  const nowIso = new Date().toISOString();

  for (const packet of packets) {
    if (
      !packet ||
      packet.kind !== 'chat_token_delta' ||
      typeof packet.messageId !== 'string' ||
      typeof packet.delta !== 'string' ||
      !Number.isInteger(packet.offset) ||
      packet.offset < 0
    ) {
      throw new DeltaApplyError('chat_token_delta', 'malformed chat_token_delta packet');
    }

    const chatRef = nextChat ?? prev.chat;
    let idx = indexById.get(packet.messageId);
    if (idx === undefined) {
      idx = chatRef.findIndex((m) => m.id === packet.messageId);
      if (idx < 0) {
        return {
          session: nextChat ? { ...prev, chat: nextChat } : prev,
          applied: appliedAny,
          needsResync: true,
        };
      }
      indexById.set(packet.messageId, idx);
    }

    const target = chatRef[idx];
    const existing = target.partialText ?? '';
    if (
      packet.offset + packet.delta.length <= existing.length &&
      existing.slice(packet.offset, packet.offset + packet.delta.length) === packet.delta
    ) {
      continue;
    }
    if (packet.offset > existing.length) {
      return {
        session: nextChat ? { ...prev, chat: nextChat } : prev,
        applied: appliedAny,
        needsResync: true,
      };
    }

    const nextPartial =
      packet.offset === existing.length
        ? `${existing}${packet.delta}`
        : `${existing.slice(0, packet.offset)}${packet.delta}`;

    const nextStatus =
      target.status === 'complete' ||
      target.status === 'stopped' ||
      target.status === 'error' ||
      target.status === 'aborted'
        ? target.status
        : 'streaming';

    if (!nextChat) {
      nextChat = prev.chat.slice();
    }
    nextChat[idx] = {
      ...target,
      partialText: nextPartial,
      status: nextStatus,
      runId: packet.runId || target.runId,
      updatedAt: nowIso,
    };
    appliedAny = true;
  }

  if (!appliedAny || !nextChat) {
    return { session: prev, applied: false, needsResync: false };
  }

  return {
    session: {
      ...prev,
      chat: nextChat,
    },
    applied: true,
    needsResync: false,
  };
}
