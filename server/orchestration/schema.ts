import type { SQLInputValue } from 'node:sqlite';

export const ORCHESTRATION_PROJECTION_SCHEMA_VERSION = 2;

export interface OrchestrationMigrationContext {
  exec: (sql: string) => Promise<void>;
  get: <T extends Record<string, unknown>>(
    sql: string,
    params?: ReadonlyArray<SQLInputValue>,
  ) => Promise<T | undefined>;
  all: <T extends Record<string, unknown>>(
    sql: string,
    params?: ReadonlyArray<SQLInputValue>,
  ) => Promise<Array<T>>;
  run: (sql: string, params?: ReadonlyArray<SQLInputValue>) => Promise<{ changes: number; lastInsertRowid: number | bigint }>;
}

const MIGRATION_V1_SQL = `
CREATE TABLE IF NOT EXISTS orch_schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS orch_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  command_id TEXT,
  thread_id TEXT NOT NULL,
  run_id TEXT,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  payload_bytes INTEGER NOT NULL,
  occurred_at TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orch_events_thread_seq
  ON orch_events(thread_id, sequence);
CREATE INDEX IF NOT EXISTS idx_orch_events_command
  ON orch_events(command_id) WHERE command_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orch_events_type_seq
  ON orch_events(event_type, sequence);

CREATE TABLE IF NOT EXISTS orch_command_receipts (
  command_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  command_type TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('accepted', 'rejected')),
  error TEXT,
  processed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orch_receipts_thread
  ON orch_command_receipts(thread_id, processed_at DESC);

CREATE TABLE IF NOT EXISTS orch_effect_outbox (
  effect_id TEXT PRIMARY KEY,
  command_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  effect_type TEXT NOT NULL,
  lane TEXT NOT NULL CHECK (lane IN ('control', 'turns', 'titles', 'housekeeping')),
  delegated INTEGER NOT NULL DEFAULT 0,
  provider_instance_id TEXT,
  model_id TEXT,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'cancelled')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  available_at TEXT NOT NULL,
  lease_owner TEXT,
  resend_waiting INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_orch_outbox_claim
  ON orch_effect_outbox(lane, status, available_at, created_at);
CREATE INDEX IF NOT EXISTS idx_orch_outbox_thread_status
  ON orch_effect_outbox(thread_id, status, effect_type);
CREATE INDEX IF NOT EXISTS idx_orch_outbox_command
  ON orch_effect_outbox(command_id);

CREATE TABLE IF NOT EXISTS orch_threads (
  thread_id TEXT PRIMARY KEY,
  council_id TEXT NOT NULL,
  parent_thread_id TEXT,
  delegated INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  runtime_mode TEXT NOT NULL,
  interaction_mode TEXT NOT NULL,
  last_run_ordinal INTEGER NOT NULL DEFAULT 0,
  active_run_id TEXT,
  last_error_class TEXT,
  usage_limit_reset_at TEXT,
  archived_at TEXT,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orch_threads_council
  ON orch_threads(council_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_orch_threads_parent
  ON orch_threads(parent_thread_id) WHERE parent_thread_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orch_threads_status
  ON orch_threads(status) WHERE archived_at IS NULL;

CREATE TABLE IF NOT EXISTS orch_runs (
  run_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  status TEXT NOT NULL,
  message_id TEXT NOT NULL,
  active_attempt_id TEXT,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orch_runs_thread_ord
  ON orch_runs(thread_id, ordinal);

CREATE TABLE IF NOT EXISTS orch_run_attempts (
  attempt_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  status TEXT NOT NULL,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orch_attempts_thread_run
  ON orch_run_attempts(thread_id, run_id, ordinal);

CREATE TABLE IF NOT EXISTS orch_provider_sessions (
  provider_session_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  provider_instance_id TEXT NOT NULL,
  status TEXT NOT NULL,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orch_psessions_thread
  ON orch_provider_sessions(thread_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS orch_provider_threads (
  provider_thread_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  app_thread_id TEXT,
  provider_instance_id TEXT NOT NULL,
  native_id TEXT,
  last_run_ordinal INTEGER NOT NULL DEFAULT 0,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orch_pthreads_thread
  ON orch_provider_threads(thread_id);
CREATE INDEX IF NOT EXISTS idx_orch_pthreads_native
  ON orch_provider_threads(provider_instance_id, native_id) WHERE native_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS orch_provider_turns (
  provider_turn_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  provider_thread_id TEXT NOT NULL,
  run_id TEXT,
  ordinal INTEGER NOT NULL,
  status TEXT NOT NULL,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orch_pturns_thread
  ON orch_provider_turns(thread_id, ordinal);

CREATE TABLE IF NOT EXISTS orch_nodes (
  node_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  run_id TEXT,
  status TEXT NOT NULL,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orch_nodes_thread
  ON orch_nodes(thread_id, updated_at);

CREATE TABLE IF NOT EXISTS orch_subagents (
  subagent_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  child_thread_id TEXT,
  status TEXT NOT NULL,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orch_subagents_thread
  ON orch_subagents(thread_id, updated_at);

CREATE TABLE IF NOT EXISTS orch_messages (
  message_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  run_id TEXT,
  created_at TEXT NOT NULL,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orch_messages_thread_created
  ON orch_messages(thread_id, created_at, message_id);

CREATE TABLE IF NOT EXISTS orch_turn_items (
  item_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  run_id TEXT,
  ordinal INTEGER NOT NULL,
  item_type TEXT NOT NULL,
  status TEXT NOT NULL,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orch_items_thread_ord
  ON orch_turn_items(thread_id, ordinal, item_id);
CREATE INDEX IF NOT EXISTS idx_orch_items_thread_run
  ON orch_turn_items(thread_id, run_id, ordinal);

CREATE TABLE IF NOT EXISTS orch_plans (
  plan_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  run_id TEXT,
  status TEXT NOT NULL,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orch_plans_thread
  ON orch_plans(thread_id, updated_at);

CREATE TABLE IF NOT EXISTS orch_handoffs (
  handoff_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  target_run_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  data_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orch_handoffs_thread
  ON orch_handoffs(thread_id, created_at);

CREATE TABLE IF NOT EXISTS orch_fork_source_runs (
  thread_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  PRIMARY KEY (thread_id, run_id)
);

CREATE TABLE IF NOT EXISTS orch_runtime_requests (
  request_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  status TEXT NOT NULL,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orch_rreq_thread_status
  ON orch_runtime_requests(thread_id, status);
`;

const MIGRATION_V2_SQL = `
CREATE INDEX IF NOT EXISTS idx_orch_outbox_settled_prune
  ON orch_effect_outbox(completed_at, effect_id)
  WHERE status IN ('succeeded', 'failed', 'cancelled') AND completed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orch_outbox_running
  ON orch_effect_outbox(effect_type)
  WHERE status = 'running';
CREATE INDEX IF NOT EXISTS idx_orch_outbox_pending_lane
  ON orch_effect_outbox(lane, available_at, created_at)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_orch_outbox_pending_global
  ON orch_effect_outbox(available_at, created_at)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_orch_items_thread_type
  ON orch_turn_items(thread_id, item_type);
CREATE INDEX IF NOT EXISTS idx_orch_threads_limit_recovery
  ON orch_threads(status, last_error_class, usage_limit_reset_at)
  WHERE archived_at IS NULL
    AND status = 'failed'
    AND last_error_class = 'usage_limit'
    AND usage_limit_reset_at IS NOT NULL;
`;

export async function runOrchestrationMigrations(
  ctx: OrchestrationMigrationContext,
): Promise<void> {
  const verRow = await ctx.get<{ user_version?: number }>('PRAGMA user_version');
  const currentVersion = Number(verRow?.user_version ?? 0);
  if (currentVersion >= ORCHESTRATION_PROJECTION_SCHEMA_VERSION) {
    return;
  }
  await ctx.exec('BEGIN IMMEDIATE;');
  try {
    const nowIso = new Date().toISOString();
    if (currentVersion < 1) {
      await ctx.exec(MIGRATION_V1_SQL);
      await ctx.run(
        `INSERT OR IGNORE INTO orch_schema_migrations (version, name, applied_at)
         VALUES (?, ?, ?)`,
        [1, 'orchestration_v1_core', nowIso],
      );
    }
    if (currentVersion < 2) {
      await ctx.exec(MIGRATION_V2_SQL);
      await ctx.run(
        `INSERT OR IGNORE INTO orch_schema_migrations (version, name, applied_at)
         VALUES (?, ?, ?)`,
        [2, 'orchestration_v2_perf_indexes', nowIso],
      );
    }
    await ctx.exec(`PRAGMA user_version = ${ORCHESTRATION_PROJECTION_SCHEMA_VERSION};`);
    await ctx.exec('COMMIT;');
  } catch (err) {
    try {
      await ctx.exec('ROLLBACK;');
    } catch {
      // ignore rollback failure
    }
    throw err;
  }
}
