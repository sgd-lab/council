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

function deepClone<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => deepClone(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) {
      out[k] = deepClone(v);
    }
  }
  return out as T;
}

export function applyDeltaOp(prev: unknown, op: DeltaOp): unknown {
  switch (op.k) {
    case 'r':
      return deepClone(op.v);
    case 'sd': {
      const base = typeof prev === 'string' ? prev : '';
      const prefix = base.slice(0, op.p);
      const suffix = op.s > 0 ? base.slice(base.length - op.s) : '';
      return `${prefix}${op.m}${suffix}`;
    }
    case 'aa': {
      const base = Array.isArray(prev) ? prev : [];
      return [...base, ...op.i.map((item) => deepClone(item))];
    }
    case 'ai': {
      const base = Array.isArray(prev) ? [...prev] : [];
      for (const [idx, itemOp] of op.p) {
        base[idx] = applyDeltaOp(base[idx], itemOp);
      }
      return base;
    }
    case 'ak': {
      const base = Array.isArray(prev) ? prev : [];
      const removedSet = new Set<string | number>(op.rm ?? []);
      const patchMap = new Map<string | number, DeltaOp>(op.u ?? []);
      const itemMap = new Map<string | number, unknown>();
      const survivingOrder: Array<string | number> = [];

      for (const item of base) {
        if (!isPlainObject(item)) continue;
        const key = item[op.f] as string | number;
        if (removedSet.has(key)) continue;
        const itemOp = patchMap.get(key);
        const nextItem = itemOp ? applyDeltaOp(item, itemOp) : item;
        itemMap.set(key, nextItem);
        survivingOrder.push(key);
      }

      const appendedKeys: Array<string | number> = [];
      if (op.a) {
        for (const rawItem of op.a) {
          const cloned = deepClone(rawItem);
          if (isPlainObject(cloned)) {
            const key = cloned[op.f] as string | number;
            itemMap.set(key, cloned);
            appendedKeys.push(key);
          }
        }
      }

      const finalOrder = op.ord ?? [...survivingOrder, ...appendedKeys];
      const result: unknown[] = [];
      for (const key of finalOrder) {
        if (itemMap.has(key)) {
          result.push(itemMap.get(key));
        }
      }
      return result;
    }
    case 'o': {
      const base = isPlainObject(prev) ? { ...prev } : {};
      if (op.d) {
        for (const key of op.d) {
          delete base[key];
        }
      }
      if (op.s) {
        for (const [key, childOp] of Object.entries(op.s)) {
          base[key] = applyDeltaOp(base[key], childOp);
        }
      }
      return base;
    }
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
  if (!delta.hasChanges || delta.op === null) {
    return prev;
  }
  return applyDeltaOp(prev, delta.op) as CouncilSession;
}
