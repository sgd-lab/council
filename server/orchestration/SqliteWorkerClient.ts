import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { Worker } from 'node:worker_threads';

export const WAL_SIZE_LIMIT_BYTES = 128 * 1024 * 1024; // 128 MiB
export const SQLITE_BUSY_TIMEOUT_MS = 5_000;
export const DEFAULT_PREPARE_CACHE_SIZE = 128;
export const STREAM_CHUNK_MAX_ROWS = 16_384;
export const STREAM_CHUNK_MAX_BYTES = 8 * 1024 * 1024;
export const ERR_SQLITE_NOT_WAL = 'ERR_SQLITE_NOT_WAL';

export interface SqlQuery {
  readonly sql: string;
  readonly params?: ReadonlyArray<SQLInputValue>;
  readonly cached?: boolean;
  readonly returnsRows?: boolean;
}

export interface SqlGuard {
  readonly sql: string;
  readonly params?: ReadonlyArray<SQLInputValue>;
  readonly mode: 'exists' | 'not_exists' | 'equals' | 'not_equals';
  readonly column?: string;
  readonly value?: unknown;
}

export interface SqlRunResult {
  readonly changes: number;
  readonly lastInsertRowid: number | bigint;
}

export interface SqlBatchResult {
  readonly committed: boolean;
  readonly failedGuardIndex?: number;
  readonly counts: ReadonlyArray<number>;
  readonly rows: ReadonlyArray<Record<string, unknown>>;
  readonly results: ReadonlyArray<SqlRunResult>;
}

export interface SqliteWorkerClientOptions {
  readonly filename: string;
  readonly readerWorker?: boolean;
  readonly writerWorker?: boolean;
  readonly prepareCacheSize?: number;
  readonly busyTimeoutMs?: number;
  readonly walSizeLimitBytes?: number;
  readonly onMigrate?: (ctx: {
    exec: (sql: string) => Promise<void>;
    get: <T extends Record<string, unknown>>(
      sql: string,
      params?: ReadonlyArray<SQLInputValue>,
    ) => Promise<T | undefined>;
    all: <T extends Record<string, unknown>>(
      sql: string,
      params?: ReadonlyArray<SQLInputValue>,
    ) => Promise<Array<T>>;
    run: (sql: string, params?: ReadonlyArray<SQLInputValue>) => Promise<SqlRunResult>;
  }) => Promise<void>;
}

interface WorkerPendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  onChunk?: (rows: Array<Record<string, unknown>>) => void;
  received?: Int32Array;
}

interface WorkerMessage {
  type?: 'ready' | 'unavailable' | 'closed';
  id?: number;
  rows?: Array<Record<string, unknown>>;
  counts?: number[];
  results?: Array<{ changes: number; lastInsertRowid: number | bigint }>;
  more?: boolean;
  committed?: boolean;
  failedGuardIndex?: number;
  error?: { message: string; code?: string; errcode?: number; errstr?: string };
  message?: string;
  code?: string;
  errcode?: number;
  errstr?: string;
}

function makeSqliteError(info: {
  message?: string;
  code?: string;
  errcode?: number;
  errstr?: string;
}): Error {
  const err = new Error(info.message ?? 'SQLite worker error') as Error & {
    code?: string;
    errcode?: number;
    errstr?: string;
  };
  if (info.code !== undefined) err.code = info.code;
  if (info.errcode !== undefined) err.errcode = info.errcode;
  if (info.errstr !== undefined) err.errstr = info.errstr;
  return err;
}

const INCREMENTAL_VACUUM_RE = /^\s*PRAGMA\s+incremental_vacuum\s*\(\s*[1-9]\d{0,3}\s*\)/i;

// Inline worker source so it executes cleanly under tsx, node --import tsx, and bundled outputs.
const WORKER_SOURCE = `
"use strict";
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");

const describe = (error) => ({
  message: String(error && error.message ? error.message : error),
  code: error && error.code,
  errcode: error && error.errcode,
  errstr: error && error.errstr,
});

const INCREMENTAL_VACUUM_RE = ${INCREMENTAL_VACUUM_RE.toString()};
const CHUNK_ROWS = ${STREAM_CHUNK_MAX_ROWS};
const CHUNK_BYTES = ${STREAM_CHUNK_MAX_BYTES};

let db;
const statements = new Map();

function prepare(sql, cached) {
  if (cached === false) return { statement: db.prepare(sql) };
  let entry = statements.get(sql);
  if (!entry) {
    entry = { statement: db.prepare(sql) };
  } else {
    statements.delete(sql);
  }
  if (statements.size >= workerData.prepareCacheSize) {
    const oldest = statements.keys().next().value;
    if (oldest !== undefined) statements.delete(oldest);
  }
  statements.set(sql, entry);
  return entry;
}

function checkGuard(guard) {
  const row = db.prepare(guard.sql).get(...(guard.params || []));
  switch (guard.mode) {
    case "exists":
      return row !== undefined;
    case "not_exists":
      return row === undefined;
    case "equals":
      if (row === undefined) return false;
      return Object.is(row[guard.column], guard.value);
    case "not_equals":
      if (row === undefined) return true;
      return !Object.is(row[guard.column], guard.value);
    default:
      return false;
  }
}

try {
  const next = new DatabaseSync(workerData.filename, {
    readOnly: workerData.readOnly === true,
  });
  next.exec("PRAGMA busy_timeout = " + workerData.busyTimeoutMs + ";");
  const modeRow = next.prepare("PRAGMA journal_mode").get();
  const mode = String(modeRow && modeRow.journal_mode ? modeRow.journal_mode : "").toLowerCase();
  if (workerData.requireWal && mode !== "wal") {
    throw Object.assign(
      new Error("database uses journal_mode " + mode + ", not wal"),
      { code: ${JSON.stringify(ERR_SQLITE_NOT_WAL)} }
    );
  }
  db = next;
  parentPort.postMessage({ type: "ready" });
} catch (error) {
  parentPort.postMessage({ type: "unavailable", ...describe(error) });
}

parentPort.on("message", (request) => {
  if (request.type === "close") {
    try {
      statements.clear();
      if (db !== undefined) db.close();
    } catch {}
    parentPort.postMessage({ type: "closed" });
    parentPort.close();
    return;
  }

  const { id, kind, sql, params, cached, batch, atomic, guards, received, safeIntegers } = request;
  let inTx = false;
  try {
    if (db === undefined) {
      throw new Error("database connection is unavailable");
    }

    if (kind === "exec") {
      db.exec(sql);
      parentPort.postMessage({ id, rows: [], counts: [0], results: [] });
      return;
    }

    if (kind === "batch") {
      if (atomic) {
        db.exec("BEGIN IMMEDIATE");
        inTx = true;
      }
      if (Array.isArray(guards) && guards.length > 0) {
        for (let gi = 0; gi < guards.length; gi += 1) {
          if (!checkGuard(guards[gi])) {
            if (inTx) {
              db.exec("ROLLBACK");
              inTx = false;
            }
            parentPort.postMessage({
              id,
              committed: false,
              failedGuardIndex: gi,
              counts: [],
              rows: [],
              results: [],
            });
            return;
          }
        }
      }
      const counts = [];
      const results = [];
      let rows = [];
      for (const query of batch) {
        const entry = prepare(query.sql, query.cached !== false);
        const stmt = entry.statement;
        const hasRows =
          query.returnsRows === true
            ? true
            : query.returnsRows === false
              ? false
              : (stmt.columns().length > 0 || INCREMENTAL_VACUUM_RE.test(query.sql));
        if (!hasRows) {
          const res = stmt.run(...(query.params || []));
          counts.push(0);
          results.push({
            changes: Number(res.changes || 0),
            lastInsertRowid: res.lastInsertRowid,
          });
          continue;
        }
        stmt.setReadBigInts(Boolean(safeIntegers));
        const qRows = stmt.all(...(query.params || []));
        counts.push(qRows.length);
        results.push({ changes: 0, lastInsertRowid: 0 });
        rows = qRows;
      }
      if (inTx) {
        db.exec("COMMIT");
        inTx = false;
      }
      parentPort.postMessage({ id, committed: true, counts, rows, results });
      return;
    }

    if (kind === "stream") {
      const entry = prepare(sql, cached !== false);
      const stmt = entry.statement;
      stmt.setReadBigInts(Boolean(safeIntegers));
      const iterator = stmt.iterate(...(params || []));
      let rows = [];
      let bytes = 0;
      let pendingBatch = false;
      const isCanceled = () => received && Atomics.load(received, 1) === 1;
      for (const row of iterator) {
        let rowBytes = 8;
        for (const key in row) {
          const val = row[key];
          rowBytes += typeof val === "string"
            ? val.length * 2
            : ArrayBuffer.isView(val)
              ? val.byteLength
              : 8;
        }
        if (rows.length > 0 && (rows.length >= CHUNK_ROWS || bytes + rowBytes > CHUNK_BYTES)) {
          if (pendingBatch && received) Atomics.wait(received, 0, 0);
          if (isCanceled()) break;
          if (received) Atomics.store(received, 0, 0);
          parentPort.postMessage({ id, rows, more: true });
          rows = [];
          bytes = 0;
          pendingBatch = true;
        }
        rows.push(row);
        bytes += rowBytes;
      }
      if (pendingBatch && received) Atomics.wait(received, 0, 0);
      parentPort.postMessage({ id, rows: isCanceled() ? [] : rows, more: false });
      return;
    }

    // single query (run / get / all)
    const entry = prepare(sql, cached !== false);
    const stmt = entry.statement;
    if (kind === "run") {
      const res = stmt.run(...(params || []));
      parentPort.postMessage({
        id,
        results: [{ changes: Number(res.changes || 0), lastInsertRowid: res.lastInsertRowid }],
        rows: [],
      });
      return;
    }
    stmt.setReadBigInts(Boolean(safeIntegers));
    if (kind === "get") {
      const row = stmt.get(...(params || []));
      parentPort.postMessage({ id, rows: row === undefined ? [] : [row] });
      return;
    }
    const allRows = stmt.all(...(params || []));
    parentPort.postMessage({ id, rows: allRows });
  } catch (error) {
    if (inTx) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Never reuse a connection whose rollback failed.
        try { db.close(); } catch {}
        db = undefined;
      }
    }
    parentPort.postMessage({ id, error: describe(error) });
  }
});
`;

class WorkerHandle {
  private readonly worker: Worker;
  private readonly pending = new Map<number, WorkerPendingRequest>();
  private nextId = 1;
  private closed = false;
  readonly readyPromise: Promise<void>;

  constructor(options: {
    filename: string;
    readOnly: boolean;
    requireWal: boolean;
    prepareCacheSize: number;
    busyTimeoutMs: number;
  }) {
    this.worker = new Worker(WORKER_SOURCE, {
      eval: true,
      execArgv: [],
      workerData: options,
    });
    // Don't keep the Node event loop alive purely due to an idle worker if the caller forgets,
    // wait: active pending requests keep it referenced only while in-flight if we don't unref prematurely.
    // Callers MUST invoke close(), and we also support unref when idle.
    this.readyPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const onMessage = (msg: WorkerMessage) => {
        if (!settled && (msg.type === 'ready' || msg.type === 'unavailable')) {
          settled = true;
          if (msg.type === 'ready') {
            resolve();
          } else {
            reject(makeSqliteError(msg));
          }
          return;
        }
        if (msg.type === 'closed') {
          return;
        }
        if (typeof msg.id !== 'number') return;
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        if (msg.error) {
          this.pending.delete(msg.id);
          entry.reject(makeSqliteError(msg.error));
          return;
        }
        if (msg.more && entry.onChunk) {
          let chunkErr: unknown;
          try {
            entry.onChunk(msg.rows ?? []);
          } catch (err) {
            chunkErr = err;
          } finally {
            if (entry.received) {
              Atomics.store(entry.received, 0, 1);
              Atomics.notify(entry.received, 0, 1);
            }
          }
          if (chunkErr !== undefined) {
            this.pending.delete(msg.id);
            entry.reject(chunkErr instanceof Error ? chunkErr : new Error(String(chunkErr)));
          }
          return;
        }
        this.pending.delete(msg.id);
        entry.resolve(msg);
      };
      this.worker.on('message', onMessage);
      this.worker.on('error', (err) => {
        const error = err instanceof Error ? err : new Error(String(err));
        if (!settled) {
          settled = true;
          reject(error);
        }
        for (const req of this.pending.values()) {
          req.reject(error);
        }
        this.pending.clear();
      });
      this.worker.on('exit', (code) => {
        this.closed = true;
        const err = new Error(`SQLite worker exited with code ${code}`);
        if (!settled) {
          settled = true;
          reject(err);
        }
        for (const req of this.pending.values()) {
          req.reject(err);
        }
        this.pending.clear();
      });
    });
  }

  request(payload: Record<string, unknown>, onChunk?: (rows: Array<Record<string, unknown>>) => void): Promise<WorkerMessage> {
    if (this.closed) {
      return Promise.reject(new Error('SQLite worker is closed'));
    }
    const id = this.nextId++;
    const received = onChunk ? new Int32Array(new SharedArrayBuffer(8)) : undefined;
    return new Promise<WorkerMessage>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        onChunk,
        received,
      });
      try {
        this.worker.postMessage({
          ...payload,
          id,
          ...(received ? { received } : {}),
        });
      } catch (err) {
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        void this.worker.terminate().finally(() => resolve());
      }, 3_000);
      timer.unref?.();
      this.worker.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        this.worker.postMessage({ type: 'close' });
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }
}

export class SqliteWorkerClient {
  readonly filename: string;
  readonly isMemory: boolean;
  private readonly busyTimeoutMs: number;
  private readonly walSizeLimitBytes: number;
  private readonly prepareCacheSize: number;
  private readonly useWriterWorker: boolean;
  private readonly useReaderWorker: boolean;

  private memoryDb: DatabaseSync | null = null;
  private memoryStmts = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  private writer: WorkerHandle | null = null;
  private reader: WorkerHandle | null = null;
  private opened = false;
  private closed = false;
  private openPromise: Promise<void> | null = null;

  constructor(options: SqliteWorkerClientOptions) {
    this.filename = options.filename === ':memory:' ? ':memory:' : path.resolve(options.filename);
    this.isMemory = this.filename === ':memory:';
    this.busyTimeoutMs = Math.max(100, Math.floor(options.busyTimeoutMs ?? SQLITE_BUSY_TIMEOUT_MS));
    this.walSizeLimitBytes = Math.max(
      1024 * 1024,
      Math.floor(options.walSizeLimitBytes ?? WAL_SIZE_LIMIT_BYTES),
    );
    this.prepareCacheSize = Math.max(
      16,
      Math.floor(options.prepareCacheSize ?? DEFAULT_PREPARE_CACHE_SIZE),
    );
    this.useWriterWorker = !this.isMemory && (options.writerWorker ?? true);
    this.useReaderWorker = !this.isMemory && (options.readerWorker ?? true);
    this.onMigrate = options.onMigrate;
  }

  private readonly onMigrate?: SqliteWorkerClientOptions['onMigrate'];

  async open(): Promise<void> {
    if (this.opened) return;
    if (this.openPromise) return this.openPromise;
    this.openPromise = this.doOpen().catch(async (err) => {
      this.openPromise = null;
      const w = this.writer;
      const r = this.reader;
      this.writer = null;
      this.reader = null;
      await Promise.allSettled([w?.close(), r?.close()]);
      throw err;
    });
    return this.openPromise;
  }

  private async doOpen(): Promise<void> {
    if (!this.isMemory) {
      fs.mkdirSync(path.dirname(this.filename), { recursive: true });
    }

    if (this.isMemory || !this.useWriterWorker) {
      const db = new DatabaseSync(this.filename);
      db.exec(`PRAGMA busy_timeout = ${this.busyTimeoutMs};`);
      db.exec('PRAGMA foreign_keys = ON;');
      if (!this.isMemory) {
        const tables = db
          .prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'table'")
          .get() as { count: number } | undefined;
        if ((tables?.count ?? 0) === 0) {
          db.exec('PRAGMA auto_vacuum = INCREMENTAL;');
        }
        db.exec('PRAGMA journal_mode = WAL;');
        db.exec('PRAGMA synchronous = NORMAL;');
        try {
          db.exec('PRAGMA checkpoint_fullfsync = ON;');
        } catch {
          // Ignored on platforms that do not support F_FULLFSYNC.
        }
        db.exec(`PRAGMA journal_size_limit = ${this.walSizeLimitBytes};`);
      }
      this.memoryDb = db;
      if (this.onMigrate) {
        if (!this.isMemory) db.exec('PRAGMA temp_store = FILE;');
        await this.onMigrate({
          exec: async (sql) => {
            db.exec(sql);
          },
          get: async (sql, params) => db.prepare(sql).get(...(params ?? [])) as never,
          all: async (sql, params) => db.prepare(sql).all(...(params ?? [])) as never,
          run: async (sql, params) => {
            const res = db.prepare(sql).run(...(params ?? []));
            return { changes: Number(res.changes ?? 0), lastInsertRowid: res.lastInsertRowid };
          },
        });
      }
      db.exec('PRAGMA temp_store = MEMORY;');
      this.opened = true;
      return;
    }

    const writer = new WorkerHandle({
      filename: this.filename,
      readOnly: false,
      requireWal: false,
      prepareCacheSize: this.prepareCacheSize,
      busyTimeoutMs: this.busyTimeoutMs,
    });
    await writer.readyPromise;
    this.writer = writer;

    // Configure WAL, durability, foreign keys, auto_vacuum, and journal_size_limit on writer worker.
    await writer.request({ kind: 'exec', sql: `PRAGMA busy_timeout = ${this.busyTimeoutMs};` });
    await writer.request({ kind: 'exec', sql: 'PRAGMA foreign_keys = ON;' });
    const countMsg = await writer.request({
      kind: 'get',
      sql: "SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'table'",
      cached: false,
    });
    const tableCount = Number((countMsg.rows?.[0] as { count?: number } | undefined)?.count ?? 0);
    if (tableCount === 0) {
      await writer.request({ kind: 'exec', sql: 'PRAGMA auto_vacuum = INCREMENTAL;' });
    }
    await writer.request({ kind: 'exec', sql: 'PRAGMA journal_mode = WAL;' });
    await writer.request({ kind: 'exec', sql: 'PRAGMA synchronous = NORMAL;' });
    try {
      await writer.request({ kind: 'exec', sql: 'PRAGMA checkpoint_fullfsync = ON;' });
    } catch {
      // Ignored on non-macOS platforms.
    }
    await writer.request({
      kind: 'exec',
      sql: `PRAGMA journal_size_limit = ${this.walSizeLimitBytes};`,
    });

    if (this.onMigrate) {
      await writer.request({ kind: 'exec', sql: 'PRAGMA temp_store = FILE;' });
      await this.onMigrate({
        exec: async (sql) => {
          await writer.request({ kind: 'exec', sql });
        },
        get: async (sql, params) => {
          const msg = await writer.request({ kind: 'get', sql, params: params ?? [], cached: false });
          return msg.rows?.[0] as never;
        },
        all: async (sql, params) => {
          const msg = await writer.request({ kind: 'all', sql, params: params ?? [], cached: false });
          return (msg.rows ?? []) as never;
        },
        run: async (sql, params) => {
          const msg = await writer.request({ kind: 'run', sql, params: params ?? [], cached: false });
          return msg.results?.[0] ?? { changes: 0, lastInsertRowid: 0 };
        },
      });
    }
    await writer.request({ kind: 'exec', sql: 'PRAGMA temp_store = MEMORY;' });

    if (this.useReaderWorker) {
      const reader = new WorkerHandle({
        filename: this.filename,
        readOnly: true,
        requireWal: true,
        prepareCacheSize: this.prepareCacheSize,
        busyTimeoutMs: this.busyTimeoutMs,
      });
      await reader.readyPromise;
      this.reader = reader;
    }

    this.opened = true;
  }

  private ensureMemoryStmt(sql: string) {
    if (!this.memoryDb) throw new Error('SQLite database is not open');
    let stmt = this.memoryStmts.get(sql);
    if (!stmt) {
      stmt = this.memoryDb.prepare(sql);
    } else {
      this.memoryStmts.delete(sql);
    }
    if (this.memoryStmts.size >= this.prepareCacheSize) {
      const oldest = this.memoryStmts.keys().next().value;
      if (oldest !== undefined) this.memoryStmts.delete(oldest);
    }
    this.memoryStmts.set(sql, stmt);
    return stmt;
  }

  private assertReady(): void {
    if (this.closed) throw new Error('SqliteWorkerClient is closed');
    if (!this.opened) throw new Error('SqliteWorkerClient.open() must be called before querying');
  }

  async exec(sql: string): Promise<void> {
    this.assertReady();
    if (this.writer) {
      await this.writer.request({ kind: 'exec', sql });
      return;
    }
    this.memoryDb!.exec(sql);
  }

  async run(sql: string, params: ReadonlyArray<SQLInputValue> = [], cached = true): Promise<SqlRunResult> {
    this.assertReady();
    if (this.writer) {
      const msg = await this.writer.request({ kind: 'run', sql, params, cached });
      return msg.results?.[0] ?? { changes: 0, lastInsertRowid: 0 };
    }
    const stmt = cached ? this.ensureMemoryStmt(sql) : this.memoryDb!.prepare(sql);
    const res = stmt.run(...params);
    return { changes: Number(res.changes ?? 0), lastInsertRowid: res.lastInsertRowid };
  }

  async get<T extends Record<string, unknown>>(
    sql: string,
    params: ReadonlyArray<SQLInputValue> = [],
    options?: { readonly cached?: boolean; readonly fromWriter?: boolean },
  ): Promise<T | undefined> {
    this.assertReady();
    const target = options?.fromWriter ? this.writer : (this.reader ?? this.writer);
    if (target) {
      const msg = await target.request({
        kind: 'get',
        sql,
        params,
        cached: options?.cached ?? true,
      });
      return msg.rows?.[0] as T | undefined;
    }
    const stmt = (options?.cached ?? true) ? this.ensureMemoryStmt(sql) : this.memoryDb!.prepare(sql);
    return stmt.get(...params) as T | undefined;
  }

  async all<T extends Record<string, unknown>>(
    sql: string,
    params: ReadonlyArray<SQLInputValue> = [],
    options?: { readonly cached?: boolean; readonly fromWriter?: boolean },
  ): Promise<Array<T>> {
    this.assertReady();
    const target = options?.fromWriter ? this.writer : (this.reader ?? this.writer);
    if (target) {
      const msg = await target.request({
        kind: 'all',
        sql,
        params,
        cached: options?.cached ?? true,
      });
      return (msg.rows ?? []) as Array<T>;
    }
    const stmt = (options?.cached ?? true) ? this.ensureMemoryStmt(sql) : this.memoryDb!.prepare(sql);
    return stmt.all(...params) as Array<T>;
  }

  async streamRows<T extends Record<string, unknown>>(
    sql: string,
    params: ReadonlyArray<SQLInputValue> = [],
    onChunk: (rows: Array<T>) => void,
  ): Promise<void> {
    this.assertReady();
    const target = this.reader ?? this.writer;
    if (target) {
      const msg = await target.request({ kind: 'stream', sql, params, cached: true }, (chunk) => {
        onChunk(chunk as Array<T>);
      });
      if (msg.rows && msg.rows.length > 0) {
        onChunk(msg.rows as Array<T>);
      }
      return;
    }
    const rows = this.ensureMemoryStmt(sql).all(...params) as Array<T>;
    if (rows.length > 0) onChunk(rows);
  }

  async batch(
    queries: ReadonlyArray<SqlQuery>,
    options?: { readonly atomic?: boolean; readonly guards?: ReadonlyArray<SqlGuard> },
  ): Promise<SqlBatchResult> {
    this.assertReady();
    const atomic = options?.atomic ?? true;
    const guards = options?.guards;
    if (this.writer) {
      const msg = await this.writer.request({
        kind: 'batch',
        batch: queries,
        atomic,
        guards,
      });
      return {
        committed: msg.committed !== false,
        ...(msg.failedGuardIndex !== undefined ? { failedGuardIndex: msg.failedGuardIndex } : {}),
        counts: msg.counts ?? [],
        rows: msg.rows ?? [],
        results: msg.results ?? [],
      };
    }

    const db = this.memoryDb!;
    let inTx = false;
    try {
      if (atomic) {
        db.exec('BEGIN IMMEDIATE');
        inTx = true;
      }
      if (guards && guards.length > 0) {
        for (let gi = 0; gi < guards.length; gi += 1) {
          const g = guards[gi]!;
          const row = db.prepare(g.sql).get(...(g.params ?? [])) as Record<string, unknown> | undefined;
          let ok = false;
          if (g.mode === 'exists') ok = row !== undefined;
          else if (g.mode === 'not_exists') ok = row === undefined;
          else if (g.mode === 'equals') ok = row !== undefined && Object.is(row[g.column!], g.value);
          else if (g.mode === 'not_equals') ok = row === undefined || !Object.is(row[g.column!], g.value);
          if (!ok) {
            if (inTx) {
              db.exec('ROLLBACK');
              inTx = false;
            }
            return {
              committed: false,
              failedGuardIndex: gi,
              counts: [],
              rows: [],
              results: [],
            };
          }
        }
      }
      const counts: number[] = [];
      const results: SqlRunResult[] = [];
      let rows: Array<Record<string, unknown>> = [];
      for (const query of queries) {
        const stmt = query.cached === false ? db.prepare(query.sql) : this.ensureMemoryStmt(query.sql);
        const hasRows =
          query.returnsRows === true
            ? true
            : query.returnsRows === false
              ? false
              : stmt.columns().length > 0 || INCREMENTAL_VACUUM_RE.test(query.sql);
        if (!hasRows) {
          const res = stmt.run(...(query.params ?? []));
          counts.push(0);
          results.push({ changes: Number(res.changes ?? 0), lastInsertRowid: res.lastInsertRowid });
        } else {
          rows = stmt.all(...(query.params ?? [])) as Array<Record<string, unknown>>;
          counts.push(rows.length);
          results.push({ changes: 0, lastInsertRowid: 0 });
        }
      }
      if (inTx) {
        db.exec('COMMIT');
        inTx = false;
      }
      return { committed: true, counts, rows, results };
    } catch (err) {
      if (inTx) {
        try {
          db.exec('ROLLBACK');
        } catch {
          try {
            db.close();
          } catch {
            // ignore
          }
          this.memoryDb = null;
        }
      }
      throw err;
    }
  }

  async checkpoint(mode: 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE' = 'PASSIVE'): Promise<void> {
    if (this.isMemory || this.closed || !this.opened) return;
    await this.exec(`PRAGMA wal_checkpoint(${mode});`);
  }

  isUsingDedicatedWorkers(): { readonly readerWorker: boolean; readonly writerWorker: boolean } {
    return {
      readerWorker: this.reader !== null,
      writerWorker: this.writer !== null,
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const reader = this.reader;
    const writer = this.writer;
    this.reader = null;
    this.writer = null;
    if (reader) await reader.close();
    if (writer) await writer.close();
    if (this.memoryDb) {
      try {
        this.memoryStmts.clear();
        this.memoryDb.close();
      } catch {
        // ignore close errors
      }
      this.memoryDb = null;
    }
  }
}

export function createOrchestrationSqliteClient(
  options: SqliteWorkerClientOptions,
): SqliteWorkerClient {
  return new SqliteWorkerClient(options);
}
