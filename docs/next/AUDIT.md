# Council Next-Phase Audit (Workstreams 1–12)

> Read-only synthesis of the codebase audit of **Council** (`d:\council-main\council-main`, HEAD `f01bc9b`) across all 12 roadmap workstreams, merging the WS1–6 audit (`#37`) and WS7–12 audit (`#36`) verbatim with exact file paths, line ranges, existing symbols, gaps, security/privacy notes, and feature flags.
>
> **Key overarching finding:** Every workstream (WS1–WS12) is **`partial`** — substantial infrastructure already exists (`server/mcp/`, `llmResponseCache`, `embeddingTwoTierCache`, `providerCircuitBreaker`, `cascadingRouter`, `expandAcademicCitationGraph`, `run_checkpoints`, `airGapGuard`, `encryptedPageStore`, `councilPack`, `obsidianVaultBridge`, `overleafGitBridge`, `hybridVerifier`, `revisionsDb`, `discoveryAuditLog`, `useVirtualRows`). Extend and harden what exists; **do not duplicate**.
>
> Note: `.github/workflows/` does not currently exist (only `ISSUE_TEMPLATE/` and `PULL_REQUEST_TEMPLATE.md`). Baseline tooling on Windows PowerShell 5.1 uses `npm.cmd` (or `node --import tsx`). Only `start.bat` and `stop.bat` were untracked prior to these docs.

---

## Executive Summary

| WS | Workstream | Tier | Verdict | Primary Existing Assets to Reuse | Top Gaps |
|---|---|---|---|---|---|
| **WS1** | Evaluation & regression harness | Critical | `partial` | `server/verification/verificationHarness.test.ts`, `longChatSoak.test.ts`, `server/costLedger.ts`, `server/epistemicEngine.ts` | Golden-set mock+live benchmark, unsupported/hallucinated/tier/cost/latency aggregator, `npm run eval` (JSON+MD), baseline diff + threshold gate, `.github/workflows/` CI |
| **WS2** | Resumable, observable research runs | Critical | `partial` | `run_checkpoints` (`chatsDb.ts`), `chatResearchPipeline.ts`, `stormStateMachine.ts`, `LiveOrchestrationGraph.tsx`, `StormTelemetryStrip.tsx` | Standalone STORM checkpoint/resume, "re-run from stage X", `run_step_traces` table + UI (redacted prompts/responses/tokens/cost/retries), full-run replay, structured JSON logger, enriched `/health` + Diagnostics view |
| **WS3** | Provider reliability layer | Critical | `partial` | `providerCircuitBreaker.ts`, `modelGateway.ts`, `rateLimiter.ts`, `modelResilience.ts`, `streamingHelper.ts`, `RateLimitsPanel.tsx` | Breaker trips only on HTTP 429 (add 5xx/timeout/network), inter-chunk stream-stall watchdog, streaming retry/fallback parity, user-configurable fallback chains, Zod validation + repair retry, breaker/p50/p95 in Settings, remove silent `catch {}` |
| **WS4** | Cost & quality routing | Critical | `partial` | `costLedger.ts`, `subAgentAllocator.ts`, `cascadingRouter.ts`, `llmResponseCache.ts`, `embeddingTwoTierCache`, `researchMode.ts` | Fix `subAgentAllocator.ts:90-99` provider bug, explicit per-task model overrides, unified `fast \| balanced \| max_rigor` presets, pre-run cost estimate, proactive soft-cap prompt, `cachePolicy` UI toggle |
| **WS5** | Citation graph & literature discovery | Critical | `partial` | `expandAcademicCitationGraph` (`academicSearch.ts`), `iterativeDiscovery.ts`, `discoveryAuditLog.ts`, `prismaEngine.ts`, `@xyflow/react` + `elkjs` | Crossref `reference[]` + OpenAlex `related_works`, standalone graph REST routes, interactive graph explorer UI, co-citation clustering + seminal/"missing key papers", snowballing → PRISMA wiring, opt-in local research alerts, fix `scoutStage.ts` 1-hop vs 2-hop mismatch |
| **WS6** | MCP server & plugin API | Ecosystem | `partial` | `server/mcp/*` (`npm run mcp`), `src/council/researchSkills.ts`, `SettingsWorkspaceView.tsx` | Missing tools (`council_ask_library`, `council_run_research`, `council_get_report`, `council_verify_claim`), live LLM wiring, Bearer-auth HTTP/SSE transport + rate limits, unbounded `StdioFrameDecoder.buffer` DoS fix, `chats.db`-aware loading, `docs/MCP.md`, sandboxed folder-based plugins |
| **WS7** | Air-gap & privacy mode | Trust | `partial` | `server/airGapGuard.ts`, `server/encryptedPageStore.ts`, `GET/POST /api/system/air-gap`, `removeCouncilSession` | Frontend toggle/badge/blocked-log UI, persisted state + LAN endpoint allowlist, pre-egress PII & secret scanner (`warn\|redact\|block`), `GET /api/system/data-inventory`, wipe-project confirmation UX |
| **WS8** | Backup, sync & portability | Portability | `partial` | `server/councilPack.ts`, `obsidianVaultBridge.ts`, `overleafGitBridge.ts`, `zoteroTwoWaySync.ts`, `syncRoutes.ts` | Full `VACUUM INTO` backup/restore + optional AES-256-GCM passphrase encryption, scheduled backups + retention, `importCouncilPack()`, Obsidian/Overleaf UI + Overleaf `.zip`, Windows separator fix at `overleafGitBridge.ts:709` |
| **WS9** | Claim-level provenance & trust UI | Trust | `partial` | `CitationBadge.tsx`, `StudioEvidenceDossierDrawer.tsx`, `hybridVerifier.ts`, `citationStatus.ts`, `auditAndFinalizeStage.ts` | Sentence-level linkage + producing/auditor model, "Why do you believe this?" chain, confidence meter + "Show contradicting evidence", `claim_reviews` table + Reviewer Mode fed back into synthesis/STORM |
| **WS10** | Collaboration & review workflow | Collaboration | `partial` | `server/revisionsDb.ts`, `RevisionHistoryDrawer.tsx`, `exportAuditProofBundleHtml`, `StudioExportMenu.tsx` | `report_comments` table + inline comment/suggestion threads, A-vs-B Myers/patience diff, self-contained rendered shareable HTML + `@media print` provenance appendix (local multi-user explicitly **out of scope**) |
| **WS11** | Reproducibility & research protocol | Trust | `partial` | `server/discoveryAuditLog.ts`, `server/councilPack.ts`, `buildAuditManifest`, `prismaEngine.ts`, `researchSkills.ts` | First-class `ResearchProtocol` schema + `.council.yaml`, HTTP routes + UI exposing `discoveryAuditLog`, "Re-run this protocol" + drift diff, embed protocol in proof bundles/exports & populate `temperature`/`promptHash` |
| **WS12** | Performance, accessibility & QoL | Polish | `partial` | `libraryDb.ts` (FTS5 + Float32 scan), `useVirtualRows.ts`, `src/index.css` (3 themes), `KeyboardShortcutsModal.tsx`, `CHANGELOG.md` | 10k-doc profiler + int8/PQ quantization, paginated `listLibraryDocuments`, `KnowledgeVaultView` virtualization, WCAG contrast fixes (Light/Sepia/Dark), focus traps + clickable `<div>` audit + axe-core sweep, onboarding checklist, actionable errors, in-app "What's New" |

---

## Pre-Existing Test Failures (Baseline Green Gate)

Baseline recorded prior to this phase (`docs/long-chat/AUDIT.md:16`): **452 tests / 62 suites: 449 passed, 3 failed.** Verified root causes for all three:

| # | Failing Test | Root Cause | Exact Fix | Owning Phase / WS |
|---|---|---|---|---|
| **1** | `server/engine/reportUpdateHandler.test.ts:227` (`actual: 'chart'`, `expected: 'echarts'`) | **Ordering bug:** Test passes `{ kind: 'echarts', title: 'Demand Growth', option: {...} }` with `editSubKind = 'chart'` and `evidenceIds = ['ev-1']` (no `sourceIds` on the JSON object). `server/engine/reportUpdateHandler.ts:435` calls `repairAndNormalizeVisualSpec(rawJson, validIdSet, provenanceContext)` **before** lines `438–440` default missing `sourceIds` to `evidenceIds.slice(0, 4)`. Inside `enrichVisualSpec` (`src/council/visualIntelligence.ts:490-496`), `validEvidenceIds.size > 0 && groundedTop.length === 0` rejects the spec (`spec: null`, `"Visual block has no grounded evidence IDs from the Evidence Ledger"`). `validateAndNormalizeVisualBlock` falls through to `reportUpdateHandler.ts:518-522`, returning `{ valid: true, visualKind: editSubKind ?? 'section_edit' }` → `'chart'`. | Default `sourceIds` from `evidenceIds` **before** calling `enrichVisualSpec` (or pass default source IDs into `repairAndNormalizeVisualSpec`). | **Phase 0 (Baseline Green)** — unblocks visual integrity verified by **WS1 / WS9** |
| **2** | `server/mcp/mcpServer.test.ts:501` (`actual: 0`, `expected: 2`) | **Stale test assertion:** Fixture `makeFixtureSession` (`server/mcp/mcpServer.test.ts:254-281`) marks `ev-1` as `include` and `ev-2` as `exclude` (with fixture `counts.unscreened: 0` at line `278`). `council_get_matrix` (`server/mcp/tools.ts:438-458`) maps `prismaScreening.records` into `PrismaStageDecisionRecord`, and `computePrisma2020Counts` (`server/prismaEngine.ts:419-422`) increments `unscreenedCount` only when both `titleAbstract.decision === 'unscreened'` and `fullText.decision === 'unscreened'`. Both records are screened, so `unscreenedCount` is rightly `0` (`recordsScreened=2`, `studiesIncluded=1`, `recordsExcludedTitleAbstract=1`). | Update assertion at `server/mcp/mcpServer.test.ts:501` to `0` (and optionally assert `recordsScreened === 2`, `studiesIncluded === 1`, `recordsExcludedTitleAbstract === 1`). | **Phase 0 (Baseline Green)** / **WS6 (MCP Server & Plugin API)** |
| **3** | `server/sync/ecosystemSync.test.ts:425` (`Overleaf Git Folder Bridge > round-trips .tex, references.bib, and SVG figures`) | **Windows path separator mismatch:** `server/sync/overleafGitBridge.ts:709` pushes `path.join(figuresSubdir, safeName)`, producing `'figures\\accuracy.svg'` on Windows, while `ecosystemSync.test.ts:425` asserts POSIX `'figures/accuracy.svg'`. | Normalize with `path.posix.join(figuresSubdir, safeName)` (or `.replace(/\\/g, '/')`) on line `709`. | **Phase 0 (Baseline Green)** / **WS8 (Backup, Sync & Portability)** |

Fixing all 3 brings `npm test` to **452/452 (100% green)** before feature work lands, turning CI into a clean zero-failure regression gate.

---

## Detailed Audits (WS1–WS12)

### Workstream 1 — Evaluation & Regression Harness
- **Verdict:** **`partial`**
- **What already exists:**
  - `server/verification/verificationHarness.test.ts:54-600` — synthetic 200-claim benchmark (100 supported deep-page/table + 50 distortion + 50 uncited + 25 non-factual prose negatives) asserting `precision >= 0.90`, `recall >= 0.85`, and `nonFactualFalsePositives === 0` via `runFullManuscriptClaimAudit` (`enableLocalFastPath: true`, LLM caller throws).
  - `server/engine/longChatSoak.test.ts` — 520-turn soak test with trapped `globalThis.fetch`, memory/latency/compaction/recall assertions.
  - `server/costLedger.ts:204-509` — per-call USD + token accounting (`SessionUsageSummary`).
  - `server/epistemicEngine.ts` + `server/verification/` — tier classification (`1–4`), retraction checks, granular verdicts (`supported`, `numeric_mismatch`, `scope_overclaim`, `contradicted`, `unsupported`, `uncited_claim`, `retracted`, `unaudited`).
- **Exact gaps to finish:**
  - Golden-set benchmark suite (`eval/golden/*.json` or `server/eval/`) covering end-to-end research questions, known source corpora, expected claims/citations, supporting both mocked deterministic providers and opt-in real providers.
  - Metrics aggregator for **citation precision/recall**, **unsupported-claim rate**, **hallucinated-reference rate** (cited `[ev-*]` / DOIs absent from ledger), **source-tier mix (Tier 1–4)**, **cost USD**, and **wall-clock latency** per run/stage.
  - `npm run eval` script in `package.json` (none exists; only `dev`, `start`, `build`, `preview`, `clean`, `lint`, `mcp`, `test`) writing JSON + Markdown reports.
  - Baseline comparison (`--baseline`, diff table) with non-zero exit code on configurable regression thresholds.
  - `.github/workflows/` CI workflows (directory missing): PR job running mock eval + nightly/workflow_dispatch real-provider job gated by secrets.
- **Dependencies, schema/migration, security & flags:** No SQLite schema migration needed (file-based reports in `eval/reports/` or gitignored artifact path). Risk: non-determinism and API spend on real-model runs (mitigate via mocked default, temperature=0/seeded fixtures, hard `--max-usd` cap, and `llmResponseCache` bypass flag). Settings/flags: `COUNCIL_EVAL_MODE=mock|live`, `COUNCIL_EVAL_MAX_USD`.

---

### Workstream 2 — Resumable, Observable Research Runs
- **Verdict:** **`partial`**
- **What already exists:**
  - SQLite `run_checkpoints` table (`server/chatsDb.ts:64-80, 155-171, 414-437`) with `kind` enum (`full_deep_research | targeted_research_append | chat_qa | report_edit | member_turn | storm | compaction`), `status` enum, `current_stage`, `completed_stages_json`, `checkpoint_json`, `attempts`, `heartbeat_at`.
  - Stage checkpointing in `server/engine/chatResearchPipeline.ts:168-206, 332-430, 459-488` across `planning`, `scout_r1..N` (`scoutStage.ts:315,606`), `scout`, `critique_matrix`, `chapter_wave_N` (`synthesisStage.ts:370`), `synthesis`, `audit` & `remediation` (`auditAndFinalizeStage.ts:157,340`), `done`.
  - Startup crash recovery (`recoverInterruptedRunsOnStartup` called in `server/councilEngine.ts:414`), resume API (`POST /api/councils/:id/runs/:runId/resume`, `server/routes/longChatRoutes.ts:315-332` → `resumeInterruptedRun`, `server/councilEngine.ts:1350-1442`), checkpoint listing (`GET /api/councils/:id/checkpoints`, `longChatRoutes.ts:299-312`), cancel (`POST /api/councils/:id/stop`, `server.ts:1083-1092`).
  - `server/engine/stormStateMachine.ts:81-112, 327-497` — FSM + DAG executor with `idempotencyKey`, `transitions[]`, `dagNodes[]`, streamed to `session.stormRoundtable` via `StormTelemetryStrip.tsx`.
  - UI components: `InterruptedRunBanner` & `StreamHealthBanner` (`src/components/chat/LongChatStatusBanners.tsx`), `LiveOrchestrationGraph.tsx` (`topology | matrix | timeline` over board events), `CouncilTraceView.tsx`, `server/discoveryAuditLog.ts` (SQLite PRISMA query replay).
  - Basic liveness endpoint `GET /api/health` (`server.ts:242-244` → `{ ok: true, timestamp }`).
- **Exact gaps to finish:**
  - **Standalone STORM checkpointing & resume:** `POST /api/councils/:id/storm/run` (`server.ts:1306-1342` → `scholarlyOps.ts:563-618`) does NOT persist to `run_checkpoints` (despite `'storm'` being in `RunCheckpointKind`) or skip completed DAG nodes on resume using `idempotencyKey`.
  - **"Re-run from stage X":** `resumeInterruptedRun` (`councilEngine.ts:1350-1442`) only skips completed stages from the existing checkpoint; no `fromStage` parameter/endpoint to truncate `completedStages` at `planning | scout | critique_matrix | storm | synthesis | audit` and fork/re-execute, nor UI trigger.
  - **Per-agent step trace / run timeline:** No persistent `run_steps` table storing per-LLM-call **redacted prompts/responses**, tokens, USD cost, latency, retry count, fallback model used, and error details (currently only `liveActivities` summaries + `costLedger` records capped at 1,000 in `usage.json` + board posts). Upgrade `LiveOrchestrationGraph` timeline (or add Run Timeline drawer) to render step-by-step traces with secret/key redaction.
  - **Per-run replay:** Replay exists only for discovery queries (`discoveryAuditLog.ts:739`); no full research-run deterministic replay from recorded step outputs.
  - **Structured logs:** Codebase uses ad-hoc `console.log`/`console.error`; add a lightweight structured JSON logger (`runId`, `councilId`, `stage`, `agent`, `level`, `ts`, `redact()`), optional rotating local NDJSON log file.
  - **Enriched `/health` & Diagnostics page:** Expand `GET /api/health` (or add `/api/system/diagnostics`) with SQLite DB status/sizes (`library.db`, `chats.db`, `revisions.db`, `discovery-audit.db`, `extraction-queue`), active runs, circuit-breaker states, rate-limiter snapshots, cache stats, memory/RSS, uptime, air-gap status; add a Settings → Diagnostics UI view.
- **Dependencies, schema/migration, security & flags:** Add `run_step_traces` table via `CHATS_DB_MIGRATIONS` (assigned **v3** in `PLAN.md`; retention/TTL cap to prevent DB bloat!). Risk: storing prompts/responses can leak API keys or sensitive text — must redact secrets/bearer tokens and make full prompt capture opt-in/bounded (`maxBytes` + offload to `chat_artifacts`). Also note `audit` stage silently catches non-budget errors (`auditAndFinalizeStage.ts:112-120`) and `critique_matrix` swallows non-budget errors (`critiqueAndMatrixStage.ts:159-161, 319-321`) — surface in step traces. Feature flags/settings: `debugTraceRetentionDays`, `captureRedactedPrompts` (default off or truncated).

---

### Workstream 3 — Provider Reliability Layer
- **Verdict:** **`partial`**
- **What already exists:**
  - `server/engine/providerCircuitBreaker.ts:1-316` — `CLOSED`/`OPEN`/`HALF_OPEN` state machine, escalating cooldowns, half-open probe leases, `computeExponentialBackoffWithJitterMs` (`equal` and `full` jitter, respects `Retry-After`).
  - `src/council/rateLimiter.ts:367-620` — `LlmRateScheduler` (per-provider RPM sliding window, concurrency cap, cooldowns, header auto-detection, `lastLatencyMs`, `lastError`) + `ProviderRateScheduler` for search engines.
  - `server/engine/modelGateway.ts:133-286, 636-1223, 1350-1600` — centralized `callWithTransientRetry` (jittered backoff, `maxRetries=2`), `runWithTimeoutGuard` (`90s`/`45s`), `isTransientModelError`, `onContextOverflow` recovery, cross-provider fallback via `buildFallbackModelCandidates` (`src/council/modelResilience.ts:283-400`), model quarantine map (`modelResilience.ts:26-90`), `parseJsonObjectSafely` (`modelGateway.ts:97-131` — strips `<think>`, code fences, trailing commas, extracts `{...}`).
  - `server/llmProviderClient.ts:2009-2056` (`getLlmProviderStatuses`) + `src/components/providers/RateLimitsPanel.tsx:122-216` + `ProviderKeyCard.tsx` — shows `Healthy | Degraded | Cooldown | Unconfigured`, `lastLatencyMs`, `lastError`, RPM/concurrency sliders, and live connection test button.
  - `server/engine/streamingHelper.ts:12-143` — `PartialStreamError` + throttled `partial_text` persistence.
- **Exact gaps to finish:**
  - **Circuit breaker scope:** `providerCircuitBreaker` (`modelGateway.ts:823,1010,1293`; `llmProviderClient.ts:619,1196,1444`) only trips on **HTTP 429** — 5xx outages, connection resets, DNS errors, and repeated timeouts do not open the circuit. Generalize failure tracking (configurable thresholds per failure class).
  - **Stream-stall detection:** `streamAnthropicCompletion` (`llmProviderClient.ts:1174`), `streamOpenAiCompatCompletion` (`1400`), and `streamUniversalModelCompletion` (`modelGateway.ts:1473`) only enforce a single total timeout (`120s`/`180s`). Add per-chunk idle/stall watchdog (e.g., 20–30s between chunks) aborting cleanly with `StreamStallError` / `PartialStreamError`.
  - **Streaming retry & fallback parity:** Streaming paths lack the automatic pre-token retry & cross-provider fallback chain present in `callGeminiWithThinkingFallback`.
  - **User-configurable fallback chains:** `buildFallbackModelCandidates` auto-picks by preferred provider & free flag; add explicit ordered fallback chains (e.g. `primary -> secondary -> ollama:llama3`) persisted in settings/policy and editable in Settings.
  - **JSON/structured output validation & repair:** `parseJsonObjectSafely` does syntax cleanup only. Add Zod/JSON-Schema validation + single bounded repair retry (feeding validation issues back to model) when `responseSchema` / Zod validator fails, with explicit loud error if still invalid.
  - **Settings health view enhancements:** Expose `providerCircuitBreaker.getSnapshot(id)` state (`CLOSED/OPEN/HALF_OPEN`, `openedUntilMs`, `consecutiveFailures`), rolling p50/p95 latency & error rate, and optional "Check all providers" probe in `RateLimitsPanel.tsx` / `GET /api/providers`.
  - **Fail loudly with clear user messages:** Eliminate silent `catch {}` fallbacks on critical stages (`planningStage.ts:241-250`, `critiqueAndMatrixStage.ts:159-161, 319-321`, `auditAndFinalizeStage.ts:112-120`) or attach explicit structured error notices with fix actions (e.g. bad key, quota, stalled stream, Ollama unreachable).
- **Dependencies, schema/migration, security & flags:** Store fallback chain & stall timeout in shared `app_settings` table (`chats.db` **v2** in `PLAN.md`). Risk: non-idempotent streaming failover must never replay after first emitted token (`emittedAnyText` guard already exists at `modelGateway.ts:1382`). Feature flags: `streamStallTimeoutMs`, `providerFallbackChain`, `structuredRepairMaxAttempts`.

---

### Workstream 4 — Cost & Quality Routing
- **Verdict:** **`partial`**
- **What already exists:**
  - **Task/role routing:** `src/council/subAgentAllocator.ts:33-361` scores models by role (`coordinator`, `author`, `auditor`, `scout`, `extractor`, `monitor`, `narrator`), preferring cross-provider independent auditors; `server/engine/cascadingRouter.ts:146-285` implements confidence-gated `fastModel → frontierModel` escalation; `server/engine/stormStateMachine.ts:163-228` (`resolveStormModelCascade`) routes Knight (`small`) → Rooks → Bishop (`frontier`).
  - **Cost ledger & hard cap:** `server/costLedger.ts:76-287, 774-800` (regex pricing table + `models.dev` fallback + local `$0`, idempotency keys, concurrent reservation/settlement, `BudgetExceededError` stopping pipelines cleanly at `chatResearchPipeline.ts:438-465`).
  - **UI spend & cap:** `CouncilTraceView.tsx:340-400+` and `SettingsWorkspaceView.tsx:362-425` show live spend, token breakdown, per-agent bars, and hard USD cap input (`PATCH/PUT /api/councils/:id/budget`).
  - **Content-hashed caches:**
    - LLM responses: `server/engine/llmResponseCache.ts:1-199` (SHA-256 canonical key, L1+L2 `TwoTierCache`, singleflight, wired at `modelGateway.ts:499-593`).
    - Embeddings: `server/ragVault.ts:143-301` (`embeddingTwoTierCache`, SHA-256 `model|normalizedText` key, 30d TTL, batch dedup, L1+L2 `TwoTierCache`).
    - Cache telemetry/clear: `GET /api/cache/stats` + `POST /api/cache/clear` (`server.ts:695-798`), plus `promptPrefixCache.ts`.
  - **Mode profiles:** `src/council/researchMode.ts:49-169` (`fast` and `deep` profiles + `calibrateThinkingForMode`).
- **Exact gaps to finish:**
  - **Bug in `subAgentAllocator.ts:90-99`:** `filterConfiguredCallableModels` only checks `coarenaConfigured`, `subqConfigured`, `crowllmConfigured`, and falls through to `return params.geminiConfigured;` for `openai`, `anthropic`, `openrouter`, `ollama`, `lmstudio`, and `custom` — fix so all 10 providers participate in task-based routing!
  - **Task-based routing UI & user overrides:** Expose per-task model slots (Scouting, Extraction, Authoring, Audit, Chat/Other) in Settings / session policy instead of implicit role heuristics only.
  - **Unified 3-tier presets (`Fast` / `Balanced` / `Max rigor`):** Currently chat uses `fast | deep` (`researchMode.ts`) while `createCouncilSession` has an unused/separate `'balanced' | 'deep_investigation' | 'rapid_brief'` (`councilEngine.ts:642`). Unify into `fast | balanced | max_rigor` across backend profiles, API, Home, and Chat composer.
  - **Pre-run cost estimate:** Add `POST /api/chat/estimate` (using `ResearchModeProfile`, task-assigned models, `lookupModelPricing`, typical call/token counts) and display estimated USD range + duration before launching a run (note: Home/Composer currently only show prompt token count at `HomeLaunchpadView.tsx:972`, `ChatComposer.tsx:918`).
  - **Proactive soft-cap stop / downgrade prompt:** Currently `costLedger` only throws `BudgetExceededError` hard at 100% cap. Add soft-cap threshold (e.g. 80%) SSE event + in-chat modal offering: **Downgrade remaining steps to cheap/local model**, **Raise cap**, or **Stop cleanly**.
  - **LLM caching coverage & controls:** `modelGateway.ts:499-506` skips multi-turn `messages` and non-JSON calls outside the 5 `DETERMINISTIC_CACHE_STAGES` (`nli_verification`, `matrix_extraction`, `claim_decomposition`, `rerank`, `storm`); add Settings toggle for `cachePolicy` (`off | deterministic | auto`), expose embedding cache hit/savings in Usage & Budget UI, and wire `embeddingTwoTierCache` into `embedTexts` or confirm no caller bypasses `embedTextsWithCache`.
- **Dependencies, schema/migration, security & flags:** Store routing overrides & soft-cap policy in session `modelPolicy` / `app_settings` (`chats.db` v2 — no additional migration). Risk: pre-run estimates can diverge on loops/continuations — display range (`min–max`) labeled as estimate, keep hard cap authoritative. Feature flags: `routingPreset`, `softCapRatio` (default `0.8`), `cachePolicy` (`off | deterministic | auto`).

---

### Workstream 5 — Citation Graph & Literature Discovery
- **Verdict:** **`partial`**
- **What already exists:**
  - `server/academicSearch.ts:252-533, 899-1266` — OpenAlex/arXiv/PubMed/Crossref/Semantic Scholar/Europe PMC/CORE search, `expandAcademicCitationGraph` (OpenAlex backward `referenced_works`, forward `cites:`, 1–2 hops, `coCitationFreq` / `coCitedWorkIds` scoring), `lookupCrossrefDoiMetadata`, `verifyEvidenceDoisViaCrossref`.
  - `server/iterativeDiscovery.ts:1-1352` — multi-round adaptive discovery with constraint decomposition, canonical dedup, backward/forward/co-citation hooks, passage reranking, saturation metrics.
  - `server/discoveryAuditLog.ts:1-832` — SQLite WAL `discovery-audit.db` (`discovery_runs`, `discovery_query_log`, SHA-256 replay manifest).
  - `server/engine/pipeline/scoutStage.ts:476-600` — automatic citation-graph crawl during deep runs (note: omits `maxHops`, so it silently runs default 2 hops while UI/log labels say `"1-hop"`!).
  - `server/prismaEngine.ts` + `server/routes/phase2Routes.ts:817-972` + `src/components/matrix/Prisma2020Panel.tsx` — PRISMA 2020 deduplication, two-stage screening, conflicts, Cohen's kappa, active learning ranking.
  - Reusable graph libs already installed (`package.json:28,32`): `@xyflow/react ^13.0.3`, `elkjs ^0.12.2`, wrapped in `src/features/visuals/engines/ReactFlowEngine.tsx` and `src/features/visuals/elkLayout.ts`.
- **Exact gaps to finish:**
  - **Crossref references & OpenAlex related works:** `searchCrossref` and `lookupCrossrefDoiMetadata` do not request/parse Crossref `reference[]` DOIs; `mapOpenAlexWorkToPaper` does not select/map `related_works` (`academicSearch.ts:273`).
  - **Citation network REST API:** Zero standalone citation-graph endpoints in `libraryRoutes.ts` or `phase2Routes.ts`. Add endpoints to build/expand graph from session evidence or library docs (`POST /api/library/citation-graph`, `POST /api/councils/:id/citation-graph/expand`, `POST /api/councils/:id/citation-graph/snowball-to-prisma`).
  - **Interactive citation graph explorer UI:** Build dedicated view reusing `ReactFlowEngine` / `elkjs` with node filters (seed / reference / cited-by / related / co-cited / retracted), node sizing by citation count, edge styles by relation, cluster coloring, and 1-click Library import / Add to Session.
  - **Co-citation clustering, "find missing key papers" & seminal-paper detection:** Upgrade `coCitationFreq` counts into graph community/cluster detection (e.g. label propagation / Louvain-lite), compute local seminal score (PageRank/in-degree within corpus + citation velocity + co-citation frequency), and surface top uncollected papers referenced by >=2 session/library papers.
  - **Snowballing → PRISMA integration:** Wire forward/backward snowball batches directly into `session.evidence` + `prisma_2020_json` as `unscreened` (with dedup via `deduplicatePrismaRecords` and provenance `citationRelation`/`citedFromEvidenceId`).
  - **Opt-in local research alerts:** Completely missing — needs SQLite `research_alerts` + `alert_hits` tables (query, providers, schedule interval, lastRunAt, seen paper canonical IDs), background timer honoring **air-gap mode**, diffing newly published papers, and UI notifications/digest panel with 1-click import to Library/PRISMA.
- **Dependencies, schema/migration, security & flags:** Add `citation_graph_cache` / `research_alerts` / `alert_hits` tables in `library.db` (assigned **`library.db` v2** after v1 baseline wrapping existing tables via `dbMigrations.ts`). Respect OpenAlex/Crossref polite pool (`COUNCIL_CONTACT_EMAIL`, `ProviderRateScheduler`) and air-gap guard (`isAirGapEnabled()` must pause alerts and graph expansion cleanly). Also clarify/fix the 1-hop vs 2-hop mismatch in `scoutStage.ts:479,499`. Feature flags: `researchAlertsEnabled` (default `false`), `citationGraphDefaultMaxHops` (`1 | 2 | 3`).

---

### Workstream 6 — MCP Server & Plugin API
- **Verdict:** **`partial`**
- **What already exists:**
  - `server/mcp/protocol.ts:1-552` — custom JSON-RPC 2.0 MCP server (`2024-11-05` + `2025-03-26`), `StdioFrameDecoder` (`content-length` + `ndjson`), `CouncilMcpServer` (`initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/read`).
  - `server/mcp/stdioServer.ts:1-117` — CLI (`npm run mcp`, `package.json:13`) with `--workspace`, `--air-gap`, `--framing`.
  - `server/mcp/tools.ts:1-670` — 6 tools: `council_search_library`, `council_get_document`, `council_list_annotations`, `council_get_matrix`, `council_verify_claims` (uses offline fallback stub returning `unaudited` on escalation unless `context.callModel` is injected), `council_run_forensics`.
  - `server/mcp/resources.ts:1-62` — 2 resources: `council://library/documents`, `council://councils/sessions`.
  - `src/council/researchSkills.ts:1-209` + `src/components/SettingsWorkspaceView.tsx:291-361` — 6 built-in + custom `ResearchSkill` **prompt templates** stored in `window.localStorage` (`council.customResearchSkills.v1`).
- **Exact gaps to finish:**
  - **Missing MCP tools:**
    - `council_ask_library` (grounded Q&A reusing `askLibraryQuestion` in `server/ragVault.ts`, with citations + excerpts).
    - `council_run_research` (triggers `startChatResearchCouncil` / returns `sessionId`, `runId`, status; enforce explicit allowlist + budget cap!).
    - `council_get_report` (returns report markdown, sections, `citations` audit status summary, `verdict` counts, truncation flag, provenance metadata).
    - Convenience `council_verify_claim` (single-claim input → verdict + supporting/contradicting passages), plus optional live LLM caller wiring in `stdioServer.ts` (when not `--air-gap`).
  - **MCP hardening & transport:**
    - Optional HTTP/SSE transport mounted on Express (per `docs/ROADMAP.md:32`), protected by timing-safe Bearer token auth (`COUNCIL_API_TOKEN` / `COUNCIL_MCP_TOKEN`, reusing `server.ts:144-149`).
    - Per-client / per-tool rate limiting + max concurrent calls.
    - **Security/DoS fix:** `StdioFrameDecoder.buffer` (`server/mcp/protocol.ts:181-228`) has **no max frame/buffer size limit** (`Buffer.concat` unbounded). Enforce max frame/buffer bytes (e.g. 16 MB).
    - JSON schema documentation (`docs/MCP.md`) and copy-paste configs for **Claude Desktop**, **Cursor**, and **Antigravity**.
    - Fix stale assertion at `server/mcp/mcpServer.test.ts:501` (see Pre-Existing Test Failures).
  - **Folder-based user-defined research skills/plugins:** Completely missing on the server (`researchSkills.ts` is client `localStorage` prompt-only). Need:
    - Disk directory loader (e.g. `.council-workspaces/plugins/<slug>/skill.json` + `prompt.md`, or `.yaml` manifest).
    - Zod manifest validation (`id`, `slug`, `version`, `title`, `description`, `promptTemplate`, `allowedTools[]`, `permissions`, `inputSchema`, `recommendedMode`).
    - Sandboxing: strict path confinement (`resolveSafeChildPath`), declarative allowlisted tool access only (NO arbitrary shell/JS `eval` execution by default; if script hooks are ever added, isolate in worker/subprocess with timeouts & air-gap inheritance), opt-in enable/disable toggle.
    - REST routes (`/api/skills`, `/api/plugins`) merging built-in, folder-based, and user skills, plus Settings UI badge showing manifest validation errors & granted tool permissions.
- **Dependencies, schema/migration, security & flags:** Zero core DB migration needed (manifest files on disk + enabled-state keys in `app_settings` `plugins.*`). Risk: `council_run_research` via MCP can burn paid API quota if exposed over HTTP without auth, rate limits, and mandatory `maxBudgetUsd` cap; enforce read-only default (`--allow-write` / `--allow-research` flag) for untrusted MCP clients. Note: `server/mcp/stdioServer.ts` does not share the live Express process's in-memory `sessionsMap` unless run over HTTP or reloaded from `chats.db` — ensure `council_get_matrix`/`council_verify_claims`/`council_get_report` read from `chats.db` (currently `tools.ts:405,545,635` call legacy `loadCouncilSession`!). Feature flags: `COUNCIL_MCP_HTTP_ENABLED`, `COUNCIL_MCP_TOKEN`, `COUNCIL_MCP_ALLOW_RESEARCH` (`--allow-write` / `--allow-research`), `COUNCIL_MCP_MAX_BUDGET_USD`, `plugins.enabledMap`.

---

### Workstream 7 — Air-Gap & Privacy Mode
- **Verdict:** **`partial`**
- **What already exists:**
  - `server/airGapGuard.ts:1-514` — patches `globalThis.fetch`, `http.request`, `http.get`, `https.request`, `https.get`, `net.Socket.prototype.connect`, `tls.connect`. Exports `installAirGapGuard`, `enableAirGapMode`, `disableAirGapMode`, `isAirGapEnabled`, `getAirGapStatus`, `parseAirGapConfig` (`--air-gap`/`--airgap`/`COUNCIL_AIR_GAP`), `isLoopbackHost` (allows `localhost`, `*.localhost`, `127.x.x.x`, `::1`, `::ffff:127.x.x.x`), `AirGapViolationError` (`ERR_AIR_GAP_VIOLATION`), `resetAirGapGuardForTests`. Keeps ring buffer of last 50 blocked attempts (`recentBlocked`).
  - `server.ts:194-204,211-218,269-281` — installs guard on startup, skips `syncModelsDevCache`/`refreshLiveModelCatalog` when active, exposes `GET /api/system/air-gap` & `POST /api/system/air-gap` (`{ enabled: boolean }`).
  - `server/mcp/stdioServer.ts:17-88` — supports `--air-gap` CLI flag.
  - `server/airGapGuard.test.ts` — unit tests exist.
  - `server/encryptedPageStore.ts:1-831` — AES-256-GCM page-store encryption (`EncryptedPageStore`, `resolveWorkspaceEncryptionKey`, `tryApplySqlCipherPragmas`), wired into `server/libraryDb.ts:229-262,579-581` via `COUNCIL_ENCRYPT_LIBRARY=1` / `COUNCIL_ENCRYPT_WORKSPACE=1` / `COUNCIL_DB_ENCRYPTION_KEY`.
  - `server/councilEngine.ts:617-637` (`removeCouncilSession`) + `server/workspaceStore.ts:555-573` (`deleteCouncilWorkspace`) + `server/chatsDb.ts:3332` (`deleteCouncilSessionFromDb`) + `server.ts:834` (`DELETE /api/councils/:id`) — cascades delete of `revisions.db`, extraction queue, `discovery-audit.db`, usage cache, `chats.db`, and workspace dir.
- **Exact gaps to finish:**
  - **UI & client wiring:** zero frontend references to `air-gap` (`src/council/client.ts`, `SettingsWorkspaceView.tsx`, `LeftNavigationRail.tsx`, `HomeLaunchpadView.tsx`). Need Settings toggle, persistent top/rail `"Offline / Air-Gap"` badge, recent-blocked log viewer, and explicit list of disabled features (web search mesh, Crossref/OpenAlex/Unpaywall, Zotero Web API, cloud LLMs, `models.dev` refresh, favicon/media proxy).
  - **Explicit endpoint allowlist:** `isLoopbackHost()` only allows loopback. Need persisted allowlist (e.g., LAN Ollama/LM Studio `http://192.168.x.x:11434`, user-configured local endpoints) + persist toggle state across restarts (currently resets unless `--air-gap` or `COUNCIL_AIR_GAP=1`).
  - **PII & secret scanner:** **`missing`** (0 hits for PII/secret scanning across `server/` and `src/`). Need pre-egress scanner in `server/llmProviderClient.ts` / `modelGateway.ts` covering emails, phones, SSN/IBAN/CC, API keys (`sk-`, `AIza`, `ghp_`, AWS, PEM), custom regexes, with `warn | redact | block` modes + audit counts + UI override preview.
  - **Exportable data inventory:** **`missing`**. Need `GET /api/system/data-inventory` (JSON/CSV download) listing every DB/file, byte size, row counts, encryption state, and cloud providers configured.
  - **One-click "wipe project":** `DELETE /api/councils/:id` exists, but lacks confirmation UX listing deleted artifacts, optional checkbox to also delete project-only `library.db` docs (shared library preserved by default), and verification that `.artifacts/<sha256>.blob`, `costLedger`, and caches are purged.
- **Dependencies, schema/migration, security & flags:** Persisted privacy config in `app_settings` (`chats.db` v2, keys `privacy.*`: `{ airGapEnabled, allowedLocalOrigins[], piiMode }`) + `pii_audit_events` aggregate counts table (`chats.db` **v4** in `PLAN.md`). Risks: DNS-rebinding if allowlist uses hostnames instead of pinned IPs; `undici`/Worker/child-process egress bypassing monkey-patched `node:http`/`fetch` (note in docs/diagnostics); redaction altering citation IDs or numeric claims if regexes are overly broad. Feature flags: `COUNCIL_AIR_GAP`, `COUNCIL_PII_MODE=off|warn|redact|block`, `privacy.allowedLocalOrigins`.

---

### Workstream 8 — Backup, Sync & Portability
- **Verdict:** **`partial`**
- **What already exists:**
  - **Single-project bundle (export only):** `server/councilPack.ts:1-623` (`buildCouncilPack`, `verifyCouncilPack`) emits RO-Crate 1.1 + SHA-256 `manifest.sha256.json` (`manuscript/report.md`, `audit/discovery-queries.json`, `audit/sources-sha256.json`, `audit/prisma-log.json`, `audit/extraction-matrix.json`, `audit/model-ledger.json`, `audit/verification-report.json`). Wired at `server/routes/exportRoutes.ts:319-320` (`GET`/`POST /api/councils/:id/export/councilpack`), `src/council/client.ts:866,884-885`, and `src/components/studio/StudioExportMenu.tsx:139-144`.
  - **Obsidian vault sync (backend complete, no UI):** `server/sync/obsidianVaultBridge.ts:1-891` (`syncObsidianVault`, YAML frontmatter, `%% COUNCIL:SYNC:START %%` managed block preserving manual notes, `[[tag]]`/`[[citekey]]` wikilinks, callout annotations, manuscripts). Wired at `server/routes/syncRoutes.ts:222-267` (`POST /api/sync/obsidian`). Tested in `server/sync/ecosystemSync.test.ts` incl. 1,000-item stress test.
  - **Overleaf Git bridge (backend complete, no UI) + LaTeX export:** `server/sync/overleafGitBridge.ts:1-751` (`syncOverleafGitFolder`, `markdownToLatexBody`, `latexToMarkdown`, `buildBibtexFile`, `parseBibtexFile`, `getOverleafGitStatus`, `% COUNCIL:MANUSCRIPT:START` managed block, `references.bib`, `figures/`). Wired at `server/routes/syncRoutes.ts:269-341` (`POST /api/sync/overleaf`). Standalone `.tex`/`.bib` export in `src/council/scholarlyExport.ts:108-144,279+` and `server/routes/exportRoutes.ts:195-241`.
  - **Zotero 2-way sync:** `server/sync/zoteroTwoWaySync.ts`, `canonicalKey.ts`, `server/routes/syncRoutes.ts:133-220` (`GET /api/sync/status`, `POST /api/sync/zotero`). Sync telemetry at `syncRoutes.ts:127-131` is in-memory only.
- **Exact gaps to finish:**
  - **Full backup & restore:** **`missing`**. Need one-click snapshot of `library.db` + `library/files/`, `chats.db` + `.artifacts/`, `revisions.db`, `discovery-audit.db`, extraction queue, workspaces, and settings (excluding `provider_keys.json` by default; explicit opt-in), using SQLite online backup (`VACUUM INTO`), versioned manifest + SHA-256 integrity check, optional AES-256-GCM passphrase encryption (reusing `scrypt`/`HKDF` pattern from `encryptedPageStore.ts`), dry-run verify, and atomic restore with pre-restore safety backup.
  - **Scheduled automatic local backups + retention:** **`missing`**. Need scheduler (interval/cron + backup on startup/shutdown option), destination folder setting, retention policy (keep last N / daily-weekly-monthly), status/last-run/error UI in Settings.
  - **Single-project bundle import:** `councilPack.ts` has `verifyCouncilPack()` but no `importCouncilPack()` / `POST /api/councils/import/councilpack`, no UI uploader, no `.zip` packaging, and excludes attached PDFs/revisions/chats.
  - **Obsidian & Overleaf UI + Overleaf `.zip`:** zero client methods in `src/council/client.ts` or UI in `SettingsWorkspaceView.tsx` / `KnowledgeVaultView.tsx` / `StudioExportMenu.tsx`. Need folder-picker/path config, dry-run/status persistence, Overleaf `.zip` download (`main.tex` + `references.bib` + rendered `figures/*.svg`), and fix Windows separator at `overleafGitBridge.ts:709`.
- **Dependencies, schema/migration, security & flags:** Check whether to add a small zip dependency (e.g., `jszip`/`fflate` or Node streaming tar.gz) since `package.json` currently has no zip/tar library. Persisted `sync_state` + `backup_runs` tables (`chats.db` **v8** in `PLAN.md`) and `backup.*` config in `app_settings`. Risks: backing up live WAL DBs with `fs.copyFileSync` risks corruption (must use `VACUUM INTO` or checkpoint under lock); path-traversal during archive/bundle restore (enforce `resolveSafeChildPath`); key-vault accidental inclusion if defaults flip. Feature flag: `includeKeysInBackup` default `false`, `backup.scheduleEnabled` default `false`.

---

### Workstream 9 — Claim-Level Provenance & Trust UI
- **Verdict:** **`partial`**
- **What already exists:**
  - `src/council/types.ts:422-464` (`CitationVerdict`, `EpistemicTier`, `CitationStance`, `CitationStanceSummary`, `CitationCheck` with `id, sectionSlug, claimText, evidenceId, verdict, auditor, auditorNote, checkedAt, boardSeq`).
  - `server/verification/types.ts:5-108` (`GranularVerdict`: `supported|numeric_mismatch|scope_overclaim|contradicted|unsupported|retracted|uncited_claim|unaudited`; `VerificationPath`; `GranularCitationCheck` with `confidence`, `matchedChunkIds`, `matchedTableIds`) + `server/verification/hybridVerifier.ts:1-918` + `server/epistemicEngine.ts:1-839`.
  - `server/engine/pipeline/auditAndFinalizeStage.ts:1-525` — runs `runAdversarialCitationAudit`, syncs verdicts into `research_ledger`, promotes verified items to `pinned_memory`, runs surgical remediation on flagged claims.
  - `src/council/citationStatus.ts:1-242` — strict worst-case severity precedence (`contradicted > unsupported > partially_supported > unaudited/pending > verified`).
  - `src/components/CitationBadge.tsx:1-412` + `EvidenceCitationExtension.tsx:1-80` — inline Tiptap citation pills with hover/focus popover (verdict, tier, `+support/-contrast` stance, retraction, snippet, auditor note).
  - `src/components/studio/StudioEvidenceDossierDrawer.tsx:1-418` — source dossier, amber bbox PDF reader jump, audited claims list, retrieval engine & scout piece. `StudioReferencesDossier.tsx:1-283` — references ledger.
  - `src/council/types.ts:882-887` — `StormRoundtableData.unresolvedTensions` (`positionA`, `positionB`, `evidenceIds`).
- **Exact gaps to finish:**
  - **Sentence-level linkage & producing model:** `CitationCheck` is only keyed by `[ev-*]` citations, not every report sentence. Extend schema (`sentenceHash`/`claimId`, `producingModel`, `auditorModel`, `granularVerdict`, `verificationPath`, `confidence`, `matchedChunkIds`, `contradictingEvidenceIds`) and persist from `hybridVerifier` / synthesis stage into `chats.db` & `session.citations`.
  - **"Why do you believe this?" panel:** `StudioEvidenceDossierDrawer` shows source + auditor note, not full chain (`sentence -> claim -> producing model -> source/page/bbox -> verbatim passage -> NLI/deterministic verdict + confidence -> auditor model + timestamp`).
  - **Confidence & disagreement UI + "Show contradicting evidence":** `CitationBadge`/`Dossier` show `citationStance` counts and `Conflict` badge, but lack confidence meter, multi-source conflict indicator on sentences, and one-click `"Show contradicting evidence"` filtering/opening contrasting excerpts (`citationStance.excerpts` + `contradicted` checks + `unresolvedTensions`).
  - **Reviewer mode (persisted & fed back):** **`missing`**. Need approve/reject/needs-edit decision per claim stored in SQLite (`claim_reviews` table: `council_id, claim_id, decision, note, reviewer, updated_at`), UI toggle `"Reviewer Mode"` in Report Studio, and prompt injection feeding rejected/approved claims back into subsequent synthesis, remediation, copilot, and STORM passes.
- **Dependencies, schema/migration, security & flags:** Additive schema fields on `CitationCheck` (backward-compatible optional fields) + new `claim_reviews` table in `chats.db` (assigned **v5** via `server/dbMigrations.ts`). Risks: sentence segmentation drift when user edits manuscript (use fuzzy anchor / `sentenceHash` fallback to mark stale reviews); cluttering reading typography (gate sentence overlays behind Reviewer Mode toggle). Feature flags: `reviewerMode` UI toggle, `injectClaimReviewsIntoPrompts` (default `true` when reviews exist).

---

### Workstream 10 — Collaboration & Review Workflow
- **Verdict:** **`partial`**
- **What already exists:**
  - `server/revisionsDb.ts:1-200` — SQLite WAL `report_revisions` table (`saveReportRevisionSnapshot`, `listReportRevisions`, `getReportRevisionById`, `deleteCouncilRevisions`).
  - `server/routes/phase2Routes.ts:558-616` — `GET /api/councils/:id/revisions`, `POST /api/councils/:id/revisions`, `POST /api/councils/:id/revisions/:revId/restore`.
  - `src/components/RevisionHistoryDrawer.tsx:1-402` — named checkpoints, timeline, line diff (LCS via `Uint16Array`, falls back to dump remove+add when `m*n > 200_000`), raw snapshot preview, restore.
  - `src/council/scholarlyExport.ts:898-989` (`exportAuditProofBundleHtml`) + `server/routes/exportRoutes.ts:162-193` (`/export/proof-bundle`) — standalone offline HTML **claim ledger** with SHA-256 + embedded manifest JSON (does **not** include rendered report prose/figures).
  - `src/components/studio/StudioExportMenu.tsx:191-204` — `Print / PDF` invokes `window.print()` (no provenance footnotes/appendix option).
  - `src/components/StormRoundtablePanel.tsx` + `InlineDiffBanner.tsx` — AI blind-spot triage (`open|resolved|dismissed`) and diff patches (not general user comments/suggestions).
- **Exact gaps to finish:**
  - **Comments, suggestions & resolve states:** **`missing`** (0 hits for report comments/suggestions/resolve state). Need `report_comments` table (`id, council_id, revision_id, anchor_quote, range_start, range_end, kind: comment|suggestion, proposed_text, body, author, status: open|resolved|dismissed, parent_id, created_at`), REST CRUD under `/api/councils/:id/comments`, Tiptap inline mark/margin thread UI, accept-suggestion → tracked diff apply.
  - **Snapshot compare A vs B:** `RevisionHistoryDrawer.tsx:126-129` only diffs `selectedSnapshot` against `currentMarkdown`. Add base/target selectors (`A vs B`), side-by-side + unified view, word-level diff, and replace `Uint16Array` (overflows >65,535 & drops to full replace at `m*n > 200k`) with Myers/patience line diff.
  - **Read-only shareable HTML & PDF with provenance:** Extend export to produce a single self-contained read-only HTML containing **rendered manuscript + inline interactive citation/claim popovers + provenance appendix + SHA-256 digest** (plus optional print/PDF stylesheet toggle `"Include Provenance Appendix"` and optional comments summary). Note: Playwright/headless PDF generation is absent; `window.print()` with `@media print` provenance appendix avoids heavy browser dep.
  - **Local multi-user assessment:** **OUT OF SCOPE** (recorded formally in `PLAN.md`). Council is architected as a single-user, loopback-first (`127.0.0.1`) desktop/local-server app with zero user/account tables, RBAC, password auth, or CRDT/OT locking (`server.ts:222-267` has only optional shared `COUNCIL_API_TOKEN`). Display-name attribution on comments/checkpoints/reviews + async exchange via read-only HTML, `.councilpack`, Obsidian, and Overleaf Git covers collaborative review safely without auth/sync complexity.
- **Dependencies, schema/migration, security & flags:** New `report_comments` table in `chats.db` (assigned **v7**, cascaded on `removeCouncilSession`). Risks: comment anchor drift after edits (store quote+context fallback and surface "orphaned anchor" state); XSS in exported share HTML (strict escaping, CSP `<meta>` header). Feature flags: `exportIncludeProvenanceAppendix`, `exportIncludeCommentsSummary`, `localAuthorName` (in `app_settings`).

---

### Workstream 11 — Reproducibility & Research Protocol
- **Verdict:** **`partial`**
- **What already exists:**
  - `server/discoveryAuditLog.ts:1-832` — SQLite WAL `discovery-audit.db` (`discovery_runs`, `discovery_query_log`) recording `initial_prompt`, `decomposed_sub_queries_json`, `providers_json`, `config_json`, `operation_type`, `sub_query`, `query_params_json`, `replay_key_sha256`, `executed_at`, `raw_hit_count`, `newly_discovered_paper_ids_json`, `saturation_metrics_json`, `replay_manifest_sha256`. Exports `exportDiscoveryReplayManifest`, `replayDiscoveryRun`, `deleteDiscoveryRunsForCouncil`. **Gap:** no HTTP route or UI consumes it yet.
  - `server/councilPack.ts:211-321` — exports `discovery-queries.json`, `prisma-log.json`, `extraction-matrix.json`, `model-ledger.json`, `verification-report.json`, `sources-sha256.json`. Note: `model-ledger.json` hardcodes `temperature: null` (`councilPack.ts:184`) and omits `prompt`.
  - `src/council/scholarlyExport.ts:793-892` (`buildAuditManifest` v2.0) — captures `councilId`, `reportRevision`, `reportSha256`, `model`, `claims`, `sources` only.
  - `src/council/researchSkills.ts:1-209` — 6 built-in prompt templates stored in `localStorage` (not structured protocols).
  - `server/prismaEngine.ts` + `src/components/matrix/Prisma2020Panel.tsx` — captures `inclusionCriteria` / `exclusionCriteria`.
- **Exact gaps to finish:**
  - **First-class protocol record & `.council.yaml`:** **`missing`**. Define versioned `ResearchProtocol` schema (`research_protocols` table + `.council.yaml` import/export noted in `docs/ROADMAP.md:36`): search strings/sub-queries, databases/providers, date range filters, inclusion/exclusion criteria, model IDs + catalog snapshot versions, temperatures/thinking levels/routing policy/Tier-4 flag, system prompt version + SHA-256 hashes, software version, and linked `discovery_run_id`.
  - **HTTP routes & UI:** expose `discoveryAuditLog` runs/manifests (`/api/councils/:id/protocol`, `/api/councils/:id/discovery-runs`), add editable Protocol panel in Studio/Overview.
  - **"Re-run this protocol" + run diff:** **`missing`**. Need action to launch a new run pinned to the saved protocol config (linked via `parentRunId`) + structured diff view comparing two runs (queries changed, papers added/removed, included/excluded flips, claim verdict changes, cost/latency delta).
  - **Embed protocol in proof bundle & exports:** include full `protocol` object in `buildAuditManifest` (`audit.json`), `exportAuditProofBundleHtml` (`proof-bundle.html`), `councilPack.ts` (`audit/protocol.json` + populate `temperature` & redacted `promptHash` in `model-ledger.json`), and Methods/Appendix option for `.docx`/`.tex`/`.typ`/`.md`.
- **Dependencies, schema/migration, security & flags:** Add `yaml` package (or minimal strict serializer/Zod validator) for `.council.yaml`; `research_protocols` + `protocol_runs` tables in `chats.db` (assigned **v6**). Risks: non-determinism across live APIs/models (label replay diff clearly as `"drift vs baseline"`, never claim byte-identical LLM regeneration); avoid leaking secrets/PII via raw prompt dumps (store `promptSha256` + opt-in redacted prompt). Feature flags: `protocolIncludeRedactedPrompts` (default `false`).

---

### Workstream 12 — Performance, Accessibility & Quality of Life
- **Verdict:** **`partial`**
- **What already exists:**
  - **Vector search & DB pragmas:** `server/libraryDb.ts:274-521,612-636,1900-2010` — `PRAGMA cache_size=-65536` (64 MB), `mmap_size=256 MB`, FTS5 `document_chunks_fts` + BM25, contiguous normalized `Float32Array` buckets with 4-wide unrolled cosine scan (`scanTopKVectors`), `MAX_VECTOR_CACHE_BYTES = 128 MB`.
  - **UI virtualization:** `src/components/matrix/useVirtualRows.ts:1-329` (variable-height ResizeObserver virtualizer), used in `BoardView`, `ChatMessageList`, `LeftNavigationRail`, `OverviewView`, `PieceInspectorDrawer`, `Prisma2020Panel`, `RiskOfBiasPanel`, `SubAgentChatView`, `VirtualizedMatrixGrid`.
  - **Keyboard & motion foundation:** `src/design/keyboard.ts`, `src/components/KeyboardShortcutsModal.tsx:1-124`, `src/components/ImportSourcesModal.tsx:91-122` (has focus trap + return focus), `src/components/app/AppOverlays.tsx:145-146` (`role="status" aria-live="polite"` toast), `<MotionConfig reducedMotion="user">`. Repo scan: **960 `aria-` attrs across 74 files**, **139 `tabIndex`/`role=`** vs **576 `onClick=`**.
  - **3-theme CSS tokens:** `src/index.css:45-188` (`light`, `sepia`, `dark`).
  - **Changelog:** `CHANGELOG.md:1-32` exists on disk only (not imported into UI).
- **Exact gaps to finish:**
  - **10k+ doc profiling & ANN/quantization:**
    - `libraryDb.ts:282,299-302` — 10k docs × ~25 chunks = ~250k chunks × 1536d × 4 B = **~1.54 GB Float32**, which exceeds `MAX_VECTOR_CACHE_BYTES` (128 MB); `storeVectorBucketWithCap` drops the bucket and **reloads + normalizes from SQLite on every query**. Need benchmark script (`scripts/profile_library_10k.ts`) measuring ingest docs/s, FTS5 p95, vector scan p95, RSS/heap, and implement either **int8 scalar quantization (4× smaller, ~385 MB)** or **binary/PQ + rescore (32× smaller, ~48 MB)** / optional `sqlite-vec` or HNSW index once threshold exceeded.
    - `libraryDb.ts:1286-1323` — `listLibraryDocuments()` is **unpaginated** (hydrates all rows into memory, filters `tag` in JS). Add keyset/LIMIT-OFFSET pagination + SQL tag filter.
    - **UI virtualization gap:** `src/components/KnowledgeVaultView.tsx` renders all `DocumentCard` items without `useVirtualRows`; `LeftNavigationRail.tsx:248` truncates at `.slice(0, 40)`.
  - **Accessibility pass:**
    - **Measured WCAG contrast failures in `src/index.css:45-188`:**
      - `light`: `--c-ink-muted` on `--c-recessed` = **4.27:1** (FAIL AA); `--c-ink-faint` on `--c-paper` = **2.88:1**, on `--c-desk` = **2.66:1**.
      - `sepia`: `--c-ink-muted` on `--c-recessed` = **4.34:1** (FAIL AA); `--c-signal-warn` on `--c-paper` = **4.48:1** (borderline FAIL); `--c-ink-faint` on `--c-paper` = **3.07:1**, on `--c-desk` = **2.79:1**.
      - `dark`: `--c-ink-faint` on `--c-paper` = **2.86:1**, on `--c-desk` = **3.08:1**.
    - Fix contrast tokens (darken muted/warn slightly in light/sepia; restrict `ink-faint` strictly to non-essential/disabled chrome or lift contrast).
    - `KeyboardShortcutsModal.tsx` lacks focus trap + focus restore on close.
    - Audit clickable non-button containers (e.g., `KnowledgeVaultView.tsx:165` `DocumentCard` `<div onClick>`), add skip-to-content link, roving `tabIndex` in tablists/menus, `aria-live` updates for streaming/audit completion, and axe-core/Playwright a11y sweep.
  - **Quality of life:**
    - **Onboarding checklist:** **`missing`**. Add dismissible first-run card on `HomeLaunchpadView.tsx` (configure provider or local Ollama, import first paper, run first research prompt, try citation dossier/audit).
    - **Actionable errors with fix actions:** **`missing`**. Replace plain error strings (`RevisionHistoryDrawer.tsx:238-245`, `KnowledgeVaultView.tsx:289`, etc.) with structured `{ code, message, fixLabel, fixAction }` mapping (`missing_key` → Open Providers, `ERR_AIR_GAP_VIOLATION` → Privacy Settings / Switch to Ollama, `budget_exceeded` → Raise Cap, `context_overflow` → Compact/Switch Model, `network` → Retry).
    - **In-app "What's New":** **`missing`**. Surface `CHANGELOG.md` entries via structured JSON/TS release feed + subtle version badge/modal (`localStorage` last-seen version).
- **Dependencies, schema/migration, security & flags:** Optional `axe-core` dev dep for automated a11y checks; benchmark script writes to temp dir only (never `.council-workspaces`). Additive `library.db` **v3** migration for quantized vectors / pagination index. Risks: changing CSS contrast tokens requires visual spot-check across all 3 themes and 7 chart engines; quantization slightly lowers recall@k (mitigate by oversampling 3–5× candidates and exact Float32 rescore from SQLite rowid). Feature flags: `vectorQuantizationMode` (`off | int8 | pq_rescore`), `onboardingDismissed`, `lastSeenVersion`.
