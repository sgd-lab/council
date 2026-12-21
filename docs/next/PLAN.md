# Council Next-Phase Implementation Plan (Workstreams 1–12)

> Execution blueprint derived directly from [AUDIT.md](./AUDIT.md), designed so multiple implementation workers can ship **Critical items (WS1–WS5) first**, then **Trust, Ecosystem, Portability & Polish (WS6–WS12)** with **zero duplicate subsystems**, **conflict-free SQLite migrations**, **rollback safety**, and full compliance with [DESIGN.md](../../DESIGN.md).

---

## 1. Execution Order & Dependency Rationale

### Why not naive `1 → 2 → 3 → 4 → 5`?
All five Critical workstreams (**WS1–WS5**) share `server/engine/modelGateway.ts` and `server/chatsDb.ts`. Starting with **WS1** (eval harness) or **WS2** (step traces) *before* **WS3** (provider reliability) and **WS4** (cost/quality routing + `subAgentAllocator` fix) would require retrofitting metrics, error classes, breaker states, fallback metadata, and cache-bypass flags twice.

Instead, we execute a short **Phase 0 (Baseline Green)** followed by **Critical Workstreams (WS3 → WS4 → WS2 → WS1 → WS5)**, then **Remaining Workstreams (WS7 → WS6 → WS9 → WS11 → WS10 → WS8 → WS12)**:

```mermaid
flowchart LR
  P0["Phase 0: Fix 3 Baseline Test Failures"] --> WS3["1. WS3: Provider Reliability"]
  WS3 --> WS4["2. WS4: Cost & Quality Routing"]
  WS4 --> WS2["3. WS2: Resumable & Observable Runs"]
  WS2 --> WS1["4. WS1: Eval & Regression Harness"]
  WS3 --> WS5["5. WS5: Citation Graph & Alerts"]
  WS1 --> WS7["6. WS7: Air-Gap & Privacy Mode"]
  WS4 --> WS7
  WS7 --> WS6["7. WS6: MCP Server & Plugins"]
  WS1 --> WS9["8. WS9: Provenance & Trust UI"]
  WS2 --> WS11["9. WS11: Protocols & Reproducibility"]
  WS9 --> WS11
  WS7 --> WS11
  WS9 --> WS10["10. WS10: Comments, Diff & Share HTML"]
  WS7 --> WS8["11. WS8: Backup, Sync & Portability"]
  WS10 --> WS8
  WS11 --> WS8
  WS5 --> WS12["12. WS12: Perf, A11y & QoL"]
  WS6 --> WS12
  WS8 --> WS12
  WS10 --> WS12
```

| Order | Phase | Workstream | Why Here? (Exact Dependencies) |
|---:|---|---|---|
| **0** | Baseline Green | **3 Pre-Existing Test Fixes** | Fixes `reportUpdateHandler.ts:435`, `mcpServer.test.ts:501`, `overleafGitBridge.ts:709` so `npm test` hits **452/452 (100% green)** before any feature PR lands. |
| **1** | Critical (1–5) | **WS3 — Provider Reliability Layer** | Touches core transport (`modelGateway.ts`, `llmProviderClient.ts`, `providerCircuitBreaker.ts`, `streamingHelper.ts`). Establishes `chats.db` v2 `app_settings`, generalized breaker states, stream-stall watchdogs, fallback chains, Zod repair, and loud errors that WS4, WS2, WS1, and WS5 build on. |
| **2** | Critical (1–5) | **WS4 — Cost & Quality Routing** | Builds directly on WS3's `modelGateway.ts` and `app_settings`. Fixes `subAgentAllocator.ts:90-99` (all 10 providers), unifies `fast \| balanced \| max_rigor` presets, adds `POST /api/chat/estimate`, soft-cap downgrade prompt, and `cachePolicy` control consumed by WS1 & WS2. |
| **3** | Critical (1–5) | **WS2 — Resumable & Observable Runs** | Consumes WS3 breaker/retry/stall telemetry and WS4 routing/cost telemetry into `chats.db` v3 `run_step_traces`. Adds standalone STORM checkpointing, "re-run from stage X", replay, structured NDJSON logger, and enriched `/health` + Diagnostics page. |
| **4** | Critical (1–5) | **WS1 — Evaluation & Regression Harness** | Leverages WS3 reliability, WS4 cost caps + cache bypass, and WS2 step traces to run golden-set mock & live benchmarks, `npm run eval` (JSON + MD), baseline diffs + threshold failure, and `.github/workflows/` CI. *(Mock runner scaffolding may start in parallel with WS2 once WS4 merges.)* |
| **5** | Critical (1–5) | **WS5 — Citation Graph & Discovery** | Completes Critical 1–5. Largely orthogonal to `modelGateway.ts` (`academicSearch.ts`, `scoutStage.ts`, `prismaEngine.ts`, `library.db` v2, ReactFlow/ELK explorer). Reuses WS3 rate-limiter/loud errors and WS2 observability. *(May run in parallel with WS2/WS1.)* |
| **6** | Phase 2 (6–12) | **WS7 — Air-Gap & Privacy Mode** | Lands **before** WS6 MCP write/HTTP paths, WS8 backups, and WS11 protocol exports so every outbound or exported surface inherits persisted air-gap state, LAN allowlist, and pre-egress PII/secret scanning (`chats.db` v4). *(Note: WS5 alert scheduler checks `isAirGapEnabled()` from day one.)* |
| **7** | Phase 2 (6–12) | **WS6 — MCP Server & Plugin API** | Hardens `StdioFrameDecoder` (16 MB cap), switches `tools.ts` to `chats.db`-aware loading, adds `council_ask_library`/`council_run_research` (budget-capped via WS4 & air-gap aware via WS7)/`council_get_report`/`council_verify_claim`, optional Bearer HTTP/SSE transport, `docs/MCP.md`, and sandboxed folder plugins. |
| **8** | Phase 2 (6–12) | **WS9 — Claim-Level Provenance & Trust UI** | Adds sentence-level linkage, "Why do you believe this?" chain, contradicting-evidence UX, and `claim_reviews` (`chats.db` v5) fed back into synthesis/STORM; WS1 eval verifies no precision/recall regression. |
| **9** | Phase 2 (6–12) | **WS11 — Reproducibility & Research Protocol** | Depends on WS2 step traces, WS4 routing policy, WS7 secret/PII safety, and WS9 claim verdicts. Adds `research_protocols`/`protocol_runs` (`chats.db` v6), `.council.yaml`, `discoveryAuditLog` API/UI, "Re-run this protocol" + drift diff, and embeds protocol in exports. |
| **10** | Phase 2 (6–12) | **WS10 — Collaboration & Review Workflow** | Builds on WS9 provenance & WS11 protocols. Adds `report_comments` (`chats.db` v7), A-vs-B Myers/patience diff, and self-contained rendered shareable HTML + `@media print` provenance appendix. **Local multi-user explicitly out of scope** (see §4). |
| **11** | Phase 2 (6–12) | **WS8 — Backup, Sync & Portability** | Builds on WS7 key-exclusion/encryption, WS10 comments, and WS11 protocols. Adds `VACUUM INTO` full backup/restore + scheduler/retention (`chats.db` v8), `importCouncilPack()`, Obsidian/Overleaf UI, and Overleaf `.zip`. |
| **12** | Phase 2 (6–12) | **WS12 — Performance, Accessibility & QoL** | Final hardening across all shipped UI/data paths: 10k-doc profiler + `library.db` v3 quantization/pagination, `KnowledgeVaultView` virtualization, WCAG AA token fixes across Light/Sepia/Dark, focus traps + axe-core sweep, onboarding checklist, actionable errors, and "What's New". |

> **Parallelism rule for swarm workers:** Safe concurrent tracks once WS3+WS4 land: **WS5** alongside **WS2**, and later **WS6** alongside **WS9** (disjoint files if `chats.db` migration numbers below are strictly respected). **Never** assign two concurrent workers to `server/engine/modelGateway.ts`, `server/chatsDb.ts` migration arrays, or `src/index.css`.

---

## 2. Backward-Compatible SQLite Schema Migrations

Council uses `server/dbMigrations.ts` (`SchemaMigration`, `runMigrations`, `rollbackMigrations`, `schema_migrations`, `PRAGMA user_version`, SHA-256 checksums, `BEGIN IMMEDIATE` transactions).

### Migration Rules (Mandatory for Every Worker)
1. **Strictly additive & non-breaking:** Never drop or rename columns used by existing APIs, flat-file projections, or exports. New JSON fields on `CitationCheck` / `modelPolicy` / `session` stay optional so older snapshots load cleanly.
2. **Every `up()` has a verified `down()`:** Test `v(N-1) → vN → v(N-1)` preserving pre-existing rows, AND update `server/dbMigrations.test.ts:136-184` (currently asserting `user_version === 1`) to verify full `v0 → vMax → v0 → vMax` round-trip.
3. **Never leave version gaps or renumber merged versions:** Land migrations in ascending version order per database.
4. **Cascade deletes:** Every council-scoped table uses `REFERENCES chat_sessions(id) ON DELETE CASCADE` (or explicit deletion inside `removeCouncilSession`) so WS7 "wipe project" leaves zero orphans.
5. **Baseline wrapping for unmigrated DBs:** `library.db`, `revisions.db`, and `discovery-audit.db` currently use `CREATE TABLE IF NOT EXISTS` at `user_version = 0` without `schema_migrations`. Before adding `v2`, wrap their existing schema as **`v1`** (idempotent `CREATE TABLE IF NOT EXISTS` with safe no-op or guard-only `down()`) so existing user databases upgrade transparently with zero data loss.

### Conflict-Free Version Registry

#### A. `.council-workspaces/chats.db` (`CHATS_DB_MIGRATIONS` in `server/chatsDb.ts`)
| Ver | Migration Name | Owner | Changes (`up()`) | Rollback (`down()`) |
|---:|---|---|---|---|
| **v1** | `initial_chats_schema_v1` | *(existing)* | `chat_sessions`, `chat_branches`, `chat_messages`, `chat_board_messages`, `chat_artifacts`, `pinned_memory`, `compaction_summaries`, `run_checkpoints`, `research_ledger`, `chat_fts`, `chat_embeddings` | Drops all v1 tables |
| **v2** | `app_settings_v2` | **WS3** *(shared by WS3/4/6/7/8/10/11/12)* | `app_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)` — namespaced keys (`reliability.*`, `routing.*`, `cache.*`, `privacy.*`, `plugins.*`, `backup.*`, `ui.*`) | `DROP TABLE IF EXISTS app_settings` |
| **v3** | `run_step_traces_v3` | **WS2** | `run_step_traces (id PRIMARY KEY, run_id, council_id REFERENCES chat_sessions(id) ON DELETE CASCADE, stage, agent, step_index, model, fallback_from_model, provider, attempt, duration_ms, input_tokens, output_tokens, cost_usd, cache_hit, circuit_state, status, error_code, error_message, prompt_sha256, prompt_artifact_id, response_preview, created_at)` + indexes `(run_id, step_index)`, `(council_id, created_at DESC)`, `(created_at)` + `idx_run_checkpoints_council_kind ON run_checkpoints(council_id, kind, updated_at DESC)` | Drops `run_step_traces` and `idx_run_checkpoints_council_kind` |
| **v4** | `pii_audit_events_v4` | **WS7** | `pii_audit_events (id PRIMARY KEY, council_id, run_id, provider, mode CHECK('warn','redact','block'), rule_counts_json NOT NULL, total_matches INTEGER NOT NULL, overridden INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)` + index `(created_at DESC)` — **never stores raw PII/secrets** | `DROP TABLE IF EXISTS pii_audit_events` |
| **v5** | `claim_reviews_v5` | **WS9** | `claim_reviews (id PRIMARY KEY, council_id NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE, claim_id NOT NULL, sentence_hash, decision TEXT NOT NULL CHECK(decision IN ('approved','rejected','needs_edit')), note TEXT NOT NULL DEFAULT '', reviewer TEXT NOT NULL DEFAULT 'Local Reviewer', stale INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(council_id, claim_id))` + index `(council_id, updated_at DESC)` | `DROP TABLE IF EXISTS claim_reviews` |
| **v6** | `research_protocols_v6` | **WS11** | `research_protocols (id PRIMARY KEY, council_id REFERENCES chat_sessions(id) ON DELETE SET NULL, slug NOT NULL, version INTEGER NOT NULL DEFAULT 1, name TEXT NOT NULL, protocol_json TEXT NOT NULL, protocol_sha256 TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)` + `protocol_runs (id PRIMARY KEY, protocol_id NOT NULL REFERENCES research_protocols(id) ON DELETE CASCADE, council_id, run_id, parent_run_id, discovery_run_id, summary_json, created_at TEXT NOT NULL)` | Drops `protocol_runs`, then `research_protocols` |
| **v7** | `report_comments_v7` | **WS10** | `report_comments (id PRIMARY KEY, council_id NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE, revision_id TEXT, anchor_quote TEXT NOT NULL, anchor_prefix TEXT NOT NULL DEFAULT '', anchor_suffix TEXT NOT NULL DEFAULT '', range_start INTEGER, range_end INTEGER, kind TEXT NOT NULL CHECK(kind IN ('comment','suggestion')), proposed_text TEXT, body TEXT NOT NULL, author TEXT NOT NULL DEFAULT 'Local Reviewer', status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved','dismissed')), parent_id TEXT REFERENCES report_comments(id) ON DELETE CASCADE, orphaned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)` + index `(council_id, status, created_at)` | `DROP TABLE IF EXISTS report_comments` |
| **v8** | `sync_state_and_backup_runs_v8` | **WS8** | `sync_state (target TEXT PRIMARY KEY, config_json TEXT NOT NULL, last_status TEXT, last_error TEXT, last_run_at TEXT, updated_at TEXT NOT NULL)` + `backup_runs (id PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('manual','scheduled','pre_restore')), destination_path TEXT NOT NULL, byte_size INTEGER NOT NULL, encrypted INTEGER NOT NULL DEFAULT 0, include_keys INTEGER NOT NULL DEFAULT 0, sha256 TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('ok','failed','verified')), error_message TEXT, created_at TEXT NOT NULL)` | Drops `backup_runs`, then `sync_state` |

*(No `chats.db` migration needed for WS1 [file-based reports], WS4 [uses `app_settings` v2], WS5 [uses `library.db`], WS6 [disk manifests + `app_settings` v2], or WS12 [uses `library.db` + `localStorage`].)*

#### B. `library.db` (`server/libraryDb.ts` — adopt `dbMigrations.ts`)
| Ver | Migration Name | Owner | Changes (`up()`) | Rollback (`down()`) |
|---:|---|---|---|---|
| **v1** | `baseline_library_schema_v1` | **WS5** | Idempotent wrap of existing 11 tables + `document_chunks_fts` (no-op on live v0 DBs; records v1 in `schema_migrations`) | No-op safety guard on populated DB (or drop only when empty/test) |
| **v2** | `citation_graph_and_alerts_v2` | **WS5** | `citation_graph_cache (seed_key TEXT PRIMARY KEY, hops INTEGER NOT NULL, provider TEXT NOT NULL, graph_json TEXT NOT NULL, fetched_at TEXT NOT NULL, expires_at TEXT NOT NULL)` + `research_alerts (id PRIMARY KEY, name TEXT NOT NULL, query TEXT NOT NULL, providers_json TEXT NOT NULL, interval_minutes INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, seen_ids_json TEXT NOT NULL DEFAULT '[]', last_run_at TEXT, last_error TEXT, created_at TEXT NOT NULL)` + `alert_hits (id PRIMARY KEY, alert_id NOT NULL REFERENCES research_alerts(id) ON DELETE CASCADE, canonical_id TEXT NOT NULL, paper_json TEXT NOT NULL, imported_doc_id TEXT, dismissed INTEGER NOT NULL DEFAULT 0, discovered_at TEXT NOT NULL, UNIQUE(alert_id, canonical_id))` | Drops `alert_hits`, `research_alerts`, `citation_graph_cache` |
| **v3** | `vector_quantization_and_pagination_v3` | **WS12** | Optional `document_chunk_vectors_q8 (chunk_id TEXT PRIMARY KEY REFERENCES document_chunks(id) ON DELETE CASCADE, dim INTEGER NOT NULL, model TEXT NOT NULL, scale REAL NOT NULL, zero_point INTEGER NOT NULL, q8_blob BLOB NOT NULL)` + index `idx_documents_updated_id ON documents(updated_at DESC, id)` | Drops `document_chunk_vectors_q8` and `idx_documents_updated_id` |

#### C. `revisions.db` (`server/revisionsDb.ts`) & `discovery-audit.db` (`server/discoveryAuditLog.ts`)
- **`revisions.db` v1 (`baseline_revisions_schema_v1`, WS10):** Wraps existing `report_revisions` + index in `dbMigrations.ts`; zero column changes (comments live in `chats.db` v7 to share `chat_sessions` cascade delete).
- **`discovery-audit.db` v1 (`baseline_discovery_audit_schema_v1`, WS11):** Wraps existing `discovery_runs` & `discovery_query_log` in `dbMigrations.ts`; protocol records live in `chats.db` v6 and link via `discovery_run_id`.

---

## 3. Feature Flags & Settings Table

All persisted flags live in `app_settings` (`chats.db` v2) unless strictly environment/CLI startup flags. **Safe local-first defaults** are mandatory (opt-in for network watchers, writes, prompt capture, and key backups).

| Setting Key / Env Flag | WS | Default | Allowed Values / Type | Purpose & Security Posture |
|---|---|---|---|---|
| `COUNCIL_EVAL_MODE` | WS1 | `mock` | `mock \| live` | Forces deterministic mocked evals in PR CI; live runs require explicit opt-in |
| `COUNCIL_EVAL_MAX_USD` | WS1 | `1.00` | positive number | Hard spend ceiling for live `npm run eval` runs |
| `debug.traceRetentionDays` | WS2 | `14` | `1..90` | Prunes old `run_step_traces` rows to cap SQLite growth |
| `debug.captureRedactedPrompts` | WS2 | `false` | `boolean` | Opt-in capture of redacted prompt text (always stores `prompt_sha256`) |
| `reliability.streamStallTimeoutMs` | WS3 | `25000` | `5000..120000` | Inter-chunk idle watchdog before raising `StreamStallError` |
| `reliability.providerFallbackChain` | WS3 | `[]` | `string[]` | Ordered explicit fallback models (`primary → secondary → ollama:*`) |
| `reliability.structuredRepairMaxAttempts` | WS3 | `1` | `0..2` | Bounded Zod/JSON-Schema repair retries before failing loudly |
| `routing.preset` | WS4 | `balanced` | `fast \| balanced \| max_rigor` | Unified 3-tier mode replacing `fast\|deep` + unused session modes |
| `routing.taskOverrides` | WS4 | `{}` | map role → modelId | Explicit per-task overrides (`scout`, `extractor`, `author`, `auditor`, `chat`) |
| `routing.softCapRatio` | WS4 | `0.8` | `0.5..0.99` | Triggers proactive downgrade/raise/stop modal before 100% hard cap |
| `cache.policy` | WS4 | `deterministic` | `off \| deterministic \| auto` | Controls `llmResponseCache` eligibility and eval bypass |
| `discovery.citationGraphDefaultMaxHops` | WS5 | `1` | `1 \| 2 \| 3` | Fixes `scoutStage.ts` silent 2-hop vs `"1-hop"` mismatch |
| `discovery.researchAlertsEnabled` | WS5 | `false` | `boolean` | Opt-in local topic/query alert scheduler; auto-paused in air-gap mode |
| `COUNCIL_MCP_HTTP_ENABLED` | WS6 | `false` | `boolean` | Opt-in HTTP/SSE MCP mount on Express |
| `COUNCIL_MCP_TOKEN` | WS6 | unset | secret string | Timing-safe Bearer token required when HTTP/SSE MCP is enabled |
| `COUNCIL_MCP_ALLOW_RESEARCH` / `--allow-write` | WS6 | `false` | `boolean` | Read-only MCP default; gates `council_run_research` |
| `COUNCIL_MCP_MAX_BUDGET_USD` | WS6 | `0.50` | positive number | Mandatory spend cap for MCP-triggered research runs |
| `plugins.enabledMap` | WS6 | `{}` | `Record<slug, boolean>` | Opt-in enablement per disk-loaded plugin manifest (zero arbitrary code exec) |
| `COUNCIL_AIR_GAP` / `privacy.airGapEnabled` | WS7 | `false` | `boolean` | Persisted offline guard blocking all non-loopback/non-allowlisted egress |
| `privacy.allowedLocalOrigins` | WS7 | `[]` | `string[]` | Explicit LAN Ollama/LM Studio origins (validated/IP-pinned against DNS rebinding) |
| `COUNCIL_PII_MODE` / `privacy.piiMode` | WS7 | `warn` | `off \| warn \| redact \| block` | Pre-egress PII & secret scanner policy |
| `backup.scheduleEnabled` | WS8 | `false` | `boolean` | Opt-in automatic `VACUUM INTO` backups + retention pruning |
| `backup.includeKeysInBackup` | WS8 | `false` | `boolean` | Never exports `provider_keys.json` unless user explicitly opts in |
| `backup.destinationDir` | WS8 | unset | absolute path | Local backup target directory |
| `provenance.injectClaimReviewsIntoPrompts` | WS9 | `true` | `boolean` | Feeds Reviewer Mode decisions back into synthesis/remediation/STORM |
| `collab.localAuthorName` | WS10 | `'Local Reviewer'` | string | Attribution label on comments, suggestions, and reviews |
| `export.includeProvenanceAppendix` | WS10 | `true` | `boolean` | Adds provenance footnotes/appendix to shareable HTML & print/PDF |
| `export.includeCommentsSummary` | WS10 | `false` | `boolean` | Optional inclusion of comments in exported shareable HTML |
| `protocol.includeRedactedPrompts` | WS11 | `false` | `boolean` | Opt-in redacted prompts inside `audit/protocol.json` & `.council.yaml` |
| `perf.vectorQuantizationMode` | WS12 | `auto` | `off \| int8 \| auto` | Enables int8 scalar quantization + Float32 rescore above 128 MB cap |
| `ui.onboardingDismissed` | WS12 | `false` | `boolean` | Tracks dismissal of first-run checklist on `HomeLaunchpadView` |

---

## 4. Explicit Scope Decisions

- **Local multi-user in WS10 is OUT OF SCOPE (deferred past v0.x):**
  - Council is architected as a **single-user, loopback-first (`127.0.0.1`) research studio** with zero account tables, password auth, RBAC, session ACLs, or CRDT/OT concurrency locking (`server.ts:222-267` supports only an optional shared `COUNCIL_API_TOKEN`).
  - Adding multi-user auth, roles, and document locking would substantially expand the local attack surface and maintenance burden without helping single-user local researchers.
  - Collaborative review is delivered safely via **local author attribution** (`collab.localAuthorName`) on `report_comments`, `claim_reviews`, and checkpoints, plus **async exchange** through self-contained read-only shareable HTML, `.councilpack`, Obsidian Vault Sync, and Overleaf Git/ZIP.
- **No headless browser PDF dependency (WS10):** Reuse `window.print()` with calibrated `@media print` provenance appendix CSS instead of bundling Chromium/Playwright.
- **No arbitrary code execution in plugins (WS6):** Folder-based plugins are strictly **declarative + allowlisted-tool-only** (`skill.json` + `prompt.md`, validated by Zod, path-confined via `resolveSafeChildPath`). No `eval`, `vm`, or unsandboxed shell/JS hooks.
- **No silent downgrades or silent failures (WS3/WS4/WS12):** Soft-cap downgrades require explicit user choice; critical pipeline stages must never swallow non-budget errors silently.

---

## 5. UI & `DESIGN.md` Contract (Mandatory for Every New View)

Every new panel, drawer, modal, badge, or page added across WS1–WS12 **MUST** satisfy [DESIGN.md](../../DESIGN.md):
1. **Four explicit UI states:** Every async view/panel (`DiagnosticsView`, `RunTimelineDrawer`, `CitationGraphView`, `PrivacySettingsPanel`, `BackupSyncPanel`, `PluginsPanel`, `ProtocolPanel`, `CommentsThread`, `OnboardingChecklist`, `WhatsNewModal`) must implement distinct:
   - **Loading:** calm editorial skeleton/bar (static tone shift or subtle hairline shimmer — **zero `animate-pulse`** blobs).
   - **Empty:** tactile empty state with concise explanation + 1 clear primary action (e.g., `"Import papers to map citations"`).
   - **Error:** structured actionable card `{ code, message, fixLabel, fixAction }` (per WS12).
   - **Success / Populated:** crisp typographic hierarchy with confirmation toast/inline feedback on mutations.
2. **Semantic tokens only (`var(--c-*)`):** Zero hardcoded hexes inside components or chart/graph engines; verify visual fidelity across **Light (`Alabaster Paper`)**, **Sepia (`Archival Folio`)**, and **Dark (`Obsidian Telemetry`)** (including corrected WCAG AA contrast tokens from WS12).
3. **Typography & telemetry:** `Fraunces` for editorial titles/prose, `Plus Jakarta Sans` for instrument chrome, `JetBrains Mono` with **`tabular-nums`** for all costs (`$0.042`), token counts, latencies (`ms`), `#seq`, versions, percentages, and SHA-256 prefixes.
4. **Anti-slop ban:** Zero `animate-pulse`, zero purple/indigo/pink gradients, zero glowing neon/glassmorphism, zero pill-badge confetti.
5. **Motion & accessibility:** Use `motion/react` honoring `<MotionConfig reducedMotion="user">`, shared-element `layoutId` tab transitions (`spring-snappy`), focus traps + return focus on every modal/drawer, semantic `<button>` elements (no clickable `<div>`), and `aria-live="polite"` status updates.

---

## 6. Per-Workstream Checklists, Risks & Verification

### Phase 0 — Baseline Green (3 Pre-Existing Test Failures)
- [ ] `server/engine/reportUpdateHandler.ts:435-440` — default `sourceIds` from `evidenceIds.slice(0, 4)` **before** calling `repairAndNormalizeVisualSpec`.
- [ ] `server/mcp/mcpServer.test.ts:501` — update stale `unscreenedCount` assertion `2 → 0` (assert `recordsScreened === 2`, `studiesIncluded === 1`, `recordsExcludedTitleAbstract === 1`).
- [ ] `server/sync/overleafGitBridge.ts:709` — normalize with `path.posix.join(figuresSubdir, safeName)`.
- **Verify:** `npm.cmd test` exits `0` (**452/452 passed**).

### 1. WS3 — Provider Reliability Layer (`chats.db` v2)
- [ ] Add `chats.db` v2 `app_settings` migration + `down()` + update `dbMigrations.test.ts`.
- [ ] Generalize `providerCircuitBreaker.ts` beyond HTTP 429 to 5xx, network resets, DNS errors, and repeated timeouts (per-class thresholds + half-open lease).
- [ ] Add inter-chunk idle/stall watchdog (`streamStallTimeoutMs`) raising `StreamStallError`/`PartialStreamError` in `streamAnthropicCompletion`, `streamOpenAiCompatCompletion`, and `streamUniversalModelCompletion`.
- [ ] Add pre-token retry & cross-provider fallback parity on streaming paths (guarded by `emittedAnyText` so emitted tokens never replay).
- [ ] Persist ordered `reliability.providerFallbackChain` in `app_settings` + Settings editor UI.
- [ ] Add Zod/JSON-Schema validation + bounded single repair retry (`structuredRepairMaxAttempts`) on top of `parseJsonObjectSafely`; fail loudly if still invalid.
- [ ] Expose breaker state (`CLOSED/OPEN/HALF_OPEN`, `openedUntilMs`, `consecutiveFailures`), rolling p50/p95 latency, error rate, and `"Check all providers"` probe in `GET /api/providers` & `RateLimitsPanel.tsx`.
- [ ] Remove silent `catch {}` blocks in `planningStage.ts:241-250`, `critiqueAndMatrixStage.ts:159-161, 319-321`, `auditAndFinalizeStage.ts:112-120` → surface structured errors with fix actions.
- **Risks:** Replaying a stream after emitting text corrupts output — enforce `emittedAnyText` guard and unit-test it.
- **Verify:** Unit tests for 5xx/timeout breaker trips, stall abort at 200ms test override, pre-token failover vs post-token non-replay, Zod repair retry (valid on 2nd attempt + loud fail after max), Settings UI smoke across 3 themes.

### 2. WS4 — Cost & Quality Routing
- [ ] Fix `src/council/subAgentAllocator.ts:90-99` (`filterConfiguredCallableModels`) so all 10 providers (`openai`, `anthropic`, `openrouter`, `ollama`, `lmstudio`, `custom`, etc.) route accurately.
- [ ] Unify `fast | deep` + unused session modes into **`fast | balanced | max_rigor`** across `researchMode.ts`, `councilEngine.ts`, API, Home, and Chat composer.
- [ ] Expose per-task model override slots (Scouting, Extraction, Authoring, Audit, Chat) in Settings / session policy (`routing.taskOverrides`).
- [ ] Implement `POST /api/chat/estimate` returning USD min–max range + duration estimate; render inline in `HomeLaunchpadView` & `ChatComposer`.
- [ ] Emit SSE soft-cap event at `routing.softCapRatio` (default 80%) + in-chat modal offering **Downgrade remaining steps**, **Raise cap**, or **Stop cleanly**.
- [ ] Add `cache.policy` (`off | deterministic | auto`) toggle in Settings, display embedding cache hit/savings in Usage UI, and verify zero callers bypass `embedTextsWithCache`.
- **Risks:** Estimate drift during loops/continuations — label clearly as range estimate, keep hard cap authoritative.
- **Verify:** All-10-provider allocator unit test, soft-cap SSE + downgrade/stop integration test, cache hit/bypass tests, estimate API boundary test.

### 3. WS2 — Resumable & Observable Research Runs (`chats.db` v3)
- [ ] Add `chats.db` v3 `run_step_traces` + checkpoint index + TTL pruning job + `down()` test.
- [ ] Wire standalone STORM (`POST /api/councils/:id/storm/run`, `scholarlyOps.ts:563-618`) into `run_checkpoints` with `idempotencyKey` DAG-node skipping on resume.
- [ ] Add `fromStage` support to `resumeInterruptedRun` & API (`planning | scout | critique_matrix | storm | synthesis | audit`) + UI `"Re-run from stage X"` control.
- [ ] Build Run Timeline drawer (extending `LiveOrchestrationGraph.tsx`) showing per-step redacted prompts/responses, tokens, cost, latency, retries, fallback model, circuit state, errors (with loading/empty/error/success states).
- [ ] Add deterministic per-run replay from recorded `run_step_traces` outputs (marked clearly as offline trace replay).
- [ ] Add lightweight structured JSON logger (`runId`, `councilId`, `stage`, `agent`, `level`, `ts`, `redact()`) + optional rotating local NDJSON file.
- [ ] Enrich `GET /api/health` / add `GET /api/system/diagnostics` (DB sizes/WAL, active runs, breakers, rate limits, cache stats, RSS, uptime, air-gap) + Settings → Diagnostics view.
- **Risks:** Secret leakage in persisted prompts — mandatory redactor + `debug.captureRedactedPrompts` default `false` + size cap offloaded to `chat_artifacts`.
- **Verify:** Kill-mid-STORM resume test, "re-run from stage X" truncation test, secret-redaction adversarial test (`sk-`, `AIza`, Bearer tokens), Diagnostics API/UI test.

### 4. WS1 — Evaluation & Regression Harness
- [ ] Create golden-set suite `eval/golden/*.json` (fixed questions, corpora, expected claims/citations, trap hallucinated-ref cases) runnable in `mock` (deterministic) and `live` (opt-in) modes.
- [ ] Build metrics aggregator: citation precision/recall, unsupported-claim rate, hallucinated-reference rate, source-tier mix (Tier 1–4), cost USD, wall-clock latency per run/stage.
- [ ] Add `"eval": "tsx server/eval/cli.ts"` to `package.json` emitting JSON + Markdown reports in `eval/reports/` (gitignored).
- [ ] Add `--baseline <path>` diff table + configurable regression thresholds exiting non-zero on failure, respecting `COUNCIL_EVAL_MAX_USD` and cache-bypass flag.
- [ ] Add `.github/workflows/ci.yml` (typecheck + build + test + mock eval) and `.github/workflows/eval-live.yml` (`schedule` + `workflow_dispatch`, secret-gated).
- **Risks:** Flaky/expensive live evals — mock default in PRs, `temperature=0`, hard `--max-usd` cap.
- **Verify:** `npm.cmd run eval` passes on golden mock set; adversarial mutated report triggers threshold exit code `1`; `--baseline` diff renders cleanly.

### 5. WS5 — Citation Graph & Literature Discovery (`library.db` v1 + v2)
- [ ] Adopt `dbMigrations.ts` in `server/libraryDb.ts`: v1 baseline wrap + v2 `citation_graph_cache`, `research_alerts`, `alert_hits` + `down()` tests.
- [ ] Parse Crossref `reference[]` DOIs and OpenAlex `related_works` in `server/academicSearch.ts:273+`.
- [ ] Fix 1-hop vs 2-hop mismatch in `server/engine/pipeline/scoutStage.ts:479,499` using `discovery.citationGraphDefaultMaxHops`.
- [ ] Add REST endpoints: `POST /api/library/citation-graph`, `POST /api/councils/:id/citation-graph/expand`, `POST /api/councils/:id/citation-graph/snowball-to-prisma`.
- [ ] Implement co-citation clustering (label propagation / Louvain-lite), local seminal scoring (in-degree + PageRank + velocity + co-citation), and `"Find missing key papers"` (>=2 corpus refs).
- [ ] Build interactive Citation Graph Explorer reusing `ReactFlowEngine` + `elkjs` (filters, sizing, relation styles, cluster colors, 1-click Library import / Add to Session).
- [ ] Wire snowballing → `session.evidence` + `prisma_2020_json` as `unscreened` (dedup + provenance).
- [ ] Add opt-in local research alerts (`discovery.researchAlertsEnabled`, default `false`), scheduler honoring `isAirGapEnabled()`, + digest UI.
- **Risks:** API throttling or air-gap bypass — route all fetches through `ProviderRateScheduler` and assert `isAirGapEnabled()` pauses alerts/expansion.
- **Verify:** Graph builder/clustering unit tests on fixtures, snowball→PRISMA dedup test, air-gap pause test, ReactFlow/ELK explorer UI across 3 themes.

### 6. WS7 — Air-Gap & Privacy Mode (`chats.db` v4)
- [ ] Add `chats.db` v4 `pii_audit_events` migration (counts only, zero raw PII) + `down()` test.
- [ ] Persist `privacy.airGapEnabled` and `privacy.allowedLocalOrigins[]` in `app_settings` (validate/pin IPs against DNS rebinding).
- [ ] Add Settings Air-Gap toggle, persistent `"Offline / Air-Gap"` rail/top badge, recent-blocked log viewer, and explicit disabled-feature list.
- [ ] Implement pre-egress PII & secret scanner in `llmProviderClient.ts`/`modelGateway.ts` (emails, phones, SSN/IBAN/CC, `sk-`, `AIza`, `ghp_`, AWS, PEM, custom regexes) with `off | warn | redact | block`, preserving citation IDs `[ev-*]` and numeric claims safely.
- [ ] Add `GET /api/system/data-inventory` (JSON/CSV export: DBs, sizes, row counts, encryption state, configured cloud providers).
- [ ] Add one-click `"Wipe Project"` confirmation modal listing artifacts, optional delete of project-only `library.db` docs (shared preserved by default), verifying blob/costLedger/cache purge.
- **Risks:** DNS rebinding on LAN allowlist, child-process/undici bypass (document clearly in Diagnostics), regex false positives mutating citations.
- **Verify:** Adversarial egress tests (blocked cloud host, allowed loopback + allowlisted LAN IP, blocked DNS-rebound attempt), PII scanner corpus test ensuring `[ev-12]` and stats stay intact, wipe-project orphan check.

### 7. WS6 — MCP Server & Plugin API
- [ ] **Security fix:** Bound `StdioFrameDecoder.buffer` in `server/mcp/protocol.ts:181-228` (16 MB max frame/buffer size).
- [ ] Switch `server/mcp/tools.ts:405,545,635` from legacy `loadCouncilSession` to `chats.db`-aware loading.
- [ ] Add tools: `council_ask_library`, `council_run_research` (gated by `--allow-write`/`COUNCIL_MCP_ALLOW_RESEARCH` + mandatory `COUNCIL_MCP_MAX_BUDGET_USD`), `council_get_report`, `council_verify_claim`; wire optional live LLM caller in `stdioServer.ts` (disabled under `--air-gap`).
- [ ] Add optional Express HTTP/SSE MCP transport (`COUNCIL_MCP_HTTP_ENABLED`) with timing-safe Bearer auth (`COUNCIL_MCP_TOKEN`/`COUNCIL_API_TOKEN`) + per-client/per-tool rate limit & concurrency cap.
- [ ] Write `docs/MCP.md` with JSON schemas and copy-paste configs for **Claude Desktop**, **Cursor**, and **Antigravity**.
- [ ] Build sandboxed folder-based plugin loader (`.council-workspaces/plugins/<slug>/skill.json` + `prompt.md`, Zod-validated, `resolveSafeChildPath`, allowlisted tools only, zero `eval`/shell exec), `/api/skills` + `/api/plugins` routes, and Settings UI showing validation errors & permissions.
- **Risks:** Unauthenticated quota burn or path escape — read-only default, mandatory budget cap, traversal break tests.
- **Verify:** Oversized frame DoS test (>16 MB rejected cleanly), HTTP auth 401/429 tests, air-gap tool test, traversal plugin rejection test, `mcpServer.test.ts` green.

### 8. WS9 — Claim-Level Provenance & Trust UI (`chats.db` v5)
- [ ] Add `chats.db` v5 `claim_reviews` migration + `down()` test.
- [ ] Extend `CitationCheck` (optional backward-compat fields: `sentenceHash`, `claimId`, `producingModel`, `auditorModel`, `granularVerdict`, `verificationPath`, `confidence`, `matchedChunkIds`, `contradictingEvidenceIds`) and persist from `hybridVerifier`/synthesis.
- [ ] Upgrade `StudioEvidenceDossierDrawer` with full `"Why do you believe this?"` chain (`sentence → claim → producing model → source/page/bbox → verbatim passage → verdict + confidence → auditor model + timestamp`).
- [ ] Add confidence meter, multi-source conflict indicator, and one-click `"Show contradicting evidence"` panel.
- [ ] Add `"Reviewer Mode"` toggle in Report Studio (`approved | rejected | needs_edit` persisted in `claim_reviews`) and inject decisions back into synthesis, remediation, copilot, and STORM prompts.
- **Risks:** Sentence edits invalidating reviews (mark `stale=1` via `sentenceHash` fallback); cluttering reading flow (gate overlays behind Reviewer Mode toggle).
- **Verify:** Round-trip review persistence + prompt injection unit test, stale-anchor detection test, WS1 eval confirms precision/recall holds or improves.

### 9. WS11 — Reproducibility & Research Protocol (`chats.db` v6, `discovery-audit.db` v1)
- [ ] Wrap `discovery-audit.db` existing schema in `dbMigrations.ts` v1 baseline; add `chats.db` v6 `research_protocols` + `protocol_runs` + `down()` tests.
- [ ] Add `yaml` dependency (or strict Zod-validated YAML serializer) for portable `.council.yaml` import/export.
- [ ] Expose `discoveryAuditLog` runs/manifests via `/api/councils/:id/protocol` and `/api/councils/:id/discovery-runs` + editable Protocol panel in Studio/Overview.
- [ ] Implement `"Re-run this protocol"` (linked `parent_run_id`) + run drift diff view (queries, papers added/removed, include/exclude flips, claim verdict changes, cost/latency delta — labeled `"drift vs baseline"`).
- [ ] Embed `protocol` in `buildAuditManifest` (`audit.json`), `exportAuditProofBundleHtml`, `councilPack.ts` (`audit/protocol.json` + populate `temperature` & `promptHash` in `model-ledger.json`), and Methods/Appendix export option.
- **Risks:** Secret leakage via raw prompts — default `protocol.includeRedactedPrompts = false`, always include `promptSha256`.
- **Verify:** `.council.yaml` round-trip + malformed-YAML rejection test, drift diff unit test, proof-bundle schema check.

### 10. WS10 — Collaboration & Review Workflow (`chats.db` v7, `revisions.db` v1)
- [ ] Wrap `revisions.db` existing schema in `dbMigrations.ts` v1 baseline; add `chats.db` v7 `report_comments` + `down()` test.
- [ ] Add `/api/councils/:id/comments` CRUD + Tiptap inline margin comment/suggestion threads + accept-suggestion tracked diff apply (using `collab.localAuthorName`).
- [ ] Upgrade `RevisionHistoryDrawer.tsx` with A-vs-B base/target selectors, side-by-side + unified word-level diff, replacing `Uint16Array` LCS with Myers/patience line diff (safe >65k lines).
- [ ] Extend shareable export to produce self-contained read-only HTML containing **rendered manuscript + inline interactive citation popovers + provenance appendix + SHA-256 digest** (strict HTML escaping + CSP `<meta>` tag), plus `@media print` provenance appendix toggle.
- **Risks:** Stored XSS in exported share HTML — adversarial escaping test with `<script>`, `onerror=`, `javascript:` URIs; comment orphan state when text deleted.
- **Verify:** Comment CRUD + orphan anchor test, 70k-line diff non-overflow test, share-HTML XSS test, print-CSS visual check.

### 11. WS8 — Backup, Sync & Portability (`chats.db` v8)
- [ ] Add `chats.db` v8 `sync_state` + `backup_runs` + `down()` test; decide on lightweight zip library (`fflate`/`jszip`) or Node streaming tar.gz.
- [ ] Implement full `VACUUM INTO` snapshot backup (never `fs.copyFileSync` on live WAL DBs!) covering `library.db` + files, `chats.db` + `.artifacts/`, `revisions.db`, `discovery-audit.db`, extraction queue, workspaces, settings (`includeKeysInBackup` default `false`), SHA-256 manifest, optional AES-256-GCM passphrase encryption, dry-run verify, atomic restore with pre-restore safety backup.
- [ ] Add scheduled local backups + retention policy (last N / daily-weekly-monthly) + Settings UI.
- [ ] Implement `importCouncilPack()` + `POST /api/councils/import/councilpack` + UI uploader + `.zip` packaging.
- [ ] Build Obsidian & Overleaf Settings/Studio UI + Overleaf `.zip` download (`main.tex`, `references.bib`, `figures/*.svg`).
- **Risks:** Path traversal on restore/import (`resolveSafeChildPath` strictly enforced), corrupt live WAL copies, accidental key export.
- **Verify:** Backup/encrypt/corrupt-manifest-reject/restore round-trip test under concurrent writes, zip-slip traversal adversarial test, `ecosystemSync.test.ts` green.

### 12. WS12 — Performance, Accessibility & Quality of Life (`library.db` v3)
- [ ] Add `scripts/profile_library_10k.ts` (temp dir only; ingest docs/s, FTS5 p95, vector p95, RSS/heap) + `library.db` v3 `document_chunk_vectors_q8` (int8 scalar quantization, ~4× smaller, oversample 3–5× + exact Float32 rescore) + pagination index.
- [ ] Paginate `listLibraryDocuments()` (`libraryDb.ts:1286-1323`) with SQL tag filter; virtualize `KnowledgeVaultView.tsx` with `useVirtualRows` and remove `LeftNavigationRail.tsx:248` `.slice(0, 40)` hard cap.
- [ ] Fix WCAG AA contrast failures in `src/index.css:45-188` across **Light** (`ink-muted` on `recessed` 4.27→>=4.5), **Sepia** (`ink-muted` 4.34→>=4.5, `signal-warn` 4.48→>=4.5), and **Dark** (`ink-faint` lifted or restricted strictly to non-essential/disabled chrome); spot-check all 7 chart engines.
- [ ] Add focus trap/restore to `KeyboardShortcutsModal.tsx`, replace clickable `<div>` containers (e.g. `KnowledgeVaultView.tsx:165`), add skip-to-content link, roving `tabIndex`, `aria-live` streaming/audit announcements, and axe-core/Playwright a11y sweep.
- [ ] Add dismissible Onboarding Checklist on `HomeLaunchpadView.tsx`, structured actionable error cards (`{ code, message, fixLabel, fixAction }`), and in-app `"What's New"` feed from `CHANGELOG.md`.
- **Risks:** Quantization recall drop (verify recall@10 >= 0.97 vs Float32 baseline); theme contrast changes affecting visual polish across 3 themes & 7 chart engines.
- **Verify:** 10k-doc benchmark report + recall@k test, `axe-core` zero critical/serious violations across 3 themes, keyboard-only navigation smoke.

---

## 7. Final Release Gate Verification Suite

Every workstream PR (and the final release candidate) must pass:

1. **Typecheck:** `npm.cmd run lint` (`tsc --noEmit`) — exit `0`.
2. **Production build:** `npm.cmd run build` (`vite build`) — exit `0`.
3. **Full automated suite:** `npm.cmd test` — exit `0`, zero failures, zero skipped regressions (starting from 452/452 green after Phase 0).
4. **Migration round-trip tests:** `server/dbMigrations.test.ts` verifying `v0 → vMax → v0 → vMax` and incremental `v(N-1) → vN → v(N-1)` preserving live fixture data on `chats.db`, `library.db`, `revisions.db`, and `discovery-audit.db`.
5. **Adversarial / break tests:** stream replay guard, oversized MCP frame (>16 MB), zip-slip archive restore, path-traversal plugin manifest, DNS-rebound LAN allowlist, PII redaction preserving `[ev-*]`, share-HTML XSS escaping, live WAL backup corruption check, 70k-line diff overflow check, and secret redaction in `run_step_traces`.
6. **Evaluation harness (after WS1):** `npm.cmd run eval -- --baseline eval/baselines/mock.json` — exit `0`, zero regression past configured thresholds (plus manual/nightly live run gated by `COUNCIL_EVAL_MAX_USD`).
7. **Manual UI & `DESIGN.md` sign-off:** Verify every new view renders **loading, empty, error, and success** states across **Light / Sepia / Dark** with `tabular-nums`, keyboard traps, and zero `animate-pulse` / neon / purple gradients.
