import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  CouncilSession,
  EvidenceExtractionMatrix,
  EvidenceRecord,
  ExtractionMatrixCell,
  ExtractionMatrixColumn,
  PdfBbox,
  RoutingPresetId,
} from '../src/council/types';
import { getCachedModelCatalog } from './modelCatalog';
import { resolveTaskModel } from './engine/costQualityRouter';

export type ExtractionJobState =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type ExtractionQueueCellStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'extraction_failed';

export interface ExtractionJobStatus {
  id: string;
  councilId: string;
  status: ExtractionJobState;
  model: string;
  concurrency: number;
  maxRetries: number;
  totalCells: number;
  pendingCells: number;
  runningCells: number;
  completedCells: number;
  failedCells: number;
  verifiedCells: number;
  progressPct: number;
  createdAt: string;
  updatedAt: string;
  error?: string;
}

export interface ExtractionQueueCellRecord {
  jobId: string;
  evidenceId: string;
  columnId: string;
  status: ExtractionQueueCellStatus;
  retryCount: number;
  error?: string;
  value?: string;
  quote?: string;
  confidence?: ExtractionMatrixCell['confidence'];
  sourcePage?: number;
  sourceBbox?: PdfBbox;
  humanVerified: boolean;
  updatedAt: string;
}

export interface PaperColumnExtractionOutput {
  value: string;
  quote?: string;
  confidence: ExtractionMatrixCell['confidence'];
  sourcePage?: number;
  sourceBbox?: PdfBbox;
  status?: 'extracted' | 'not_reported' | 'extraction_failed';
  error?: string;
}

export type PaperBatchExtractor = (params: {
  evidence: EvidenceRecord;
  columns: ExtractionMatrixColumn[];
  model: string;
  signal?: AbortSignal;
}) => Promise<Record<string, PaperColumnExtractionOutput>>;

export interface CreateExtractionJobInput {
  id?: string;
  councilId: string;
  evidence: EvidenceRecord[];
  columns: ExtractionMatrixColumn[];
  existingMatrix?: EvidenceExtractionMatrix;
  model: string;
  concurrency?: number;
  maxRetries?: number;
  /** When true, routes the job model via WS4 costQualityRouter ('extraction' task). */
  useTaskRouter?: boolean;
  routingPreset?: RoutingPresetId;
  session?: Pick<CouncilSession, 'routingPreset' | 'modelPolicy' | 'defaultModel' | 'researchMode'>;
}

export function resolveExtractionTaskModel(
  requestedModel: string,
  options?: {
    preset?: RoutingPresetId;
    session?: Pick<CouncilSession, 'routingPreset' | 'modelPolicy' | 'defaultModel' | 'researchMode'>;
    isExplicitOverride?: boolean;
  },
): string {
  const catalog = getCachedModelCatalog().models;
  if (!Array.isArray(catalog) || catalog.length === 0) return requestedModel;
  return resolveTaskModel({
    task: 'extraction',
    requestedModel,
    preset: options?.preset,
    session: options?.session,
    catalog,
    isExplicitOverride: options?.isExplicitOverride,
  }).model;
}

export interface RunExtractionJobOptions {
  jobId: string;
  evidence: EvidenceRecord[];
  extractor: PaperBatchExtractor;
  concurrency?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  signal?: AbortSignal;
  onProgress?: (status: ExtractionJobStatus) => void;
}

interface JobRow {
  id: string;
  council_id: string;
  status: string;
  model: string;
  columns_json: string;
  concurrency: number;
  max_retries: number;
  error: string | null;
  created_at: string;
  updated_at: string;
}

interface CellRow {
  job_id: string;
  evidence_id: string;
  column_id: string;
  status: string;
  retry_count: number;
  error: string | null;
  value: string | null;
  quote: string | null;
  confidence: string | null;
  source_page: number | null;
  source_bbox_json: string | null;
  human_verified: number;
  updated_at: string;
}

interface CellCountRow {
  status: string;
  cnt: number;
  verified_cnt: number;
}

const DEFAULT_EXTRACTION_QUEUE_DB_PATH = path.resolve(
  process.cwd(),
  '.council-workspaces',
  'extraction_queue.db',
);

export function isTransientExtractionError(err: unknown): boolean {
  if (!err) return false;
  const code = (err as { code?: string; status?: number; statusCode?: number })?.code;
  if (code === 'BUDGET_EXCEEDED' || code === 'ABORT_ERR') return false;
  const status =
    (err as { status?: number; statusCode?: number })?.status ??
    (err as { statusCode?: number })?.statusCode;
  if (typeof status === 'number' && (status === 429 || (status >= 500 && status <= 599))) {
    return true;
  }
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (msg.includes('abort')) return false;
  return (
    /\b(429|500|502|503|504)\b/.test(msg) ||
    msg.includes('rate limit') ||
    msg.includes('too many requests') ||
    msg.includes('temporarily unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('service unavailable')
  );
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseConfidence(raw: string | null): ExtractionMatrixCell['confidence'] | undefined {
  if (raw === 'high' || raw === 'medium' || raw === 'low' || raw === 'not_reported') {
    return raw;
  }
  return undefined;
}

function mapCellRow(row: CellRow): ExtractionQueueCellRecord {
  let sourceBbox: PdfBbox | undefined;
  if (row.source_bbox_json) {
    try {
      sourceBbox = JSON.parse(row.source_bbox_json) as PdfBbox;
    } catch {
      sourceBbox = undefined;
    }
  }
  return {
    jobId: row.job_id,
    evidenceId: row.evidence_id,
    columnId: row.column_id,
    status: row.status as ExtractionQueueCellStatus,
    retryCount: row.retry_count,
    error: row.error ?? undefined,
    value: row.value ?? undefined,
    quote: row.quote ?? undefined,
    confidence: parseConfidence(row.confidence),
    sourcePage: row.source_page ?? undefined,
    sourceBbox,
    humanVerified: row.human_verified === 1,
    updatedAt: row.updated_at,
  };
}

export class ExtractionQueueStore {
  private readonly dbPath: string;
  private db: DatabaseSync | null = null;
  private readonly activeAbortControllers = new Map<string, AbortController>();

  constructor(dbPath: string = DEFAULT_EXTRACTION_QUEUE_DB_PATH) {
    this.dbPath = path.resolve(dbPath);
  }

  public getDbPath(): string {
    return this.dbPath;
  }

  public getDb(): DatabaseSync {
    if (this.db) return this.db;
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    const db = new DatabaseSync(this.dbPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS extraction_jobs (
        id TEXT PRIMARY KEY,
        council_id TEXT NOT NULL,
        status TEXT NOT NULL,
        model TEXT NOT NULL,
        columns_json TEXT NOT NULL,
        concurrency INTEGER NOT NULL DEFAULT 4,
        max_retries INTEGER NOT NULL DEFAULT 3,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_extraction_jobs_council
        ON extraction_jobs (council_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS extraction_cells (
        job_id TEXT NOT NULL,
        evidence_id TEXT NOT NULL,
        column_id TEXT NOT NULL,
        status TEXT NOT NULL,
        retry_count INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        value TEXT,
        quote TEXT,
        confidence TEXT,
        source_page INTEGER,
        source_bbox_json TEXT,
        human_verified INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (job_id, evidence_id, column_id),
        FOREIGN KEY (job_id) REFERENCES extraction_jobs(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_extraction_cells_job_status
        ON extraction_cells (job_id, status);
    `);
    this.db = db;
    return db;
  }

  public isOpen(): boolean {
    return this.db !== null;
  }

  public deleteJobsForCouncil(councilId: string): number {
    const db = this.getDb();
    const rows = db
      .prepare('SELECT id FROM extraction_jobs WHERE council_id = ?')
      .all(councilId) as Array<{ id: string }>;
    for (const row of rows) {
      const ctrl = this.activeAbortControllers.get(row.id);
      if (ctrl) {
        ctrl.abort();
        this.activeAbortControllers.delete(row.id);
      }
    }
    const res = db.prepare('DELETE FROM extraction_jobs WHERE council_id = ?').run(councilId);
    return Number(res.changes ?? 0);
  }

  public close(): void {
    for (const ctrl of this.activeAbortControllers.values()) {
      ctrl.abort();
    }
    this.activeAbortControllers.clear();
    if (this.db) {
      try {
        this.db.close();
      } catch {
        this.db = null;
      }
      this.db = null;
    }
  }

  public createJob(input: CreateExtractionJobInput): ExtractionJobStatus {
    const db = this.getDb();
    const now = new Date().toISOString();
    const jobId = input.id || `exjob_${crypto.randomBytes(6).toString('hex')}`;
    const concurrency = Math.max(1, Math.min(16, input.concurrency ?? 4));
    const maxRetries = Math.max(0, Math.min(8, input.maxRetries ?? 3));
    const existingRowMap = new Map(
      (input.existingMatrix?.rows ?? []).map((r) => [r.evidenceId, r]),
    );

    const insertJob = db.prepare(`
      INSERT INTO extraction_jobs (
        id, council_id, status, model, columns_json, concurrency, max_retries, error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
    `);

    const insertCell = db.prepare(`
      INSERT INTO extraction_cells (
        job_id, evidence_id, column_id, status, retry_count, error, value, quote, confidence, source_page, source_bbox_json, human_verified, updated_at
      ) VALUES (?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?)
    `);

    const resolvedModel = input.useTaskRouter
      ? resolveExtractionTaskModel(input.model, {
          preset: input.routingPreset,
          session: input.session,
        })
      : input.model;
    db.exec('BEGIN IMMEDIATE');
    try {
      insertJob.run(
        jobId,
        input.councilId,
        'queued',
        resolvedModel,
        JSON.stringify(input.columns),
        concurrency,
        maxRetries,
        now,
        now,
      );

      for (const ev of input.evidence) {
        const existingRow = existingRowMap.get(ev.id);
        for (const col of input.columns) {
          const prevCell = existingRow?.cells[col.id];
          if (prevCell?.humanVerified) {
            insertCell.run(
              jobId,
              ev.id,
              col.id,
              'completed',
              prevCell.value,
              prevCell.quote ?? null,
              prevCell.confidence,
              prevCell.sourcePage ?? null,
              prevCell.sourceBbox ? JSON.stringify(prevCell.sourceBbox) : null,
              1,
              prevCell.editedAt ?? now,
            );
          } else {
            insertCell.run(
              jobId,
              ev.id,
              col.id,
              'pending',
              null,
              null,
              null,
              null,
              null,
              0,
              now,
            );
          }
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // already rolled back
      }
      throw err;
    }

    return this.getJobStatus(jobId)!;
  }

  public getJobRow(jobId: string): JobRow | null {
    const db = this.getDb();
    const row = db
      .prepare('SELECT * FROM extraction_jobs WHERE id = ?')
      .get(jobId) as JobRow | undefined;
    return row ?? null;
  }

  public getJobColumns(jobId: string): ExtractionMatrixColumn[] {
    const row = this.getJobRow(jobId);
    if (!row) return [];
    try {
      return JSON.parse(row.columns_json) as ExtractionMatrixColumn[];
    } catch {
      return [];
    }
  }

  public getJobStatus(jobId: string): ExtractionJobStatus | null {
    const db = this.getDb();
    const job = this.getJobRow(jobId);
    if (!job) return null;

    const counts = db
      .prepare(
        `SELECT status, COUNT(*) as cnt, SUM(human_verified) as verified_cnt
         FROM extraction_cells
         WHERE job_id = ?
         GROUP BY status`,
      )
      .all(jobId) as unknown as CellCountRow[];

    let pendingCells = 0;
    let runningCells = 0;
    let completedCells = 0;
    let failedCells = 0;
    let verifiedCells = 0;

    for (const row of counts) {
      const n = Number(row.cnt) || 0;
      verifiedCells += Number(row.verified_cnt) || 0;
      if (row.status === 'pending') pendingCells += n;
      else if (row.status === 'running') runningCells += n;
      else if (row.status === 'completed') completedCells += n;
      else if (row.status === 'extraction_failed') failedCells += n;
    }

    const totalCells = pendingCells + runningCells + completedCells + failedCells;
    const finishedCells = completedCells + failedCells;
    const progressPct = totalCells > 0 ? Math.round((finishedCells / totalCells) * 1000) / 10 : 100;

    return {
      id: job.id,
      councilId: job.council_id,
      status: job.status as ExtractionJobState,
      model: job.model,
      concurrency: job.concurrency,
      maxRetries: job.max_retries,
      totalCells,
      pendingCells,
      runningCells,
      completedCells,
      failedCells,
      verifiedCells,
      progressPct,
      createdAt: job.created_at,
      updatedAt: job.updated_at,
      error: job.error ?? undefined,
    };
  }

  public listJobsForCouncil(councilId: string): ExtractionJobStatus[] {
    const db = this.getDb();
    const rows = db
      .prepare('SELECT id FROM extraction_jobs WHERE council_id = ? ORDER BY created_at DESC')
      .all(councilId) as Array<{ id: string }>;
    return rows
      .map((r) => this.getJobStatus(r.id))
      .filter((j): j is ExtractionJobStatus => j !== null);
  }

  public getJobCells(
    jobId: string,
    statusFilter?: ExtractionQueueCellStatus,
  ): ExtractionQueueCellRecord[] {
    const db = this.getDb();
    const rows = statusFilter
      ? (db
          .prepare(
            'SELECT * FROM extraction_cells WHERE job_id = ? AND status = ? ORDER BY evidence_id, column_id',
          )
          .all(jobId, statusFilter) as unknown as CellRow[])
      : (db
          .prepare('SELECT * FROM extraction_cells WHERE job_id = ? ORDER BY evidence_id, column_id')
          .all(jobId) as unknown as CellRow[]);
    return rows.map(mapCellRow);
  }

  public setJobState(jobId: string, status: ExtractionJobState, error?: string | null): void {
    if (!this.db) return;
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE extraction_jobs SET status = ?, error = ?, updated_at = ? WHERE id = ?')
      .run(status, error ?? null, now, jobId);
  }

  public pauseJob(jobId: string): ExtractionJobStatus | null {
    const job = this.getJobRow(jobId);
    if (!job) return null;
    if (job.status === 'completed' || job.status === 'cancelled') {
      return this.getJobStatus(jobId);
    }
    this.setJobState(jobId, 'paused', job.error);
    const ctrl = this.activeAbortControllers.get(jobId);
    if (ctrl) ctrl.abort();
    return this.getJobStatus(jobId);
  }

  public cancelJob(jobId: string): ExtractionJobStatus | null {
    const job = this.getJobRow(jobId);
    if (!job) return null;
    this.setJobState(jobId, 'cancelled', job.error);
    const ctrl = this.activeAbortControllers.get(jobId);
    if (ctrl) ctrl.abort();
    return this.getJobStatus(jobId);
  }

  public recoverStaleRunningCells(jobId?: string): number {
    const db = this.getDb();
    const now = new Date().toISOString();
    if (jobId) {
      const res = db
        .prepare(
          `UPDATE extraction_cells
           SET status = 'pending', updated_at = ?
           WHERE job_id = ? AND status = 'running' AND human_verified = 0`,
        )
        .run(now, jobId);
      return Number(res.changes) || 0;
    }

    const res = db
      .prepare(
        `UPDATE extraction_cells
         SET status = 'pending', updated_at = ?
         WHERE status = 'running' AND human_verified = 0`,
      )
      .run(now);
    const activeIds = new Set(this.activeAbortControllers.keys());
    const runningJobs = db
      .prepare("SELECT id FROM extraction_jobs WHERE status = 'running'")
      .all() as Array<{ id: string }>;
    const pauseStmt = db.prepare(
      "UPDATE extraction_jobs SET status = 'paused', error = COALESCE(error, 'Interrupted by server restart.'), updated_at = ? WHERE id = ?",
    );
    for (const j of runningJobs) {
      if (!activeIds.has(j.id)) {
        pauseStmt.run(now, j.id);
      }
    }
    return Number(res.changes) || 0;
  }

  public resetFailedCellsForRetry(
    jobId: string,
    target?: { evidenceId?: string; columnId?: string },
  ): number {
    const existing = this.getJobStatus(jobId);
    if (!existing || existing.status === 'running' || existing.status === 'cancelled') {
      return 0;
    }
    const db = this.getDb();
    const now = new Date().toISOString();
    let changes = 0;

    if (target?.evidenceId && target?.columnId) {
      const res = db
        .prepare(
          `UPDATE extraction_cells
           SET status = 'pending', error = NULL, updated_at = ?
           WHERE job_id = ? AND evidence_id = ? AND column_id = ? AND human_verified = 0`,
        )
        .run(now, jobId, target.evidenceId, target.columnId);
      changes = Number(res.changes) || 0;
    } else if (target?.evidenceId) {
      const res = db
        .prepare(
          `UPDATE extraction_cells
           SET status = 'pending', error = NULL, updated_at = ?
           WHERE job_id = ? AND evidence_id = ? AND status = 'extraction_failed' AND human_verified = 0`,
        )
        .run(now, jobId, target.evidenceId);
      changes = Number(res.changes) || 0;
    } else {
      const res = db
        .prepare(
          `UPDATE extraction_cells
           SET status = 'pending', error = NULL, updated_at = ?
           WHERE job_id = ? AND status = 'extraction_failed' AND human_verified = 0`,
        )
        .run(now, jobId);
      changes = Number(res.changes) || 0;
    }

    if (changes > 0) {
      this.setJobState(jobId, 'queued', null);
    }
    return changes;
  }

  public setCellHumanVerified(params: {
    jobId: string;
    evidenceId: string;
    columnId: string;
    value: string;
    quote?: string;
    confidence?: ExtractionMatrixCell['confidence'];
    humanVerified: boolean;
  }): ExtractionQueueCellRecord | null {
    const db = this.getDb();
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE extraction_cells
       SET status = 'completed',
           value = ?,
           quote = COALESCE(?, quote),
           confidence = COALESCE(?, confidence),
           human_verified = ?,
           error = NULL,
           updated_at = ?
       WHERE job_id = ? AND evidence_id = ? AND column_id = ?`,
    ).run(
      params.value,
      params.quote ?? null,
      params.confidence ?? 'high',
      params.humanVerified ? 1 : 0,
      now,
      params.jobId,
      params.evidenceId,
      params.columnId,
    );
    const row = db
      .prepare(
        'SELECT * FROM extraction_cells WHERE job_id = ? AND evidence_id = ? AND column_id = ?',
      )
      .get(params.jobId, params.evidenceId, params.columnId) as CellRow | undefined;
    return row ? mapCellRow(row) : null;
  }

  public buildMatrixFromJob(
    jobId: string,
    evidenceOrder?: string[],
  ): EvidenceExtractionMatrix | null {
    const job = this.getJobRow(jobId);
    if (!job) return null;
    const columns = this.getJobColumns(jobId);
    const cells = this.getJobCells(jobId);

    const rowsMap = new Map<string, Record<string, ExtractionMatrixCell & { status?: string; error?: string }>>();
    for (const c of cells) {
      let rowCells = rowsMap.get(c.evidenceId);
      if (!rowCells) {
        rowCells = {};
        rowsMap.set(c.evidenceId, rowCells);
      }
      if (c.status === 'extraction_failed') {
        rowCells[c.columnId] = {
          value: '',
          confidence: 'not_reported',
          status: 'extraction_failed',
          error: c.error ?? 'Extraction failed',
          humanVerified: c.humanVerified,
        };
      } else if (c.status === 'completed') {
        const conf = c.confidence ?? 'not_reported';
        rowCells[c.columnId] = {
          value: c.value ?? 'Not reported',
          quote: c.quote,
          confidence: conf,
          sourcePage: c.sourcePage,
          sourceBbox: c.sourceBbox,
          humanVerified: c.humanVerified,
          editedAt: c.humanVerified ? c.updatedAt : undefined,
          status: conf === 'not_reported' ? 'not_reported' : 'extracted',
        };
      } else {
        rowCells[c.columnId] = {
          value: '',
          confidence: 'not_reported',
          status: c.status,
          humanVerified: c.humanVerified,
        };
      }
    }

    const orderedIds = evidenceOrder
      ? [
          ...evidenceOrder.filter((id) => rowsMap.has(id)),
          ...Array.from(rowsMap.keys()).filter((id) => !evidenceOrder.includes(id)),
        ]
      : Array.from(rowsMap.keys());

    return {
      generatedAt: job.updated_at,
      model: job.model,
      columns,
      rows: orderedIds.map((evidenceId) => ({
        evidenceId,
        cells: rowsMap.get(evidenceId) ?? {},
      })),
    };
  }

  public async runJob(options: RunExtractionJobOptions): Promise<ExtractionJobStatus> {
    const db = this.getDb();
    const job = this.getJobRow(options.jobId);
    if (!job) {
      throw new Error(`Extraction job ${options.jobId} not found.`);
    }
    if (job.status === 'cancelled') {
      return this.getJobStatus(options.jobId)!;
    }
    if (this.activeAbortControllers.has(options.jobId)) {
      return this.getJobStatus(options.jobId)!;
    }

    this.recoverStaleRunningCells(options.jobId);
    this.setJobState(options.jobId, 'running', null);

    const columns = this.getJobColumns(options.jobId);
    const colById = new Map(columns.map((c) => [c.id, c]));
    const evById = new Map(options.evidence.map((e) => [e.id, e]));

    const pendingRows = db
      .prepare(
        `SELECT evidence_id, column_id
         FROM extraction_cells
         WHERE job_id = ? AND status = 'pending' AND human_verified = 0
         ORDER BY evidence_id, column_id`,
      )
      .all(options.jobId) as Array<{ evidence_id: string; column_id: string }>;

    const groupedByEvidence = new Map<string, ExtractionMatrixColumn[]>();
    for (const r of pendingRows) {
      const col = colById.get(r.column_id);
      if (!col || !evById.has(r.evidence_id)) continue;
      let list = groupedByEvidence.get(r.evidence_id);
      if (!list) {
        list = [];
        groupedByEvidence.set(r.evidence_id, list);
      }
      list.push(col);
    }

    const workItems = Array.from(groupedByEvidence.entries()).map(([evidenceId, cols]) => ({
      evidence: evById.get(evidenceId)!,
      columns: cols,
    }));

    const controller = new AbortController();
    this.activeAbortControllers.set(options.jobId, controller);

    const onExternalAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onExternalAbort, { once: true });

    const concurrency = Math.max(1, Math.min(16, options.concurrency ?? job.concurrency ?? 4));
    const maxRetries = Math.max(0, Math.min(8, options.maxRetries ?? job.max_retries ?? 3));
    const baseBackoffMs = Math.max(0, options.baseBackoffMs ?? 250);
    const maxBackoffMs = Math.max(baseBackoffMs, options.maxBackoffMs ?? 8000);

    let cursor = 0;
    let fatalError: unknown = null;

    const markCellsRunning = (evidenceId: string, cols: ExtractionMatrixColumn[]): boolean => {
      if (!this.db) return false;
      const now = new Date().toISOString();
      const stmt = this.db.prepare(
        `UPDATE extraction_cells
         SET status = 'running', updated_at = ?
         WHERE job_id = ? AND evidence_id = ? AND column_id = ? AND status = 'pending' AND human_verified = 0`,
      );
      let claimed = 0;
      this.db.exec('BEGIN IMMEDIATE');
      try {
        for (const col of cols) {
          const res = stmt.run(now, options.jobId, evidenceId, col.id);
          claimed += Number(res.changes) || 0;
        }
        this.db.exec('COMMIT');
      } catch (err) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          return false;
        }
        throw err;
      }
      return claimed > 0;
    };

    const commitPaperResults = (
      evidenceId: string,
      cols: ExtractionMatrixColumn[],
      results: Record<string, PaperColumnExtractionOutput>,
      retryCount: number,
    ): void => {
      if (!this.db) return;
      const now = new Date().toISOString();
      const stmt = this.db.prepare(
        `UPDATE extraction_cells
         SET status = ?,
             retry_count = ?,
             error = ?,
             value = ?,
             quote = ?,
             confidence = ?,
             source_page = ?,
             source_bbox_json = ?,
             updated_at = ?
         WHERE job_id = ? AND evidence_id = ? AND column_id = ? AND human_verified = 0`,
      );
      this.db.exec('BEGIN IMMEDIATE');
      try {
        for (const col of cols) {
          const out = results[col.id];
          if (!out) {
            stmt.run(
              'completed',
              retryCount,
              null,
              'Not reported',
              null,
              'not_reported',
              null,
              null,
              now,
              options.jobId,
              evidenceId,
              col.id,
            );
          } else if (out.status === 'extraction_failed') {
            stmt.run(
              'extraction_failed',
              retryCount,
              (out.error ?? 'Extraction failed').slice(0, 240),
              '',
              null,
              'not_reported',
              null,
              null,
              now,
              options.jobId,
              evidenceId,
              col.id,
            );
          } else {
            stmt.run(
              'completed',
              retryCount,
              null,
              out.value,
              out.quote ?? null,
              out.confidence,
              out.sourcePage ?? null,
              out.sourceBbox ? JSON.stringify(out.sourceBbox) : null,
              now,
              options.jobId,
              evidenceId,
              col.id,
            );
          }
        }
        this.db.exec('COMMIT');
      } catch (err) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          return;
        }
        throw err;
      }
    };

    const commitPaperFailure = (
      evidenceId: string,
      cols: ExtractionMatrixColumn[],
      errorMsg: string,
      retryCount: number,
    ): void => {
      if (!this.db) return;
      const now = new Date().toISOString();
      const stmt = this.db.prepare(
        `UPDATE extraction_cells
         SET status = 'extraction_failed',
             retry_count = ?,
             error = ?,
             value = '',
             confidence = 'not_reported',
             updated_at = ?
         WHERE job_id = ? AND evidence_id = ? AND column_id = ? AND human_verified = 0`,
      );
      this.db.exec('BEGIN IMMEDIATE');
      try {
        for (const col of cols) {
          stmt.run(
            retryCount,
            errorMsg.slice(0, 240),
            now,
            options.jobId,
            evidenceId,
            col.id,
          );
        }
        this.db.exec('COMMIT');
      } catch {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          return;
        }
      }
    };

    const worker = async () => {
      while (cursor < workItems.length) {
        if (controller.signal.aborted || !this.db) break;
        const currentJob = this.getJobRow(options.jobId);
        if (!currentJob || currentJob.status !== 'running') break;

        const idx = cursor++;
        const item = workItems[idx];

        let claimed = false;
        try {
          claimed = markCellsRunning(item.evidence.id, item.columns);
        } catch {
          break;
        }
        if (!claimed) continue;

        let attempt = 0;
        let done = false;
        while (!done) {
          if (controller.signal.aborted || !this.db) break;
          try {
            const extracted = await options.extractor({
              evidence: item.evidence,
              columns: item.columns,
              model: job.model,
              signal: controller.signal,
            });
            if (!this.db || controller.signal.aborted) break;
            commitPaperResults(item.evidence.id, item.columns, extracted, attempt);
            done = true;
            if (options.onProgress && this.db) {
              const snap = this.getJobStatus(options.jobId);
              if (snap) options.onProgress(snap);
            }
          } catch (err) {
            if ((err as { code?: string })?.code === 'BUDGET_EXCEEDED') {
              fatalError = err;
              controller.abort();
              break;
            }
            if (controller.signal.aborted || !this.db) break;

            if (attempt < maxRetries && isTransientExtractionError(err)) {
              attempt += 1;
              const delay = Math.min(maxBackoffMs, baseBackoffMs * Math.pow(2, attempt - 1));
              try {
                await sleepWithSignal(delay, controller.signal);
              } catch {
                break;
              }
              continue;
            }

            const errorMsg = err instanceof Error ? err.message : String(err);
            commitPaperFailure(item.evidence.id, item.columns, errorMsg, attempt);
            done = true;
            if (options.onProgress && this.db) {
              const snap = this.getJobStatus(options.jobId);
              if (snap) options.onProgress(snap);
            }
          }
        }
      }
    };

    try {
      const workerCount = Math.min(concurrency, Math.max(1, workItems.length));
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    } finally {
      options.signal?.removeEventListener('abort', onExternalAbort);
      this.activeAbortControllers.delete(options.jobId);
    }

    if (fatalError) {
      if (this.db) {
        const msg = fatalError instanceof Error ? fatalError.message : String(fatalError);
        this.recoverStaleRunningCells(options.jobId);
        this.setJobState(options.jobId, 'failed', msg.slice(0, 240));
      }
      throw fatalError;
    }

    if (!this.db) {
      return {
        id: job.id,
        councilId: job.council_id,
        status: 'paused',
        model: job.model,
        concurrency,
        maxRetries,
        totalCells: 0,
        pendingCells: 0,
        runningCells: 0,
        completedCells: 0,
        failedCells: 0,
        verifiedCells: 0,
        progressPct: 0,
        createdAt: job.created_at,
        updatedAt: new Date().toISOString(),
      };
    }

    if (controller.signal.aborted) {
      this.recoverStaleRunningCells(options.jobId);
    }
    const latestJob = this.getJobRow(options.jobId);
    if (latestJob && latestJob.status === 'running') {
      if (controller.signal.aborted) {
        this.setJobState(options.jobId, 'paused', null);
      } else {
        const status = this.getJobStatus(options.jobId)!;
        if (status.pendingCells === 0 && status.runningCells === 0) {
          const finalState: ExtractionJobState =
            status.failedCells > 0 && status.completedCells === 0 ? 'failed' : 'completed';
          const finalErr =
            status.failedCells > 0
              ? `${status.failedCells} cell(s) failed extraction and can be retried.`
              : null;
          this.setJobState(options.jobId, finalState, finalErr);
        } else {
          this.setJobState(options.jobId, 'paused', null);
        }
      }
    }

    return this.getJobStatus(options.jobId)!;
  }
}

let defaultStore: ExtractionQueueStore | null = null;
let customStorePathForTests: string | null = null;

export function getExtractionQueueStore(): ExtractionQueueStore {
  const target = customStorePathForTests ?? DEFAULT_EXTRACTION_QUEUE_DB_PATH;
  if (defaultStore && defaultStore.getDbPath() === path.resolve(target)) {
    return defaultStore;
  }
  if (defaultStore) {
    defaultStore.close();
  }
  defaultStore = new ExtractionQueueStore(target);
  return defaultStore;
}

export function setExtractionQueueDbPathForTests(dbPath: string | null): void {
  if (defaultStore) {
    defaultStore.close();
    defaultStore = null;
  }
  customStorePathForTests = dbPath ? path.resolve(dbPath) : null;
}

export function closeExtractionQueueStore(): void {
  if (defaultStore) {
    defaultStore.close();
    defaultStore = null;
  }
}
