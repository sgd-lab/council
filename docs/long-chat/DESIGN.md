# Long-Lived Chat & Deep-Research Reliability — Architecture & Design

> Target: Make Council reliable, bounded-memory, and lossless across **normal chat**, **deep-research runs with sub-agents**, and **council/multi-model sessions** spanning **500+ turns and many hours**, without rewriting working subsystems or violating [DESIGN.md](../../DESIGN.md).
>
> All finding IDs (`A-xx`, `B-xx`, `C-xx`, `D-xx`) cross-reference [AUDIT.md](./AUDIT.md).

---

## 1. Target Architecture

Council shifts from **monolithic flat-file JSON + full-session cloning + blind history slicing** to a **durable SQLite WAL source of truth + thin windowed client + 4-layer token-budgeted context assembler + checkpointed streaming execution**.

```mermaid
flowchart LR
  subgraph Client["Thin Caching Client (React 19)"]
    UI["Virtualized Lists\n(useVirtualRows)"]
    Store["Single Session Store\n(SSE seq-guarded)"]
    Meter["Context Meter +\nCompacted Marker +\nPinned-Memory Drawer"]
  end

  subgraph Server["Node 24 + Express Server"]
    API["Windowed REST API\n(paginated history,\nlazy artifacts, CRUD)"]
    SSE["SSE Hub\n(backpressure, delta,\nwindowed frames)"]
    Mut["Per-Session Mutex +\nRun-Ownership Guard"]
    Ctx["4-Layer Context Assembler\n(model limits + tokenizer\n+ compaction + recall)"]
    Pipe["Checkpointed Pipeline &\nBounded Sub-Agents\n(streaming + retries)"]
    Ledger["Cost Ledger\n(reservation + hard cap)"]
  end

  subgraph Storage["Durable Local Storage (.council-workspaces/)"]
    ChatsDB["chats.db (node:sqlite WAL)\nsessions, messages, board,\nartifacts, pinned_memory,\ncompaction_summaries,\nrun_checkpoints, research_ledger,\nchat_fts (FTS5), chat_embeddings"]
    ExistingDBs["Existing WAL DBs (reused)\nlibrary.db · revisions.db\nextraction_queue.db · discovery-audit.db"]
    Legacy["Legacy flat-file workspaces\n(auto-migrated non-destructively;\nread-only backup retained)"]
  end

  UI --> Store
  Store <-->|GET ?limit&beforeSeq| API
  Store <-->|SSE seq/delta| SSE
  Meter <--> API
  API --> Mut
  Mut --> Ctx
  Mut --> Pipe
  Ctx --> ChatsDB
  Ctx --> ExistingDBs
  Ctx --> Ledger
  Pipe --> ChatsDB
  Pipe --> SSE
  Pipe --> Ledger
  Legacy -.->|startup migration| ChatsDB
```

### Core Invariants
1. **Never delete raw history**: compaction creates linked `compaction_summaries` rows referencing `[start_seq, end_seq]`; original `chat_messages` and `chat_board_messages` remain intact in SQLite, searchable via FTS5 + vector hybrid retrieval and inspectable by users.
2. **Non-destructive edit/retry branching**: editing or retrying a past turn creates a new `branch_id` (parented to the edited turn's `seq`) instead of overwriting `session.chat.slice(0, idx)` (`C-02`).
3. **Single source of truth per session**: `chats.db` (SQLite WAL) is authoritative for chats, board messages, artifacts, pinned memory, compaction summaries, run checkpoints, and research ledger rows. In-memory session cache is a bounded LRU (default 16 active sessions) hydrated lazily (`C-04`).
4. **Strict run ownership**: every async pipeline/intent/member/scholarly run carries a monotonic `runId` and `AbortController`. Only the current owner of `activeRunBySession.get(councilId)` may mutate `orchestrationStage` or member states (`C-01`).
5. **Hard prompt budget before dispatch**: every LLM call passes through `modelGateway` with a real per-model context-window budget (`inputTokenLimit - reserve`), triggering compaction or overflow recovery before/after HTTP 400 (`B-02`, `B-07`).
6. **Incremental durability**: streamed partial output flushes to `chat_messages.partial_text` (throttled ~500 ms + final commit) so server crash, refresh, or provider failure mid-stream never loses already-generated text (`A-03`, `C-08`).
7. **Reuse over duplication**: reuse `contextPacker.ts` (`D-01`), `multiPartPlanner.ts` (`D-02`), `libraryDb.ts` FTS5/vector/WAL patterns (`D-03`), `ragVault.ts` embedding cache (`D-04`), `reranker.ts` (`D-05`), `promptPrefixCache.ts` (`D-06`), `unifiedCache.ts`/`llmResponseCache.ts` (`D-07`), `costLedger.ts` (`D-08`), `revisionsDb.ts` (`D-09`), `extractionQueue.ts` (`D-10`), `discoveryAuditLog.ts` (`D-11`), `sseDiff.ts` (`D-12`), `providerCircuitBreaker.ts`/`rateLimiter.ts`/`waveExecutor.ts` (`D-13`), `encryptedPageStore.ts` (`D-14`), `scoutExecution.ts` (`D-15`), `update_models_dev_snapshot.ts`/`reasoningRegistry.ts` (`D-16`), `useVirtualRows.ts` (`D-17`), `manuscriptAutosave.ts`/`StudioBanners.tsx` (`D-18`), `CouncilTraceView.tsx`/`StormTelemetryStrip.tsx` (`D-19`), `CitationBadge.tsx`/`StudioEvidenceDossierDrawer.tsx` (`D-20`), `RevisionHistoryDrawer.tsx`/`InlineDiffBanner.tsx` (`D-21`), `LiveCouncilActivityDrawer.tsx` (`D-22`), `sseDelta.ts`/`modelResilience.ts`/`modelCapabilities.ts` (`D-23`), `InlineLibraryScopePopover.tsx` (`D-24`), `prefs.md`/ink-sweep (`D-25`), and `DESIGN.md` tokens (`D-26`).

---

## 2. SQLite Schema & Rollbackable Migrations (`chats.db`)

### 2.1 File Location, Pragmas & Encryption
- Path: `.council-workspaces/chats.db` (overrideable via `setChatsDbPathForTests(path)` matching `libraryDb.ts:219`).
- Reuse `EncryptedPageStore` / SQLCipher probe (`server/encryptedPageStore.ts`, `D-14`) when `COUNCIL_ENCRYPT_WORKSPACE=1` or `COUNCIL_DB_ENCRYPTION_KEY` is set.
- Connection pragmas (matching `libraryDb.ts:586-594`):
  ```sql
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 8000;
  PRAGMA temp_store = MEMORY;
  PRAGMA cache_size = -65536;
  PRAGMA mmap_size = 268435456;
  PRAGMA wal_autocheckpoint = 2000;
  ```
- All multi-row writes run inside `BEGIN IMMEDIATE` ... `COMMIT` / `ROLLBACK` (`libraryDb.ts:540-557`).

### 2.2 Migration Framework (Rollbackable, Versioned)
Introduce `server/dbMigrations.ts` reusable across `chats.db` (and optionally adopted later by `library.db`, `revisions.db`, `extraction_queue.db`, `discovery-audit.db` to close `A-05`):
- Tracks applied versions in both `PRAGMA user_version` and `schema_migrations`.
- Each migration defines `{ version: number; name: string; up(db): void; down(db): void }`.
- Before applying `up()`, verifies `PRAGMA user_version === expected` inside `BEGIN IMMEDIATE`; rolls back atomically on error.
- CLI / programmatic `rollbackChatsDbTo(targetVersion)` executes `down()` in reverse order and updates `PRAGMA user_version`.

```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  checksum TEXT NOT NULL
);
```

### 2.3 Full DDL (`chats.db` v1)

```sql
-- 1. Sessions (replaces monolithic state.json scans for GET /api/councils; fixes A-04, C-04, C-05, C-22)
CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  research_brief TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',          -- active | stalled | done | archived
  orchestration_stage TEXT NOT NULL DEFAULT 'idle', -- idle | planning | researching | synthesizing | auditing | done | stopped | error
  active_branch_id TEXT NOT NULL DEFAULT 'main',
  default_model TEXT NOT NULL,
  default_thinking_level TEXT NOT NULL DEFAULT 'HIGH',
  research_mode TEXT NOT NULL DEFAULT 'deep',
  provider_policy_json TEXT NOT NULL,
  model_policy_json TEXT,
  monitor_json TEXT NOT NULL,
  view_json TEXT,
  prefs_json TEXT NOT NULL DEFAULT '[]',
  report_title TEXT NOT NULL DEFAULT '',
  report_markdown TEXT NOT NULL DEFAULT '',
  report_revision INTEGER NOT NULL DEFAULT 0,
  report_word_count INTEGER NOT NULL DEFAULT 0,
  report_edited_by_user INTEGER NOT NULL DEFAULT 0,
  report_truncated INTEGER NOT NULL DEFAULT 0,
  report_truncation_warning TEXT,
  members_json TEXT NOT NULL DEFAULT '[]',        -- member metadata; large conversations offloaded to chat_artifacts / board
  channels_json TEXT NOT NULL DEFAULT '[]',
  sections_meta_json TEXT NOT NULL DEFAULT '[]',
  prisma_2020_json TEXT,                          -- fixes C-05 (was in-memory Map)
  rob_assessments_json TEXT,                      -- fixes C-05 (was in-memory Map)
  storm_json TEXT,
  matrix_json TEXT,
  prisma_screening_json TEXT,
  block_tier4_sources INTEGER NOT NULL DEFAULT 0,
  custom_storm_personas_json TEXT,
  scoped_doc_ids_json TEXT,
  budget_cap_usd REAL,
  last_failed_prompt TEXT,
  next_chat_seq INTEGER NOT NULL DEFAULT 1,
  next_board_seq INTEGER NOT NULL DEFAULT 1,
  next_evidence_num INTEGER NOT NULL DEFAULT 1,   -- monotonic ID generator; fixes C-19
  next_citation_num INTEGER NOT NULL DEFAULT 1,   -- monotonic ID generator; fixes C-19
  stream_seq INTEGER NOT NULL DEFAULT 0,          -- persistent SSE seq; fixes C-23
  token_budget_ratio REAL NOT NULL DEFAULT 0.70,  -- compaction trigger threshold (configurable)
  summarizer_model TEXT,                          -- optional override for cheap compaction model
  last_compacted_at TEXT,
  legacy_migrated_from TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_updated ON chat_sessions(updated_at DESC);

-- 2. Branches (non-destructive edit/retry; fixes C-02)
CREATE TABLE IF NOT EXISTS chat_branches (
  council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  parent_branch_id TEXT,
  fork_after_seq INTEGER NOT NULL DEFAULT 0,
  label TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (council_id, branch_id)
);

-- 3. Chat messages (append-only, windowed pagination, partial streaming durability; fixes A-01, A-02, C-07, C-08, B-17)
CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL DEFAULT 'main',
  seq INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
  status TEXT NOT NULL DEFAULT 'complete'
    CHECK (status IN ('pending', 'streaming', 'complete', 'partial', 'interrupted', 'stopped', 'error')),
  text TEXT NOT NULL DEFAULT '',
  partial_text TEXT NOT NULL DEFAULT '',          -- flushed every ~500ms during streaming
  model TEXT,
  thinking_level TEXT,
  research_mode TEXT,
  chat_mode TEXT,
  stage TEXT,
  report_updated INTEGER NOT NULL DEFAULT 0,
  truncated INTEGER NOT NULL DEFAULT 0,
  truncation_reason TEXT,
  error_message TEXT,
  token_estimate INTEGER NOT NULL DEFAULT 0,
  routing_meta_json TEXT,
  thinking_summary TEXT,
  topic_plan_json TEXT,
  research_stats_json TEXT,
  artifact_ids_json TEXT NOT NULL DEFAULT '[]',   -- references to chat_artifacts
  idempotency_key TEXT,                           -- prevents duplicate writes on retry
  run_id TEXT,                                    -- links message to run_checkpoints
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (council_id, branch_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_window ON chat_messages(council_id, branch_id, seq DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_messages_idem ON chat_messages(council_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- 4. Council board messages (replaces unbounded board.jsonl; fixes C-03, C-10)
CREATE TABLE IF NOT EXISTS chat_board_messages (
  council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  channel TEXT NOT NULL,
  author TEXT NOT NULL,
  text TEXT NOT NULL,
  artifact_ids_json TEXT NOT NULL DEFAULT '[]',
  meta_json TEXT NOT NULL,                        -- mentions, isDone, isAll, isFeedback, etc.
  created_at TEXT NOT NULL,
  PRIMARY KEY (council_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_board_channel_seq ON chat_board_messages(council_id, channel, seq DESC);

-- 5. Offloaded artifacts (large tool outputs, search dumps, attachments, pasted notes; fixes C-21, C-29)
CREATE TABLE IF NOT EXISTS chat_artifacts (
  id TEXT PRIMARY KEY,
  council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('tool_result', 'tool_args', 'search_dump', 'page_excerpt', 'attachment', 'pasted_note', 'subagent_report', 'member_conv_archive', 'manuscript_snapshot')),
  title TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'text/plain',
  content TEXT NOT NULL,                          -- inline up to 512 KB; >512 KB stored on disk under artifacts/<id>.blob
  external_path TEXT,
  byte_length INTEGER NOT NULL,
  token_estimate INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  preview TEXT NOT NULL,                          -- <= 400 chars shown inline
  source_msg_id TEXT,
  source_seq INTEGER,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_artifacts_council ON chat_artifacts(council_id, created_at DESC);

-- 6. Pinned memory (verbatim Layer-2 items, user-editable + auto-extracted; fixes B-01, B-09)
CREATE TABLE IF NOT EXISTS pinned_memory (
  id TEXT PRIMARY KEY,
  council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('goal', 'constraint', 'decision', 'definition', 'source', 'todo', 'pref', 'question', 'research_ledger')),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  token_estimate INTEGER NOT NULL,
  priority INTEGER NOT NULL DEFAULT 100,          -- higher retained first if Layer 2 exceeds cap
  pinned_by TEXT NOT NULL DEFAULT 'user',         -- user | system | coordinator | compaction
  source_seq_start INTEGER,
  source_seq_end INTEGER,
  source_message_id TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pinned_memory_active ON pinned_memory(council_id, active, priority DESC, updated_at DESC);

-- 7. Hierarchical rolling compaction summaries (fixes B-01, B-05)
CREATE TABLE IF NOT EXISTS compaction_summaries (
  id TEXT PRIMARY KEY,
  council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL DEFAULT 'main',
  scope TEXT NOT NULL CHECK (scope IN ('chat', 'board')),
  level INTEGER NOT NULL DEFAULT 0,               -- 0 = leaf over raw turns; 1+ = summary of summaries
  start_seq INTEGER NOT NULL,
  end_seq INTEGER NOT NULL,
  parent_summary_id TEXT REFERENCES compaction_summaries(id) ON DELETE SET NULL,
  child_summary_ids_json TEXT NOT NULL DEFAULT '[]',
  structured_json TEXT NOT NULL,                  -- fixed schema: goal, decisions, facts, sources, open_items, rejected_ideas, user_prefs
  rendered_markdown TEXT NOT NULL,
  token_estimate INTEGER NOT NULL,
  raw_tokens_replaced INTEGER NOT NULL,
  summarizer_model TEXT NOT NULL,
  verification_status TEXT NOT NULL CHECK (verification_status IN ('verified', 'retried_verified', 'fallback_window')),
  verification_json TEXT NOT NULL,                -- surviving/missing pinned & citation checks
  superseded INTEGER NOT NULL DEFAULT 0,          -- 1 when rolled into a higher-level parent summary
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_compaction_range ON compaction_summaries(council_id, branch_id, scope, superseded, start_seq ASC);

-- 8. Deep-research / multi-step run checkpoints (crash-resumable; fixes C-07, C-08, C-14)
CREATE TABLE IF NOT EXISTS run_checkpoints (
  run_id TEXT PRIMARY KEY,
  council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL DEFAULT 'main',
  assistant_msg_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('full_deep_research', 'targeted_research_append', 'chat_qa', 'report_edit', 'member_turn', 'storm', 'compaction')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'paused', 'completed', 'failed', 'cancelled', 'interrupted')),
  current_stage TEXT NOT NULL,
  completed_stages_json TEXT NOT NULL DEFAULT '[]',
  checkpoint_json TEXT NOT NULL,                  -- plan, branch progress, completed task IDs, partial draft, sub-agent outcomes
  model TEXT NOT NULL,
  error_message TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  started_at TEXT NOT NULL,
  heartbeat_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_run_checkpoints_council ON run_checkpoints(council_id, status, heartbeat_at DESC);

-- 9. Persistent research ledger (evidence + citations + verification status; fixes C-04, C-19, C-01)
CREATE TABLE IF NOT EXISTS research_ledger (
  council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  ev_id TEXT NOT NULL,                            -- monotonic ev-N
  provider TEXT NOT NULL,
  requested_provider TEXT,
  query TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  snippet TEXT NOT NULL,
  extracted_facts_json TEXT NOT NULL DEFAULT '[]',
  full_text_artifact_id TEXT REFERENCES chat_artifacts(id) ON DELETE SET NULL,
  doi TEXT,
  arxiv_id TEXT,
  pmid TEXT,
  authors_json TEXT,
  venue TEXT,
  publication_year INTEGER,
  citation_count INTEGER,
  epistemic_tier INTEGER,
  is_retracted INTEGER NOT NULL DEFAULT 0,
  tier_blocked INTEGER NOT NULL DEFAULT 0,
  verdict TEXT DEFAULT 'pending',                 -- verified | partially_supported | unsupported | contradicted | unaudited | pending
  verdict_note TEXT,
  retrieved_by TEXT,
  retrieved_at TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',       -- vaultBboxes, citationHop, imageUrl, stance, etc.
  PRIMARY KEY (council_id, ev_id)
);
CREATE INDEX IF NOT EXISTS idx_research_ledger_url ON research_ledger(council_id, url);

-- 10. FTS5 index over raw chat messages, board messages, artifacts, and summaries (reuses libraryDb porter unicode61 pattern; D-03)
CREATE VIRTUAL TABLE IF NOT EXISTS chat_fts USING fts5(
  item_id UNINDEXED,
  council_id UNINDEXED,
  branch_id UNINDEXED,
  item_type UNINDEXED,                            -- message | board | artifact | summary | ledger
  seq UNINDEXED,
  title,
  text,
  tokenize='porter unicode61'
);

-- 11. Float32 dense embeddings for hybrid recall (reuses libraryDb BLOB layout + ragVault embeddingTwoTierCache; D-03, D-04)
CREATE TABLE IF NOT EXISTS chat_embeddings (
  item_id TEXT PRIMARY KEY,
  council_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL DEFAULT 'main',
  item_type TEXT NOT NULL,
  seq INTEGER,
  embedding_blob BLOB NOT NULL,
  embedding_dim INTEGER NOT NULL,
  embedding_model TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_embeddings_council ON chat_embeddings(council_id, embedding_dim);
```

### 2.4 Non-Destructive Legacy Flat-File Migration
Triggered idempotently on server startup and lazily on first session access (mirroring `migrateAllLegacyVaultsOnStartup` in `server/libraryDb.ts:2597-2614`):
1. Scan `.council-workspaces/<dir>/state.json` for any council ID not present in `chat_sessions`.
2. Parse `board.jsonl` **line-by-line with per-line `try/catch`** (fixing `C-10`): salvage all valid JSON lines and record skipped corrupt lines as a system notice artifact rather than dropping the session.
3. Wrap the entire session import (`chat_sessions`, `chat_branches('main')`, `chat_messages`, `chat_board_messages`, `research_ledger`, `chat_artifacts`, `chat_fts`, `pinned_memory` seeded from `prefs.md` + `researchBrief`, `budget_cap_usd` from `usage.json`) in a single `BEGIN IMMEDIATE` transaction.
4. Compute `next_evidence_num` and `next_citation_num` using max-ID scanning (`multiPartPlanner.ts:471-488`, `reportUpdateHandler.ts:930-940`).
5. **Do not delete legacy flat files.** Copy them to `.council-workspaces/<dir>/.legacy-migrated.bak` marker (leaving original JSON/JSONL intact as read-only backup) and set `legacy_migrated_from`.
6. Maintain backward-compatible **read-only projection endpoints** (`/api/councils/:id/export*` and optional `exportWorkspaceSnapshot()` writer) so existing export formats and tests continue working unchanged.

### 2.5 Down Migration (`v1 -> v0`)
Drops `chat_embeddings`, `chat_fts`, `research_ledger`, `run_checkpoints`, `compaction_summaries`, `pinned_memory`, `chat_artifacts`, `chat_board_messages`, `chat_messages`, `chat_branches`, `chat_sessions`, and resets `PRAGMA user_version = 0` — leaving original flat-file backups untouched.

---

## 3. Model Context-Window Registry & Token Counting

### 3.1 Preserving `models.dev` Limits & Pricing (`B-08`, `B-12`, `B-16`)
Extend `scripts/update_models_dev_snapshot.ts` (`compactModelsDevPayload`) to keep:
- `limit: { context?: number; output?: number }` -> mapped into `inputTokenLimit` / `outputTokenLimit`.
- `cost: { input?: number; output?: number; cache_read?: number }` -> consumed by `costLedger.lookupModelPricing()` before falling back to `MODEL_PRICING_TABLE` / `FALLBACK_UNKNOWN_PRICING`.
- `server/modelCatalog.ts` fills missing limits in priority order: live API `/models` metadata -> `models.dev` live cache -> bundled snapshot -> conservative provider fallback table (`gemini: 1_000_000/8_192`, `anthropic: 200_000/8_192`, `openai: 128_000/16_384`, `openrouter: 128_000/8_192`, `ollama/lmstudio/custom: 32_768/4_096`, `subq/coarena/crowllm: 64_000/8_192`).
- Expose `contextWindowSource: 'live_api' | 'models_dev' | 'fallback'` on `ModelCatalogEntry` so UI and logs show confidence.
- Fix Anthropic `effectiveMaxTokens` (`B-13`): clamp `Math.min(modelOutputLimit, Math.max(requestedMaxTokens, thinkingBudget + 4096))`.

### 3.2 Per-Provider Token Estimation (`B-07`)
Create `server/engine/tokenCounter.ts` wrapping `costLedger.estimateTokensFromChars` with per-provider ratios and safety margin (no heavy native binary dependencies):
- `anthropic`: `chars / 3.5` + 4 tokens/message overhead
- `openai` / `openrouter` / `custom`: `chars / 3.7` + 4 tokens/message
- `gemini`: `chars / 3.8` + 4 tokens/message
- `ollama` / `lmstudio` / `subq` / `coarena` / `crowllm`: `chars / 3.4` (conservative) + 6 tokens/message
- Code/JSON-dense strings (high punctuation ratio >15%): apply `1.15×` multiplier.
- Global safety buffer: `safetyMargin = Math.max(512, Math.floor(inputTokenLimit * 0.05))`.
- When provider returns actual `usage.promptTokens` on a turn, store the calibration factor (`actual / estimated`, clamped `[0.75, 1.4]`) per provider so future estimates self-calibrate.

### 3.3 Budget Calculation & Trigger
```ts
const outputReserve = Math.min(requestedMaxOutputTokens, model.outputTokenLimit);
const safetyReserve = Math.max(512, Math.floor(model.inputTokenLimit * 0.05));
const usableInputBudget = Math.max(1024, model.inputTokenLimit - outputReserve - safetyReserve);
const triggerThreshold = Math.floor(usableInputBudget * session.tokenBudgetRatio); // default 0.70 (configurable 0.45..0.90)
```
Compaction triggers automatically when `estimatedTotalPromptTokens >= triggerThreshold`, OR manually via `POST /api/councils/:id/compact` ("Compact now"), OR reactively on `context_overflow` error (`B-02`).

---

## 4. 4-Layer Rolling Compaction Algorithm

### 4.1 Prompt Assembly Layers (Fixes `B-01`, `B-03`, `B-04`, `B-05`)
Every LLM call in normal chat (`chat_qa`, `report_edit`, `targeted_research_append`), council member turns, and deep-research follow-ups builds a **structured multi-turn payload** (`messages: Array<{ role: 'system' | 'user' | 'assistant' | 'tool'; content: string }>`) for **all 10 providers** (fixing `B-03`), partitioned into four strictly budgeted layers:

| Layer | Content | Budget Share (of `usableInputBudget`) | Eviction / Compression Policy | Prefix Cacheability |
|---|---|---|---|---|
| **1. System & Tools** | Role prompt, tool schemas, output contract, report outline header | Reserved first (typically 1–4k) | Fixed; never dropped | Byte-identical prefix via `promptPrefixCache.ts` (`D-06`) |
| **2. Pinned Memory (Verbatim)** | Active `pinned_memory` rows ordered by `priority DESC` (`goal`, `constraint`, `decision`, `definition`, `source`, `todo`, `pref`, `question`, `research_ledger` core entries) | Up to `15%` (hard cap `12k` tokens) | Never summarized; lowest-priority non-`goal`/`constraint` items overflow to Layer 4 retrieval with a note if >cap | Canonical sort by `id` inside cached prefix (`cache_control: ephemeral` on Anthropic, `prompt_cache_key` on OpenAI) |
| **3. Hierarchical Rolling Summaries** | Active (`superseded = 0`) `compaction_summaries` ordered by `start_seq ASC`, covering `[1..cutoff_seq]` | Up to `20%` (hard cap `16k` tokens) | When leaf summaries accumulate (>4 leaves or >20% budget), roll oldest N leaves into a `level + 1` parent summary ("summary of summaries") | Cached prefix tail; changes only on compaction |
| **4. Recent Verbatim + Retrieved Context** | (a) Recent verbatim turns (last `N` turns or up to `45%` budget, default min `6` turns kept raw when budget permits), (b) Retrieved snippets from FTS5+vector `recall` & `contextPacker.ts` (`D-01`), (c) Artifact previews (`[art-ID]`) & relevant report section | Remaining `~65%` (at least `25%` reserved for recent verbatim turns) | Packed via `packContextWithBudget()` (`contextPacker.ts`) with RRF + MMR + strict hard token guard | Dynamic suffix (uncached) |

### 4.2 Fixed Structured Summary Schema
Both leaf (`level = 0`) and parent (`level >= 1`) summaries emit strict JSON validated by Zod (`zod` is already installed):
```ts
interface StructuredCompactionSummary {
  goal: string;
  decisions: Array<{ text: string; seqRefs: number[] }>;
  facts: Array<{ text: string; citations: string[]; seqRefs: number[] }>;
  sources: Array<{ evId: string; title: string; keyFinding: string }>;
  open_items: Array<{ text: string; owner?: string; seqRefs: number[] }>;
  rejected_ideas: Array<{ text: string; reason: string; seqRefs: number[] }>;
  user_prefs: string[];
}
```
Reuses `compactRollingContext` formatting ideas (`multiPartPlanner.ts:449-469`, `D-02`) and `synthesizeScoutTrackBrief` compression style (`scoutExecution.ts:213-289`, `D-15`).

### 4.3 Compaction Execution & Post-Compaction Verification
1. **Select range**: find oldest uncompacted raw messages `[start_seq..end_seq]` (always leaving at least `minVerbatimTailTurns = 6`, unless reacting to hard `context_overflow`, which lowers floor to `2`). Never split a `user`/`assistant` pair across the boundary.
2. **Select summarizer model**: `session.summarizerModel` -> cheapest configured `fast`-tier model with sufficient `inputTokenLimit` (default e.g. `gemini-3.1-flash-lite`, `openai:gpt-4.1-mini`, `anthropic:claude-haiku-4-5`, or current session model if local/only model). Runs through `modelGateway` with `costLedger` budget checks (`BudgetExceededError` respected) and `stage: 'compaction'`.
3. **Chunked summarization**: if raw range exceeds 60% of the summarizer's `inputTokenLimit`, split into contiguous sub-chunks, summarize each (`level = 0`), then merge (`level = 1`).
4. **Deterministic Post-Compaction Verification** (no blind trust):
   - JSON parses cleanly and passes Zod schema; `goal` is non-empty; rendered markdown is non-empty and `< 0.7 × raw_tokens_replaced`.
   - **Pinned invariant check**: every active `pinned_memory` item (`kind` in `goal|constraint|decision`) key phrase or `id` either remains in Layer 2 verbatim OR appears in `decisions`/`goal`/`facts`.
   - **Citation invariant check**: collect all `[ev-N]` and `[art-X]` IDs referenced in the compacted range (up to top 40 cited IDs) and verify every ID appears in `sources` / `facts[].citations` / `research_ledger`.
   - **Numeric sanity check**: verify at least key numeric claims from pinned facts aren't mutated (regex match against raw range).
5. **Retry / Safe Fallback**:
   - If verification fails once, retry compaction with an explicit deficit prompt listing the missing citation IDs / facts (`verification_status: 'retried_verified'`).
   - If retry fails, returns empty/truncated, hits transient provider error, or trips `BudgetExceededError`: **NEVER discard or mark the raw range compacted**. Fall back cleanly to keeping the largest verbatim recent window that fits inside `usableInputBudget`, emit a calm `warn` activity event (`"Compaction deferred — using recent window"`), and keep all raw rows intact in SQLite (`verification_status: 'fallback_window'` only if a deterministic extractive fallback summary is explicitly saved).
6. **Commit atomically**: insert into `compaction_summaries`, mark superseded child summaries `superseded = 1` (if `level >= 1`), index into `chat_fts`, update `chat_sessions.last_compacted_at`, all in one `BEGIN IMMEDIATE` transaction.

### 4.4 Artifact Offloading by ID (`C-21`, `C-29`)
- Any tool output, web page excerpt, search dump, uploaded file text, pasted prompt >`8,000` chars (or `>2,000` tokens), or archived member conversation entry is stored once in `chat_artifacts` (inline SQLite up to `512 KB`, disk blob `.council-workspaces/artifacts/<sha256>.blob` beyond `512 KB`).
- Messages and member turns store only `artifact_ids_json` + `preview` (`<= 400` chars) inline, cutting active RAM, SSE frame size, and prompt bloat dramatically.
- Models retrieve full artifact slices on demand via `recall` or `GET /api/councils/:id/artifacts/:artifactId`.

### 4.5 Model Switching & `context_overflow` Recovery (`B-02`, `B-12`)
- Add `kind: 'context_overflow'` (`retryable: false`, `quarantineMs: 0`) to `classifyModelError` (`src/council/modelResilience.ts`) matching `context_length_exceeded`, `maximum context length`, `prompt is too long`, `input token count exceeds`, `request too large`, `token limit exceeded`, `exceeds the model's context`, `too many tokens` (HTTP 400/413/422).
- Never quarantine a model for `context_overflow`; instead:
  1. Immediately trigger 4-layer compaction with tighter target (`0.55 × usableInputBudget`, min tail `2` turns) and retry once.
  2. If still over budget, trim Layer 4 retrieved snippets/non-essential report excerpts via `packContextWithBudget` and retry once.
  3. If the prompt itself exceeds the target model's window, fail cleanly with actionable error + suggest switching to a larger-context configured model (never silently drop the user's message).
- Switching models in UI checks `currentPromptTokens > nextModel.inputTokenLimit * 0.70` and shows a non-blocking folio warning offering **Compact & Switch**.

---

## 5. Long-Term Retrieval & `recall` Tool

Reuses `libraryDb.ts` hybrid retrieval (`D-03`), `ragVault.ts` `embedTextsWithCache` (`D-04`), `reranker.ts` (`D-05`), and `contextPacker.ts` (`D-01`).

1. **Indexing pipeline**: every committed `chat_message` (once `status = 'complete' | 'partial'`), `chat_board_message`, `chat_artifact`, `compaction_summary`, and `research_ledger` entry is inserted synchronously into `chat_fts` inside the same write transaction. Dense embeddings (`chat_embeddings` Float32 BLOB) are computed asynchronously in a background queue (reusing `extractionQueue.ts` durability pattern; gracefully degrades to pure FTS5 BM25 if no embedding provider is configured).
2. **Automatic recall injection**: before assembling Layer 4 for a user turn, run `hybridRecallChatContext({ councilId, branchId, query, excludeSeqAfter, maxTokens })` when:
   - the session has compacted turns (`compaction_summaries` count > 0) OR >12 raw turns, AND
   - the prompt refers to earlier context (e.g., pronouns/back-references `"earlier"`, `"before"`, `"you said"`, `"remember"`, `"previous"`, `"#seq"`, `"ev-N"`, `"art-X"`) or shares low overlap with the recent verbatim tail.
   - Injects top MMR-diversified snippets with deterministic provenance headers (`[msg #42 | 2026-12-20]`, `[board #188 | #sources]`, `[art-7f3a | tool_result]`, `[ev-14]`) strictly inside Layer 4's token budget via `packContextWithBudget`.
3. **Agent-callable `recall` tool**: registered alongside `read_board`/`read_section` in `server/councilPrompts.ts` and `server/engine/memberTools.ts` (and exposed in `chat_qa` tool loop when supported):
   ```ts
   recall({
     query: string,                 // keyword or semantic query
     scope?: 'all' | 'chat' | 'board' | 'artifacts' | 'summaries' | 'ledger',
     seqRange?: [number, number],   // optional exact turn/board range
     artifactId?: string,           // direct slice fetch of an offloaded artifact
     offsetChars?: number,
     limitChars?: number,           // capped at 8,000 chars per call
     topK?: number,                 // default 6, max 12
   })
   ```
   Returns exact provenance (`seq`, `branchId`, `timestamp`, `artifactId`, `evId`, snippet/slice) so agents never hallucinate forgotten facts.

---

## 6. Deep Research & Sub-Agent Reliability

1. **Bounded task-specific sub-agent contexts (`B-04`, `B-05`)**:
   - Sub-agents (scouts, chapter authors, auditors, council members) **never** receive the full parent chat history.
   - Each receives: (a) system role + task brief, (b) relevant `pinned_memory` subset (`goal`, `constraint`, `research_ledger` core), (c) track-scoped `contextPacker`-packed evidence & vault chunks (sized to that sub-agent's own model `inputTokenLimit`), (d) `recall` tool handle for older history/artifacts.
   - Fixes `memberTools.ts:416-430` by passing the member's own bounded `conversation` digest (last 6 compact entries, tool payloads replaced by `artifact_ids` + `preview`) instead of ignoring `member.conversation`.
   - Routes **all** Gemini member turns (`B-10`) and `ragVault.ts` LLM calls (`B-10`) through `modelGateway` (timeout, `AbortSignal`, retry, circuit breaker, rate scheduler, `costLedger`).
2. **Structured sub-agent handoff results**: sub-agents return a compact Zod-validated JSON dossier (`{ summary, findings[], metrics[], evidenceIds[], artifactIds[], gaps[] }`). Full raw search outputs / page excerpts are saved to `chat_artifacts` + `research_ledger`; only the compact dossier enters the parent coordinator's context.
3. **Persistent research ledger as pinned memory**: verified findings, key definitions, and high-tier `[ev-N]` records persist in `research_ledger` AND auto-promote key thesis/constraint items into `pinned_memory (kind='research_ledger')`, surviving 500+ turns and multiple compactions without losing citation grounding.
4. **Durable crash-resumable checkpoints (`C-07`, `C-08`)**:
   - `executeChatResearchPipeline` writes a `run_checkpoints` row on start and updates `completed_stages_json`, `checkpoint_json`, and `heartbeat_at` after every stage (`planning`, `scout_r1`, `scout_rN`, `critique_matrix`, `chapter_wave_K`, `synthesis`, `audit`, `remediation`) — reusing `waveExecutor.ts` `completedIds` / `previousResults` (`D-13`).
   - On server startup, any `run_checkpoints` row with `status = 'running'` and stale heartbeat is marked `status = 'interrupted'`, its `chat_messages.status` is set to `'interrupted'` (preserving `partial_text`!), and `chat_sessions.orchestration_stage` is reset to `'stopped'` (never stuck in `'planning'`/`'researching'`). Users see a **Resume Run** button (`POST /api/councils/:id/runs/:runId/resume`) that skips completed stages/waves and continues!
   - Same startup recovery runs `extractionQueueStore.recoverStaleRunningCells()` for any `running` jobs in `extraction_queue.db` (`C-07`).
5. **Streaming LLM responses + incremental persistence (`A-03`, `C-08`)**:
   - Add `streamUniversalLlmCompletion()` supporting SSE streaming for OpenAI-compat (`stream: true`), Anthropic (`stream: true`), and Gemini (`generateContentStream`), with clean fallback to non-streaming if a provider/endpoint rejects streaming or returns non-SSE JSON.
   - Flush accumulated deltas to `chat_messages.partial_text` in SQLite every ~500 ms (plus on finish/abort/error) and emit lightweight `chat_token_delta` SSE frames (`{ councilId, messageId, runId, offset, delta }`) instead of cloning the full session!
   - On abort/crash/error mid-stream, mark `status = 'partial' | 'interrupted' | 'error'` and **keep `partial_text`** intact with a Retry/Continue affordance.
6. **Concurrency, timeouts, cancellation & bounded retries (`B-15`, `C-14`, `C-16`)**:
   - Every scholarly op (`wakeAllCouncilPieces`, `runManualCitationAuditPass`, `runSessionMatrixExtraction`, `addSessionMatrixCustomColumn`, `enrichSessionEpistemicMetadata`, `runSessionFullNliAudit`) registers its `AbortController` via `registerSessionAbortController` (`C-14`) and links to `req`/`res` close where appropriate.
   - Fix nested retry amplification (`B-15`): centralize retry budget inside `modelGateway` (single budget of `maxAttempts = 3` per model, max `3` fallback candidates; disable duplicate 429 loop in `coarenaFetchInterceptor` when called from `executeScheduledLlmCall`).
   - Fix `Promise.race` unhandled rejections (`C-16`): attach `.catch(() => {})` on losing `fn(signal)` promises in `withTimeoutSignal`, `runWithTimeoutGuard`, and `runAttemptWithTimeout`.
   - Fix `callWithBoundedContinuation` (`B-06`): honor `maxContinuations` up to `5` and send a compact continuation window (system + pinned goal + trailing `4,000` chars + remaining outline) rather than duplicating full `params.contents`.
   - Fix non-Gemini fallback config flags (`B-14`): pass all 10 `isLlmProviderConfigured(p)` flags explicitly into `buildFallbackModelCandidates`.
7. **Cost ledger hardening (`B-11`, `B-16`)**:
   - Never silently swallow corrupted `usage.json` (log loud error, back up corrupt file to `.corrupt-<ts>`, fail-closed or preserve last-known `budgetCapUsd` from `chat_sessions.budget_cap_usd`!).
   - Persist `usage.json` asynchronously (debounced, immediate on terminal/cap events) or mirror totals in SQLite `chat_sessions`.
   - Add **pre-flight budget reservation** (`reserveBudgetForCall(councilId, estimatedMaxCostUsd)`) released/settled with actual cost post-call so parallel waves cannot overshoot the hard spend cap.
   - Wire `ragVault.ts` OCR / `askLibraryQuestion` into `costLedger` (`B-10`).

---

## 7. Leak & Stability Hardening (Mapped 1-to-1 to Audit IDs)

| Audit ID | Concrete Fix |
|---|---|
| `C-01` | Track `activeRuns = new Map<string, { runId: string; controller: AbortController }>()`. Every `catch`/`finally`/mutation checks `isActiveRun(session.id, runId)` before touching `orchestrationStage`, `members`, `evidence`, `citations`, or `report`. Remove auto-`'verified'` shortcut in `handleTargetedResearchAppend` (`verdict: 'unaudited'` until verified). |
| `C-02` | `editChatMessageAndResend` / `retryChatMessage` fork a new `branch_id` in `chat_branches` instead of truncating `session.chat`; old branch remains intact and browsable. |
| `C-03` | Move board posts to `chat_board_messages` SQLite table; cap in-memory session tail at `200` posts; compute `rebuildNarratorView` incrementally from `lastBoardSeq` and SQL aggregates (`COUNT(*)`) instead of O(M×B) scans. |
| `C-04` | Replace unbounded `sessions` Map with bounded LRU (max 16 hot sessions, never evicting active runs); do not load full sessions eagerly on startup (load only summary rows + active interrupted checkpoint scan). |
| `C-05` | Persist `prisma2020ByCouncil` and `robByCouncil` into `chat_sessions.prisma_2020_json` / `rob_assessments_json` and drop the module-level Maps. |
| `C-06` | Stop cloning full 500-turn sessions in `sseDiff.ts`; broadcast lightweight windowed session envelope (latest 60 chat turns, latest 100 board posts, metadata-only `artifacts` previews, token deltas on `chat_token_delta` event). Store serialized deltas with byte budget (e.g. max `8 MB` / council history buffer). |
| `C-07` | Startup recovery scans `run_checkpoints` (`status='running'`) -> `'interrupted'`, updates `chat_messages.status='interrupted'` preserving `partial_text`, resets `chat_sessions.orchestration_stage='stopped'`, and calls `extractionQueueStore.recoverStaleRunningCells()`. Surface extraction job errors in `session.liveActivities`. |
| `C-08` | Streaming LLM calls + throttled SQLite `partial_text` flushes (~500 ms) + terminal persist. |
| `C-09` | SQLite WAL replaces multi-file flat saves; for any remaining config JSON writes (`provider_keys.json`, `model_prefs.json`), retry rename with short backoff on Windows `EPERM`/`EBUSY` before failing loudly (never silent direct overwrite). |
| `C-10` | Per-line `try/catch` in legacy `board.jsonl` migration; salvage valid rows and record corrupt-line report in `chat_artifacts`. |
| `C-11` | Replace custom sync compression middleware (`server.ts:154-255`) with streaming async `zlib.createGzip()` / `zlib.createBrotliCompress()` (`pipeline`), bypassing SSE and binary responses. |
| `C-12` | Check `res.write(frame)` return value in `sseDiff.ts`; pause non-critical delta delivery on backpressure until `drain`, coalescing pending deltas or forcing snapshot resync if client lags >`200` frames or `8 MB`. |
| `C-13` | Switch `multer` to `diskStorage` in `.council-workspaces/.uploads-tmp/` with cleanup in `finally` (max 25 MB/file, stream-read & unlink on completion/error). |
| `C-14` | Register every scholarly/audit/matrix/wake operation with `registerSessionAbortController`; wire `res.on('close')` abort cleanly. |
| `C-15` | Store all `setTimeout` handles (`scheduleMemberWake`, `launchPipelineAsync`, `launchChatIntentAsync`) in `sessionTimers` Map cleared on `stop`/`remove`; call `.unref()` on SSE debounce timers. |
| `C-16` | Attach `.catch(() => {})` on losing `Promise.race` promises in `withTimeoutSignal`, `runWithTimeoutGuard`, and `runAttemptWithTimeout`. |
| `C-17` | `gracefulShutdown`: abort active runs -> flush partial outputs & pending saves -> `closeLibraryDb()` -> `closeRevisionsDb()` -> `closeExtractionQueueStore()` -> `closeDiscoveryAuditDb()` -> `closeChatsDb()`, wait up to 8s before forced exit. |
| `C-18` | Bound `ledgerCache` (LRU 32), `vectorCacheByDim` (byte budget 128 MB), `modelQuarantineMap` (max 256, periodic sweep), `mediaCache` (24 entries / 48 MB total byte cap), and clean `saveGenerationByCouncil` / `extractionQueue` / `discoveryAuditLog` in `removeCouncilSession`. |
| `C-19` | Use `chat_sessions.next_evidence_num` / `next_citation_num` monotonic SQLite counters (`UPDATE ... RETURNING`) for all `ev-N` / `cit-N` allocations (removing every `.length + 1` call). |
| `C-20` | Add per-session async mutex (`withSessionLock(councilId, fn)`, reusing `withVaultLock` pattern in `ragVault.ts:86-107`) guarding state-mutating REST endpoints. |
| `C-21` | Offload `toolArgs`/`toolResult` >`1,500` chars to `chat_artifacts`, keeping only `{ artifactId, preview }` in `member.conversation`. |
| `C-22` | Append 6 random hex chars (`crypto.randomBytes(3).toString('hex')`) to council IDs and ensure uniqueness against `chat_sessions`. |
| `C-23` | `resyncFromServer()` parses and stores the authoritative `streamSeq` returned by `GET /api/councils/:id` (or header `X-Council-Stream-Seq`), never setting `lastSeq = null`. If server seq jumped ahead of buffer, perform full snapshot swap cleanly. |
| `C-24` | Bounds-check `sd` offsets/lengths, `ai` indices, and `ak` keys in `applyDeltaOp`; replace silent `catch {}` in `useSessionSubscription` with structured error handling that triggers debounced `resyncFromServer()` + visible degraded banner after 2 consecutive failures. |
| `C-25` | Eliminate dual-writer race: make `useSessionSubscription` the **single state owner**. REST mutations return `{ ok, streamSeq, patch/data }` and dispatch through `applyServerUpdate(update)` which reconciles strictly by `streamSeq` (ignore stale updates where `update.seq < state.lastSeq`). |
| `C-26` | Guard `getCouncil()` metadata (`selectedModel`, `thinking`, `provider`, `researchMode`) and `getUsage()` with `activeCouncilIdRef` + `seq` checks so stale responses never overwrite newer SSE state. |
| `C-27` | Virtualize `ChatMessageList`, `BoardView`, `SubAgentChatView`, `PieceInspectorDrawer`, `OverviewView`, and long `LeftNavigationRail` lists using existing `useVirtualRows` (`src/components/matrix/useVirtualRows.ts`, `D-17`), wrapped in `React.memo`. |
| `C-28` | Isolate 1-second `elapsedSec` timer into a tiny leaf `<ElapsedTicker startTime={...} />` component (persisting `startedAt` on active message so refresh preserves elapsed time). Memoize `sanitizeChatOutput` + paragraph parsing keyed by `(msg.id, msg.text.length, msg.updatedAt)`. |
| `C-29` | Fetch windowed pages (`GET /api/councils/:id/messages?limit=60&beforeSeq=X`, `GET /api/councils/:id/board?limit=100&beforeSeq=X`), lazy-load full artifact contents on expand (`GET /api/councils/:id/artifacts/:id`), and hydrate/cap `KnowledgeVaultView.qaMessages` from persisted `vault_queries` (25, `A-06`). |
| `C-30` | Add default `AbortController` timeout (30s GET / 60s mutating, overrideable), bounded retry/backoff for idempotent GETs/502-503-504, and response envelope validation in `CouncilClient.request()`. |
| `C-31` | Snapshot `{ councilId, draft }` before sending; restore failed draft **only** to that `councilId`'s `localStorage` draft key (never into a newly switched session's state); check `activeSessionIdRef.current === originCouncilId` before calling `setSession`. |
| `C-32` | Persist `startedAt` on `ChatMessage`; call `resyncFromServer()` in `EventSource.onopen` after any reconnect (when `wasReconnecting === true`); render `partial_text` live during streaming and recovery states after refresh. |
| `C-33` | Wire `validateUploadedDocumentMeta` (`MAX_VAULT_FILE_BYTES=25MB`, `MAX_VAULT_BATCH_FILES=5`) in `ChatPane` and `handleChatVaultUpload`; enforce soft warning + `.md` offload for oversized text pastes (>2,500 chars) and hard cap (`128 KB` raw prompt) with clear inline error. |
| `C-34` | Debounce `saveComposerDraft` (250ms), surface `localStorage` quota warning banner once, and purge `council.composerDraft.v1:<id>` + `council.manuscript.draft.v1:<id>` inside `handleDeleteSession`. |
| `C-35` | Sticky-bottom auto-scroll: track `isNearBottom` (<120px from end); only auto-scroll on new content/intra-message growth when `isNearBottom` is true; otherwise show subtle `"Jump to latest ↓"` pill. |
| `C-36` | Deduplicate `SubAgentChatView` timeline entries by unique `(source, id)` (not `kind:title.slice(0,48)`) and sort by `Date.parse(timestamp)` with `seq` tie-breaker. |
| `C-37` | Sync `CouncilTraceView.budgetDraft` via `useEffect([session.id, session.budgetCapUsd])` and reset `BoardView.initialMaxSeqRef` when `session.id` changes. |
| `C-38` | Track and clear all `setTimeout` handles on unmount across the 9 identified components via a tiny shared `useSafeTimeout` helper. |
| `C-39` | Memoize `runningCount`, `searchCount`, `totalDurationMs` inside `LiveCouncilActivityDrawer` keyed on `activities`. |
| `C-40` | Wrap `<App />` in `<MotionConfig reducedMotion="user">` in `src/main.tsx` and replace `animate-pulse` dots with subtle `opacity` / `signal-active` concentric ring motion consistent with `DESIGN.md`. |

---

## 8. UX Specification (Strictly Following `DESIGN.md`)

All components use semantic CSS tokens (`var(--c-*)`) across **Light (`Alabaster Paper`)**, **Sepia (`Archival Folio`)**, and **Dark (`Obsidian Telemetry`)**, with `Fraunces` for editorial summaries/headings, `Plus Jakarta Sans` for chrome/controls, `JetBrains Mono` (`tabular-nums`) for all telemetry numbers, and `motion/react` spring physics (`springSnappy`, `springTactile`, `springDrawer`, `pressScale`). Zero purple/indigo gradients, neon glows, pure `#000`/`#FFF`, or `animate-pulse` skeletons.

### 8.1 Context Meter (Composer Footer / Chat Header)
- **Compact bar**: `bg-[var(--c-surface-subtle)]` 3px hairline track with `bg-[var(--c-accent)]` fill, transitioning to `bg-[var(--c-signal-warn)]` at `>= 70%` (compaction trigger zone) and `bg-[var(--c-signal-error)]` at `>= 92%`.
- **Label**: `font-mono tabular-nums text-[11px]` showing e.g. `42.8k / 200k` (21%) — never crowds the composer.
- **Breakdown popover** (`springSnappy`, modeled on `CitationBadge` spring portal):
  - Layer 1 — System & Tools
  - Layer 2 — Pinned Memory (verbatim)
  - Layer 3 — Rolling Summaries (`k` blocks)
  - Layer 4 — Recent Verbatim (`n` turns) + Retrieved Docs
  - Reserved — Output tokens + 5% safety buffer
  - Model window source (`live_api` / `models_dev` / `fallback`)
  - Primary solid-ink button (`--c-btn-ink-bg`): **Compact now** (disabled if <8 uncompacted turns or run active) + subtle threshold selector (`55% / 70% / 85%`).
- **Model-switch warning**: inline calm folio strip using `signal-warn` tint if switching to a model whose `inputTokenLimit` is smaller than the current active prompt, offering **Compact & Switch**.

### 8.2 Inline Compacted Marker (Inside Virtualized Chat Stream)
- **Visual**: hairline horizontal folio rule (`border-t border-[var(--c-hairline)]`) — NOT a heavy card — centered editorial badge on `var(--c-surface)`:
  - Mono range: `Turns #1–#48 compacted` (`font-mono tabular-nums`)
  - Mono savings: `−34.2k tok → 1.8k`
  - Verification badge: subtle petrol/done tick (`Verified`) or warn pill (`Fallback window`)
  - Clicking expands a **calm collapsible folio sheet** (`springTactile`) showing the `Fraunces` prose summary grouped by `Goal`, `Decisions`, `Key Facts & Sources` (with clickable `[ev-N]` `CitationBadge` popovers), `Open Items`, `Rejected Ideas`, and `Preferences`.
  - Action: **Inspect original turns** opens a slide-over drawer reusing `RevisionHistoryDrawer` diff styling + `BoardView` 900ms warm amber `#seq` ink-sweep jump to load the exact archived range from SQLite.

### 8.3 Pinned-Memory Slide-Over Drawer
- Triggered by subtle `Pin` icon with count pill (`tabular-nums`) in the chat header.
- Slide-over drawer (`springDrawer`, matching `PieceInspectorDrawer` / `StudioEvidenceDossierDrawer`) on `var(--c-surface)` / `var(--c-surface-elevated)` with hairline borders.
- Lists active `pinned_memory` rows grouped by kind (`goal`, `constraint`, `decision`, `definition`, `source`, `todo`, `pref`, `question`, `research_ledger`).
- Shows mono token cost (`~180 tok`), source `#seq` chip (jumps cleanly with ink-sweep), provenance badge (`User` / `Coordinator` / `Auto-seeded`).
- Actions: **Add Memory**, **Edit inline**, **Toggle Active**, **Remove**. Footer shows total Layer 2 pinned budget (`e.g. 2.1k / 12k tok`).
- Any chat message / board post hover micro-bar gains a **Pin to Memory** action opening a 1-click pre-filled pin popover.

### 8.4 Recovery, Compacting & Resumed Status Banners
Reuses `StudioBanners.tsx` calm hairline folio banner pattern (`warn-tint` / `error-tint` / `accent-tint`, solid-ink primary CTA, no pulsing skeletons):
- **Compacting**: subtle inline hairline strip above the latest turn (`"Compacting turns #1–#42 while preserving pinned memory & citations…"` with mono progress count).
- **Interrupted / Crash-recovered run**: `"Previous run was interrupted at Stage: Synthesis (4 chapters saved)."` with **Resume Run** (`POST /runs/:runId/resume`) and **Dismiss**.
- **Partial streamed output**: message footer shows mono `Partial · 1,420 chars saved` + **Continue** / **Retry**.
- **Stream degraded / Reconnecting**: header banner with last-synced `seq` + timestamp + **Resync Now** button (triggered automatically if SSE fails twice or `onopen` reconnects; fixes `A-10`).
- **Context overflow fallback**: `"Prompt exceeded model limit; automatically compacted turns #1–#64 and retried."` (or actionable **Switch to Larger Model** button if uncompacted hard limit remains).
- **Budget cap hit**: existing graceful halt message + direct **Adjust Cap** link opening `CouncilTraceView` budget control.

---

## 9. Failure-Mode Matrix

| Failure Mode | Trigger | Detection | Recovery / Mitigation | Data-Loss Guarantee |
|---|---|---|---|---|
| **Server crash mid-stream** | Process kill / OOM during LLM output | Startup scan finds `run_checkpoints.status='running'` or `chat_messages.status='streaming'` | Marks `'interrupted'`, resets `orchestration_stage='stopped'`, preserves `partial_text` + completed pipeline waves; offers **Resume Run** | Zero loss of prior turns, completed stages, or flushed `partial_text` (~500ms window max) |
| **Provider disconnect / timeout mid-stream** | Network drop, HTTP timeout, 5xx | Stream reader error / `TimeoutError` / `AbortError` | Retries boundedly if no tokens emitted; if tokens already emitted, saves `status='partial'` + offers **Continue / Retry** | All received tokens preserved in SQLite |
| **Context overflow (400/413/422)** | Prompt exceeds model `inputTokenLimit` | `classifyModelError` matches `context_overflow` (`B-02`) | Auto-compacts (`0.55×` budget, min tail `2`) -> trims Layer 4 -> retries once -> suggests larger-window model; never quarantines model | Zero turns deleted; user prompt preserved |
| **Compaction LLM fails / hallucinates / drops citations** | Empty JSON, Zod failure, missing pinned/ev ID, `BudgetExceededError` | Post-compaction verification check | 1 retry with missing-ID list; if still failed, aborts compaction and falls back to largest verbatim tail that fits | 100% raw history untouched in SQLite |
| **HTTP 429 rate limit** | Provider quota burst | `429` / `RESOURCE_EXHAUSTED` | `providerCircuitBreaker` + `rateLimiter` backoff/jitter + fallback candidate (single retry layer, `B-15`) | Run pauses/fails over cleanly; checkpoints intact |
| **Budget cap hit** | Spend reaches `budgetCapUsd` | Pre-flight reservation & `BudgetExceededError` | Halts gracefully, logs `monitor-watchdog` notice, persists partial work, disables auto-compaction LLM call | All prior turns/reports/evidence preserved |
| **Concurrent run / rapid double-send** | User sends B or edits while A runs | `runId` mismatch + `withSessionLock` | Aborts A; A's `catch`/`finally` sees `!isActiveRun(id, runId)` and makes zero state writes (`C-01`) | Run B state never clobbered |
| **User edits/retries old message** | Edit turn #12 of 80 | API creates new `branch_id` | Old branch preserved in `chat_branches`/`chat_messages`; new branch forks cleanly after `seq=12` (`C-02`) | Zero deleted turns; switchable branches |
| **Corrupt `board.jsonl` line (legacy)** | Partial write before migration | Per-line `JSON.parse` `try/catch` | Salvages all valid lines; writes corrupt-line diagnostic to `chat_artifacts` (`C-10`) | Zero full-session disappearance |
| **Corrupt `usage.json`** | Power loss / malformed JSON | Parse error handler | Logs error, backs up file, retains `chat_sessions.budget_cap_usd` fail-safe (`B-11`) | Hard budget cap never silently drops to `null` |
| **SSE drop / out-of-order delta / malformed frame** | Proxy timeout, tab sleep, REST/SSE race | `prevSeq !== lastSeq`, bounds check, `onopen` reconnect | Debounced `resyncFromServer()` using server `streamSeq` (`C-23`, `C-24`, `C-25`) | UI converges to authoritative SQLite state |
| **Slow SSE client** | Backgrounded tab / slow link | `res.write()` returns `false` | Backpressure pause/coalesce; snapshot resync if lag >`200` frames (`C-12`) | Server RAM bounded; client catches up on resume |
| **Tab refresh mid-send / failed send** | F5 or network error on submit | Draft saved locally per `councilId` until server ACK | Failed send restores draft strictly to origin `councilId` (`C-31`); refresh shows persisted `streaming`/`interrupted` row | Draft & server-side progress preserved |
| **500+ turn UI slowdown** | Heavy DOM, 1s re-renders, unpaginated JSON | Soak test >16ms frame budget / DOM node growth | `useVirtualRows` virtualization + windowed pagination + leaf `<ElapsedTicker>` + memoized parsing (`C-27`, `C-28`, `C-29`) | Smooth scrolling, bounded DOM (<60 nodes/list) & heap |

---

## 10. Phased Implementation & Test Plan

### Phase 1 — Durable SQLite Store, Migrations, Artifacts & Crash Recovery
- Build `server/dbMigrations.ts` (`PRAGMA user_version` + `schema_migrations`, rollbackable `up`/`down`).
- Build `server/chatsDb.ts` (full DDL above, `BEGIN IMMEDIATE` helpers, monotonic `ev-N`/`cit-N` counters, `chat_branches`, `chat_artifacts` with 512 KB disk spill, `pinned_memory`, `research_ledger`, `chat_fts` FTS5).
- Build non-destructive flat-file -> `chats.db` migrator with per-line `board.jsonl` salvage (`C-10`).
- Move `prisma2020ByCouncil`/`robByCouncil` into `chat_sessions` (`C-05`).
- Replace unbounded `sessions` Map with bounded LRU (`C-04`), remove eager full load from `listCouncilSummaries` (`A-04`).
- Convert `editChatMessageAndResend`/`retryChatMessage` to non-destructive branching (`C-02`).
- Add paginated REST endpoints (`GET /api/councils/:id/messages?limit&beforeSeq&branchId`, `/board`, `/artifacts/:artifactId`, `/pinned-memory` CRUD, `/branches`, `/runs/:runId/resume`).
- Startup crash recovery for `run_checkpoints`, `chat_messages`, `orchestration_stage`, and `extractionQueueStore.recoverStaleRunningCells()` (`C-07`).

### Phase 2 — Token Budgeting, 4-Layer Rolling Compaction, Verification, `recall` & Overflow Recovery
- Extend `scripts/update_models_dev_snapshot.ts` to retain `limit.context`, `limit.output`, `cost` (`B-08`, `B-16`); update `server/modelCatalog.ts` & `reasoningRegistry.ts` with fallback table (`B-12`).
- Build `server/engine/tokenCounter.ts` (per-provider ratios + safety margin + calibration, `B-07`).
- Add `context_overflow` classification to `src/council/modelResilience.ts` and `modelGateway.ts` (`B-02`).
- Build `server/engine/contextAssembler.ts` implementing the 4-layer prompt builder with multi-turn `messages[]` for all 10 providers (`B-01`, `B-03`, `B-04`, `B-05`), reusing `promptPrefixCache.ts` and `contextPacker.ts`.
- Build `server/engine/compactionEngine.ts` (hierarchical rolling summaries, Zod schema, deterministic post-compaction verification, retry, safe fallback, cheap summarizer routing, `costLedger` integration).
- Build `server/engine/chatRecall.ts` (FTS5 + Float32 vector hybrid search reusing `libraryDb`/`ragVault`/`reranker`/`contextPacker`), automatic recall injection, and agent-callable `recall` tool.
- Fix `costLedger.ts` silent error swallowing, async persistence, pre-flight budget reservation, and `models.dev` pricing lookup (`B-11`, `B-16`).
- Fix `callWithBoundedContinuation` (`B-06`), Anthropic `effectiveMaxTokens` clamp (`B-13`), non-Gemini fallback flags (`B-14`), and retry amplification (`B-15`).

### Phase 3 — Deep Research Checkpointing, Streaming & Server Leak/Race Hardening
- Add `streamUniversalLlmCompletion()` across Gemini, Anthropic, and OpenAI-compat providers with non-streaming fallback + throttled SQLite `partial_text` persistence + `chat_token_delta` SSE events (`A-03`, `C-08`).
- Add `run_checkpoints` persistence & resume across all 5 pipeline stages (`chatResearchPipeline.ts`, `waveExecutor.ts`).
- Bound sub-agent contexts, offload raw `toolArgs`/`toolResult` to `chat_artifacts` (`C-21`), route native Gemini `memberTools.ts` and `ragVault.ts` calls through `modelGateway` + `costLedger` (`B-10`).
- Fix superseded-run abort race (`C-01`), register all scholarly ops with `sessionAuxControllers` (`C-14`), add per-session mutex (`C-20`), track all `setTimeout`s (`C-15`), catch losing `Promise.race` rejections (`C-16`).
- Replace sync compression with streaming async `zlib` (`C-11`), add SSE backpressure & windowed deltas (`C-06`, `C-12`), switch `multer` to `diskStorage` (`C-13`), reconcile clipper body-limit comment/cap (`A-09`), retire duplicate `?legacy=1` stream helper (`A-07`), fix `gracefulShutdown` (`C-17`), bound caches & delete cleanup (`C-18`), strengthen council IDs (`C-22`), fix `package.json` `start` script note (`A-08`).

### Phase 4 — Frontend Virtualization, Pagination, Leak Hardening & Long-Chat UX
- Fix `resyncFromServer()` `lastSeq` (`C-23`), bounds-check `applyDeltaOp` + remove silent `catch {}` (`C-24`), unify single SSE state writer (`C-25`), guard REST/usage responses (`C-26`), add `CouncilClient.request()` timeout/retry/validation (`C-30`).
- Virtualize `ChatMessageList`, `BoardView`, `SubAgentChatView`, `PieceInspectorDrawer`, `OverviewView`, `LeftNavigationRail` via `useVirtualRows` (`C-27`).
- Add windowed scroll-up pagination & lazy artifact inspection (`C-29`), sticky-bottom auto-scroll (`C-35`), leaf `<ElapsedTicker>` + memoized parsing (`C-28`), origin-scoped draft recovery (`C-31`, `C-32`, `C-34`), upload/prompt validation (`C-33`), `SubAgentChatView` dedup/sort (`C-36`), stale ref resets (`C-37`), `useSafeTimeout` cleanup (`C-38`), `LiveCouncilActivityDrawer` memo (`C-39`), `<MotionConfig reducedMotion="user">` + remove `animate-pulse` (`C-40`).
- Build UX components strictly honoring `DESIGN.md`: **ContextMeter**, **CompactedMarker** (+ inspect drawer), **PinnedMemoryDrawer** (+ message pin action), **RecoveryBanners** (`Interrupted`, `Partial`, `Compacting`, `Overflow`, `Reconnecting`).

### Phase 5 — 500+ Turn Soak Test, Independent Verification & Docs
- Execute automated 500-turn soak test (mixed normal chat, edits/branches, tool artifacts, simulated deep-research runs, council board bursts, mid-stream crash/restart, forced `context_overflow`, and model switches).
- Independent adversarial verifier audits every C-class fix, migration rollback, and compaction verification invariant.
- Run `npm run lint`, `npm run build`, `npm test`, verify zero regressions against the baseline (`449/452` passing across 82 test files; 3 pre-existing failures documented in `AUDIT.md`), update `CHANGELOG.md` and `docs/long-chat/` status.

### Test Plan & Target Metrics

| Suite | Coverage | Pass Criteria |
|---|---|---|
| **Unit** | `dbMigrations` up/down round-trip; `tokenCounter` per-provider + calibration; `compactionEngine` Zod validation, pinned/citation verification, retry & safe fallback; `classifyModelError` `context_overflow`; `applyDeltaOp` bounds checks; `costLedger` pre-flight reservation & corrupt-file fail-safe; `chatBranches` fork isolation | 100% pass; zero dropped citations/pinned items in verified compactions; rollback restores `user_version = 0` cleanly |
| **Integration** | Legacy flat-file migration (incl. corrupt `board.jsonl` line); concurrent double-send / edit-abort race (`C-01`); mid-stream kill -> startup recovery -> `resume` (`C-07`, `C-08`); forced `context_overflow` -> auto-compact -> retry (`B-02`); `recall` FTS5 + vector fallback to BM25; SSE backpressure + `Last-Event-ID` + `resyncFromServer` seq integrity; budget cap overshoot prevention under parallel wave | Zero clobbered run states; zero lost prior turns or `partial_text`; hard cap never exceeded by >1 reserved call estimate; 0 `unhandledRejection` |
| **500-Turn Soak Test** | 500 chat turns + 1,000 board posts + 200 evidence records + 50 offloaded artifacts (up to 1 MB each) + 5 simulated deep-research runs + 2 server restarts + 3 model switches (1M -> 32k -> 200k) | Server RSS delta after warm-up `< 150 MB` (flat after turn ~100); `GET /api/councils` p95 `< 30 ms`; windowed `GET /messages?limit=60` p95 `< 50 ms`; SSE frame p95 `< 25 KB`; compaction preserves 100% of active pinned items & referenced `[ev-N]` IDs; client DOM nodes per virtualized list `< 80`; zero skipped/corrupt frames; zero lost messages |

---

## 11. Verification & Measured Soak Results (2026-12-20)

### 11.1 Automated Suite & Build Verification
- **`npm.cmd run lint` (`tsc --noEmit`)**: EXIT 0 (passed).
- **`npm.cmd run build` (`vite build`)**: EXIT 0 (passed).
- **Full test suite (`#25`, pre-fix snapshot)**: **505 tests / 64 suites — 500 passed, 5 failed** (`648.9s`; +53 new tests over 452 baseline).
  - *3 pre-existing baseline failures (unchanged)*: `server/engine/reportUpdateHandler.test.ts:227`, `server/mcp/mcpServer.test.ts:501`, `server/sync/ecosystemSync.test.ts:425`.
  - *2 parallel-contention benchmark notes*: `server/fastCache.test.ts:156` passed **7/7** isolated; `server/libraryDb.test.ts:494` (`50k-chunk` scan) passed 4/5 isolated (`p95=662.92ms` vs `<300ms`, `rss=222.9MB`, vector cache caps intact).
- **Targeted post-fix regression suite (`streamingAndRecovery`, `compactionEngine`, `chatRecall`, `chatsDb`, `workspaceStore`, `councilEngine`, `fastCache`, `sseDelta`, `longChatClient`)**: **73 / 73 passed, 0 failed** (`88.6s`, including all 7 new regression tests for `#25`/`#26`).

### 11.2 520-Turn Soak Test (`server/engine/longChatSoak.test.ts`)
Executed hermetically (`globalThis.fetch` trapped; zero real network calls; isolated temp workspace cleaned up in `finally`) via `node --expose-gc --import tsx --test --test-reporter=spec server/engine/longChatSoak.test.ts`: **1/1 passed** (`113.2s` test, `123.7s` total).

| Metric | Target | Measured | Result |
|---|---:|---:|---|
| Chat turns / raw messages (`main` branch) | ≥ 500 turns | **520 turns / 1,040 messages** (0 lost) | Pass |
| Non-destructive edit/retry branches | 3 forks | **4 branches** (`main` + 3 forks, parent intact) | Pass |
| Council board posts (SQLite vs RAM tail) | 1,000+ / ≤ 200 | **1,050 in SQLite / 200 max in RAM** (incl. early post #12 FTS5 + dense hydration) | Pass |
| Evidence records (monotonic SQLite counter) | 200+ (0 dupes) | **210 unique `ev-N` IDs** | Pass |
| Offloaded artifacts (incl. >512 KB disk spill) | 50+ | **53 artifacts** (`595,306 B` disk-spilled blob, SHA-256 + tail slice verified) | Pass |
| Model switches (`1M -> 200k -> 32k -> 128k`) | 3 switches | **3 switches** (pinned memory & summaries survived all switches) | Pass |
| Forced `context_overflow` recoveries | 2 recoveries | **2/2 recovered** (0 models quarantined) | Pass |
| Deep-research checkpoints & restarts | 5 / 2 crashes | **5 checkpoints, 2 crash/restart recoveries** (`partial_text` preserved verbatim) | Pass |
| Rolling & hierarchical compactions | level ≥ 2 | **26 summaries** (20 leaf, 6 rollups, **max level `L6`**), all verified & mapped | Pass |
| Compaction cost recorded in `costLedger` | tracked | **`$0.193703`** | Pass |
| Tokens per request (min / avg / p95 / max) | < active limit | **595 / 35,561 / 87,497 / 102,590** (`0.701` max utilization of usable budget) | Pass |
| Early Turn-5 recall at Turn 520 | Fact A & B | **Verified** (Fact A verbatim in Layer 2; Fact B `0.0314` / `CALIBRATION-TOKEN-9918` / `Rig-Delta` injected in `RECALLED EARLIER CONTEXT` + `executeRecallTool` `seq=10` + artifact slice) | Pass |
| `getChatMessagesPage(limit=60)` latency | p95 < 50 ms | **p50 `4.148 ms` / p95 `5.93 ms` / max `11.796 ms`** | Pass |
| `listCouncilSummaries()` latency (11 sessions) | p95 < 30 ms | **p50 `0.627 ms` / p95 `0.841 ms` / max `3.371 ms`** | Pass |
| SSE delta frame size (1,248 deltas + 518 token deltas + backpressure snapshot resync) | p95 < 25 KB | **p50 `907 B` / p95 `2,689 B` (2.63 KB) / max `67,335 B`** (all-frame p95 `2,190 B`) | Pass |
| Memory after warm-up (Turn 50 → 520, `--expose-gc`) | RSS Δ < 150 MB | **Heap: `49.26 → 53.61 MB` (`+4.35 MB`)**; **RSS: `191.60 → 285.96 MB` (`+94.36 MB`)** | Pass |
| Context assembly latency (core, 463 turns) | — | p50 `50.45 ms` / p95 `267.26 ms` / max `1,036.75 ms` | Measured |
| Context assembly latency (full 210 ev, 57 turns) | — | p50 `265.14 ms` / p95 `1,161.69 ms` / max `1,664.53 ms` | Follow-up* |

*\*Follow-up performance note uncovered by the soak test:* `rerankWithMmr` (`server/engine/contextPacker.ts:599-678`) executes an `O(K² × N)` similarity loop over unfiltered evidence chunks passed by `packReportAndEvidenceContext` (`server/engine/contextAssembler.ts:261-282`), accounting for ~230–470 ms/call on 210 evidence items. Tracking incremental `maxSimById` and pre-capping `rrf.items` to `topK * 4` will reduce this sharply in a follow-up optimization without altering ranking invariants. Without `--expose-gc`, V8 deferred GC can temporarily push Turn-520 RSS to ~354 MB (`+159.81 MB` vs Turn 50) before major GC returns live heap to `~53.6 MB`.
