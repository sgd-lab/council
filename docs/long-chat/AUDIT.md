# Long-Lived Chat & Deep-Research Reliability — Codebase Audit

> Read-only synthesis of the backend audit (Node `v24.19.0`, `server.ts`, `server/`, `package.json`, `tsconfig.json`, tests) and frontend audit (`src/`, `index.html`, `DESIGN.md`, `src/main.tsx`, `src/index.css`, client tests) for making Council reliable across **normal chat**, **deep-research runs with sub-agents**, and **council/multi-model sessions** spanning **500+ turns and many hours**.
>
> All finding IDs (`A-xx`, `B-xx`, `C-xx`, `D-xx`) align 1-to-1 with [DESIGN.md](./DESIGN.md). No source code files were modified during this audit.

---

## Baseline Verification

| Check | Command | Exit | Result |
|---|---|---:|---|
| Runtime | `node -v` | 0 | `v24.19.0` |
| Typecheck | `npm.cmd run lint` (`tsc --noEmit`) | 0 | Passed |
| Production build | `npm.cmd run build` (`vite build`) | 0 | Passed |
| Automated tests | `npm.cmd test` (`node --import tsx --test "src/**/*.test.ts" "server/**/*.test.ts" "extensions/**/*.test.ts"`) | 1 | **452 tests / 62 suites: 449 passed, 3 failed**, 0 cancelled, 0 skipped, 0 todo (`584.4s`; 82 test files: 45 `server/`, 35 `src/`, 2 `extensions/`) |

> **Pre-existing baseline failures (recorded before any code edits):**
> 1. `server/engine/reportUpdateHandler.test.ts:227` — `validateAndNormalizeVisualBlock`: expected `'echarts'`, got `'chart'`.
> 2. `server/mcp/mcpServer.test.ts:501` — `Content-Length handshake, tools/list, all 6 tools/call, and resources/list+read`: expected `2`, got `0`.
> 3. `server/sync/ecosystemSync.test.ts:425` — Windows path separator mismatch: expected `['figures/accuracy.svg']`, got `['figures\\accuracy.svg']`.
>
> Note: On Windows PowerShell 5.1, `npm.ps1` is blocked by execution policy; `npm.cmd` runs the exact `package.json` scripts. Only `start.bat` and `stop.bat` were untracked in `git status --short` prior to these docs.

---

## Brief vs. Codebase Conflicts & Safe Resolutions

| # | Assumption / Brief Item | Actual Codebase State | Safe Resolution |
|---|---|---|---|
| **1** | Sessions, chat messages, and board posts are stored in SQLite WAL. | **False.** Sessions, chat, board, evidence, citations, members, activities, and reports live in **flat files** under `.council-workspaces/<councilId>/` (`server/workspaceStore.ts:158-249`, `server/costLedger.ts:143-150`). SQLite WAL (`node:sqlite` `DatabaseSync`) is currently used only for four auxiliary DBs: `library.db`, `revisions.db`, `extraction_queue.db`, and `discovery-audit.db` — none with `PRAGMA user_version` migrations (`A-01`, `A-05`). | Introduce a durable `node:sqlite` WAL store (`.council-workspaces/chats.db`) as the **single source of truth** with `PRAGMA user_version` + `schema_migrations`, rollbackable `up`/`down` migrations, and **automatic non-destructive startup migration** of existing flat-file workspaces (leaving originals intact as read-only backup) plus backward-compatible API/export projections. |
| **2** | LLM calls stream tokens to the client over SSE/WebSocket. | **False.** All LLM calls are **non-streaming** (`await res.json()` at `server/llmProviderClient.ts:565`; `generateContent` at `server/engine/modelGateway.ts:682,840`). There is no WebSocket server. SSE (`GET /api/councils/:id/stream`) pushes full session snapshots/deltas only when server stage/activity state mutates (`A-03`). | Add `streamUniversalLlmCompletion()` for providers supporting streaming (OpenAI-compat `stream: true`, Anthropic `stream: true`, Gemini `generateContentStream`), flushing partial text to SQLite (~500 ms) and emitting lightweight `chat_token_delta` SSE frames, with clean fallback to non-streaming when an endpoint rejects streaming. |
| **3** | Baseline test count assumed to be `188`. | Actual baseline is **452 tests / 62 suites** across **82** test files (`45` `server/**/*.test.ts`, `35` `src/**/*.test.ts`, `2` `extensions/**/*.test.ts`): **449 passed, 3 pre-existing failures** (`reportUpdateHandler.test.ts:227`, `mcpServer.test.ts:501`, `ecosystemSync.test.ts:425`). | Track zero new regressions against the 449 passing baseline; leave the 3 unrelated pre-existing failures clearly separated (and note `ecosystemSync.test.ts:425` is Windows backslash vs POSIX slash). |
| **4** | `package.json` `start` script runs the server cleanly (`node server.ts`). | `package.json:8` defines `"start": "node server.ts"`, while `server.ts` uses extensionless relative TypeScript imports and `tsconfig.json:7` omits `"node"` in `types` (`A-08`). `dev` uses `tsx server.ts`. | Document and align `start` to `node --import tsx server.ts` (or `tsx server.ts`) during Phase 3, matching `dev` and `test`; verify Node 24 startup without altering `vite` build output. |
| **5** | Web Clipper JSON payload limit is `12mb` (per comment in `server.ts:292`). | `server/routes/clipperRoutes.ts:190` actually mounts `express.json({ limit: '40mb' })` (`A-09`). | Reconcile comment and enforce explicit streaming/disk-backed or capped body handling so large ingest payloads cannot spike RSS. |
| **6** | `models.dev` snapshot provides context windows and pricing. | `scripts/update_models_dev_snapshot.ts:5-11,48-64` fetches `models.dev/api.json` (327 providers) but `compactModelsDevPayload` strips `limit.context`, `limit.output`, and `cost`, leaving only `['id', 'canonical_model_id', 'reasoning', 'reasoning_options']` (`B-08`). | Extend `compactModelsDevPayload` to retain `limit.context`, `limit.output`, and `cost`, paired with a conservative per-provider fallback table (`B-12`, `B-16`). |

---

## Finding Summary

| Section | Critical | High | Medium | Low | Total |
|---|---:|---:|---:|---:|---:|
| **A. Chat Data Flow** | 0 | 3 | 3 | 4 | **10** |
| **B. Context Assembly (10 Providers)** | 2 | 9 | 6 | 0 | **17** |
| **C. Failure & Leak Risks (Server `C-01`..`C-22`, Client `C-23`..`C-40`)** | 5 | 19 | 12 | 4 | **40** |
| **D. Reusable Assets & Visual Rules** | — | — | — | — | **26** |

---

## A. Chat Data Flow (Server & Client)

### Architecture Snapshot
- **Flat-file session store** under `.council-workspaces/<councilId>/` (`server/workspaceStore.ts:158-249`): `sections/*.md`, `board.jsonl`, `view.json`, `prefs.md`, `evidence.json`, `citations.json`, `chat.json`, `activities.json` (capped `.slice(-80)` at `L176`), `report.md`, `state.json`, optional `matrix.json`, `storm.json`, `prisma.json`; cost telemetry in `usage.json` (`server/costLedger.ts:143-150`).
- **Four separate `node:sqlite` (`DatabaseSync`) WAL DBs** (all configure `journal_mode=WAL`, `synchronous=NORMAL`, `foreign_keys=ON`, `busy_timeout=5000..8000`; `libraryDb.ts:540-557`, `extractionQueue.ts:324-377`, and `libraryDb.ts:2471-2484` use `BEGIN IMMEDIATE`):
  1. `library.db` (`server/libraryDb.ts:578-761`): `collections`, `documents`, `document_pages`, `document_chunks` (`embedding_blob` Float32 BLOB, `embedding_dim`, `embedding_model`), `document_chunks_fts` (FTS5 `porter unicode61`), `document_tables`, `document_metrics`, `document_collections`, `council_documents`, `vault_queries` (ring-capped at 25/council, `L2468-2485`), `migrated_legacy_vaults`, `annotations`. Optional encryption via `EncryptedPageStore` / SQLCipher probe (`L254-262`, `L771-836`).
  2. `revisions.db` (`server/revisionsDb.ts:47-67`): `report_revisions` (immutable Markdown snapshots, index on `(council_id, created_at DESC, revision DESC)`).
  3. `extraction_queue.db` (`server/extractionQueue.ts:236-278`): `extraction_jobs`, `extraction_cells` (FK `ON DELETE CASCADE`).
  4. `discovery-audit.db` (`server/discoveryAuditLog.ts:253-300`): `discovery_runs`, `discovery_query_log` (FK `ON DELETE CASCADE`, unique `(run_id, sequence_index)`, SHA-256 replay keys).
- **Server request & intent routing**: `POST /api/chat/research` (`server.ts:715-761`) -> `startChatResearchCouncil` (`server/councilEngine.ts:1114-1175`); `POST /api/councils/:id/chat` (`server.ts:1076-1126`) -> `continueChatResearch` (`server/councilEngine.ts:1177-1234`); `/edit` & `/retry` (`server.ts:1138-1204`) -> `editChatMessageAndResend` / `retryChatMessage` (`server/councilEngine.ts:1251-1375`); `/stop` (`server.ts:1128-1136`). `chatIntentRouter.ts` routes `chat_qa`/`report_edit`/`targeted_research_append` via `launchChatIntentAsync` (`server/councilEngine.ts:1040-1068`) -> `reportUpdateHandler.ts`, and `full_deep_research` via `launchPipelineAsync` (`server/councilEngine.ts:982-1032`) -> `executeChatResearchPipeline` (`server/engine/chatResearchPipeline.ts:40-228`) across 5 stages (`planningStage.ts`, `scoutStage.ts`, `critiqueAndMatrixStage.ts`, `synthesisStage.ts`, `auditAndFinalizeStage.ts`).
- **Council/multi-model turns**: `runMemberTurnWithDeps` (`server/engine/memberTools.ts:391-770`) exposes `read_board`, `post_message`, `council_wait`, `council`, `research_search`, `research_extract`, `write_section`, `read_section`, `audit_citation`.
- **Auxiliary routers**: `server/routes/providerRoutes.ts`, `phase2Routes.ts`, `libraryRoutes.ts`, `exportRoutes.ts`, `syncRoutes.ts`, `clipperRoutes.ts`, `wordAddinRoutes.ts`.
- **Client rendering & `localStorage`**: `ChatPane` (`src/components/ChatPane.tsx:46-635`) -> `ChatMessageList` (`src/components/chat/ChatMessageList.tsx:58-641`, `LiveCouncilActivityDrawer` on last message `L377-387`), `BoardView` (`src/components/BoardView.tsx:119-442`), `SubAgentChatView` (`src/components/SubAgentChatView.tsx:282-303,477-480`), `OverviewView` (`src/components/OverviewView.tsx:418-455,671-684`), `PieceInspectorDrawer` (`src/components/PieceInspectorDrawer.tsx:359-379`). Local keys (no IndexedDB/`sessionStorage`): `council.workspaceTabs.v1` (`src/components/app/workspaceNavigation.ts:33,167-190`, `src/components/app/useWorkspaceTabs.ts:94-99`), `council.composerDraft.v1:<scopeKey>` (`src/components/InlineLibraryScopePopover.tsx:19-42`, `src/components/ChatPane.tsx:168-170`, `src/components/HomeLaunchpadView.tsx:272,297`), `council.manuscript.draft.v1:<sessionId>` (`src/council/manuscriptAutosave.ts:1-176`, `src/components/studio/useStudioDraftState.ts:125-210`), `council.blockTier4Default.v1`, `council-theme`, `council.customResearchSkills.v1`, `council.studio.showReferences`, `council-report-toc-open`.
- **Build/scripts**: `package.json:6-15` (`dev`=`tsx server.ts`, `start`=`node server.ts`, `build`=`vite build`, `lint`=`tsc --noEmit`, `mcp`=`tsx server/mcp/stdioServer.ts`, `test`=`node --import tsx --test "src/**/*.test.ts" "server/**/*.test.ts" "extensions/**/*.test.ts"`). `tsconfig.json:1-28` (`ES2022`, `allowImportingTsExtensions: true`, `noEmit: true`, `types: ["vite/client"]`).

### Section A Findings

| ID | Severity | Finding | Location |
|---|---|---|---|
| **A-01** | **High** | **Monolithic flat-file session storage.** Chat, board, evidence, citations, members, report, and state are rewritten in full on every save with zero row-level append, no cross-file transactions, no pagination, and no FTS5 index over chat history. Cost telemetry lives separately in `usage.json`. | `server/workspaceStore.ts:158-249`; `server/costLedger.ts:143-150` |
| **A-02** | **High** | **Unpaginated full-session REST payloads & monolithic React state.** `GET /api/councils/:id` and `POST /api/councils/:id/chat` return the entire `CouncilSession` tree (all `chat`, `board`, `evidence` incl. `fullTextExcerpt`, `citations`, `members[].conversation`, `liveActivities`, `report`, `extractionMatrix`, `stormRoundtable`). Boot loads `listCouncils()`, `getProviders(false)`, `getLibrary()` (`src/App.tsx:289-332`); switching calls `getCouncil(id)` + `getUsage(id)` + `EventSource` with zero cursor/lazy sub-resource endpoints. | `server.ts:892-899,1076-1126`; `server/councilEngine.ts:279-297`; `src/App.tsx:112-119`; `src/council/types.ts:254-348,890-929`; `src/council/client.ts:171-173,560-589,597-636` |
| **A-03** | **High** | **No LLM token streaming.** Upstream providers use `await res.json()` / non-streaming `generateContent`. SSE (`GET /api/councils/:id/stream`, `createSseSessionHub` with `historyLimit=200`, 20s heartbeats, 5m idle cleanup) pushes full session snapshots/deltas (`session_snapshot`, `session_delta`, legacy `state`) only on stage/activity updates. No WebSocket exists. | `server/llmProviderClient.ts:565`; `server/engine/modelGateway.ts:682,840`; `server.ts:910-933`; `server/engine/sseDiff.ts:103-493`; `src/components/app/useSessionSubscription.ts:193-241` |
| **A-04** | **Medium** | **`listCouncilSummaries()` loads every session fully on every `GET /api/councils`.** Parses full `chat.json`, `board.jsonl`, `evidence.json`, and `report.md` across every workspace directory solely to build sidebar metadata. | `server/workspaceStore.ts:538-563` |
| **A-05** | **Medium** | **No SQLite migration framework (`PRAGMA user_version` absent).** All four existing `node:sqlite` WAL DBs rely solely on `CREATE TABLE IF NOT EXISTS`, with no version tracking, upgrade hooks, or rollback path. | `server/libraryDb.ts:606-760`; `server/revisionsDb.ts:53-67`; `server/extractionQueue.ts:242-278`; `server/discoveryAuditLog.ts:259-300` |
| **A-06** | **Medium** | **Library Q&A history is ephemeral in UI and ring-capped server-side.** `KnowledgeVaultView.qaMessages` lives only in React memory (lost on refresh/tab close); server caps `vault_queries` at 25 messages per council. | `src/components/KnowledgeVaultView.tsx:320`; `server/libraryDb.ts:2468-2485` |
| **A-07** | **Low** | **Duplicate legacy SSE client helper.** `councilClient.subscribeStream` uses `?legacy=1` separately from `useSessionSubscription`. | `src/council/client.ts:1071-1098` |
| **A-08** | **Low** | **`start` script & `tsconfig` Node types mismatch.** `package.json:8` invokes bare `node server.ts` despite extensionless relative TS imports in `server.ts`; `tsconfig.json:7` specifies `types: ["vite/client"]` without `"node"`. | `package.json:6-15`; `tsconfig.json:1-28` |
| **A-09** | **Low** | **Stale JSON body limit comment.** `server.ts:292` states the Web Clipper enforces a `12mb` limit, whereas the router actually mounts `express.json({ limit: '40mb' })`. | `server.ts:292`; `server/routes/clipperRoutes.ts:190` |
| **A-10** | **Low** | **Minimal SSE connection health UX.** Only a dot or `Reconnecting` pill is rendered — no last-event timestamp, sequence indicator, manual reconnect button, or degraded-data banner. | `src/components/WorkspaceTabBar.tsx:459-481` |

---

## B. Context Assembly Across All 10 LLM Providers

### Supported Providers (`server/providerKeyStore.ts:101-255,356-367`)
1. `gemini` — native `@google/genai` (`server/engine/modelGateway.ts:670-962`, `server/engine/memberTools.ts:560-725`)
2. `anthropic` — native `/v1/messages` with `cache_control: ephemeral` + `anthropic-beta: prompt-caching-2024-07-31` (`server/llmProviderClient.ts:643-740`)
3. `openai` — `/v1/chat/completions`, `prompt_cache_key`, `max_completion_tokens` for `o1`/`o3`/`o4`/`gpt-5` (`server/llmProviderClient.ts:742-846`)
4. `openrouter` — OpenAI-compat (`HTTP-Referer`/`X-Title`)
5. `ollama` — local OpenAI-compat `/v1` + native `/api/tags` & `/api/embed`
6. `lmstudio` — local OpenAI-compat `/v1`
7. `custom` — user `baseUrl` OpenAI-compat
8. `subq` — OpenAI-compat (`https://api.subq.ai/v1`)
9. `coarena` — OpenAI-compat (`https://coarena.ai/api/v1` + global fetch interceptor)
10. `crowllm` — OpenAI-compat (`https://crowllm.com/v1`)

### Existing Cost Ledger Strengths (`server/costLedger.ts`)
- `MODEL_PRICING_TABLE` (`L70-115`), `BudgetExceededError` (`L49-64`), `MAX_PERSISTED_RECORDS = 1000`, `MAX_SEEN_IDEMPOTENCY_KEYS = 5_000` (LRU-trimmed), `checkSessionBudgetOrThrow` (`L584-598`), `recordSessionLlmUsage` (`L607-709`), `recordSessionCacheSaving` (`L716-755`).
- Client surfaces cumulative `promptTokens`/`completionTokens`/`cachedTokens`/`totalTokens`/`totalCostUsd`/`budgetCapUsd` in `CouncilTraceView.tsx:139-156,333-427`, `SettingsWorkspaceView.tsx:362-448`, and compact `$cost` badge in `LeftNavigationRail.tsx:285-292` (`recentRecords` comment capped ~50 at `src/council/types.ts:1013-1014`).

### Section B Findings

| ID | Severity | Finding | Location |
|---|---|---|---|
| **B-01** | **Critical** | **Blind history/report/evidence slicing with zero compaction, memory, or recall.** `buildConversationTranscript` keeps only `.slice(-10)` messages × `.slice(0, 700)` chars (turns >10 are permanently invisible to Q&A). `handleChatQa` slices report to `9,000` chars (`L578`), evidence to `15` items × `260` chars (`L520-525,579`), `maxOutputTokens: 2048` (`L604`). `handleReportEdit` uses target section or first `8,000` chars (`L763`), `16` evidence items (`L743`), `maxOutputTokens: 3072`. `handleTargetedResearchAppend` uses `10` prior evidence items (`L1065`). | `server/engine/reportUpdateHandler.ts:512-525,578-580,604,743,763,1065` |
| **B-02** | **Critical** | **Zero `context_overflow` / `context_length_exceeded` error classification.** `classifyModelError` handles `402/429/401/403/404/5xx/abort`, but HTTP 400 overflow errors (`prompt is too long`, `maximum context length`, etc.) fall into `kind: 'unknown'`, `retryable: true`, quarantining the model for 30s (`L151-156`) and retrying blindly instead of compacting or switching windows. | `src/council/modelResilience.ts:79-158`; `server/engine/modelGateway.ts:121-136` |
| **B-03** | **High** | **Non-Gemini providers flatten history into one `[system, user]` pair.** Zero structured multi-turn `messages[]` role history and no native tool-use loop on non-Gemini council member turns. | `server/llmProviderClient.ts:676,764-767`; `server/engine/memberTools.ts:432-558` |
| **B-04** | **High** | **Council member turns ignore `member.conversation`.** Injects only last `18` board posts (untruncated!) and last `12` evidence snippets (`.slice(0, 180)`), losing the member's own prior reasoning/turns. | `server/engine/memberTools.ts:416-430` |
| **B-05** | **High** | **Hardcoded pipeline character caps + uncapped remediation input.** Follow-up report `.slice(0, 3400)` (`planningStage.ts:132-135`), gap check last `22` evidence × `170` chars (`critiqueAndMatrixStage.ts:174-177`), `MAX_SYNTHESIS_EVIDENCE_CHARS=38_000` / `MAX_SCOUT_BRIEFS_CHARS=16_000` / `MAX_CHAPTER_SUMMARIES_CHARS=14_000` / `maxSynthesisSources=40/28` / follow-up `.slice(0, 28_000)` (`synthesisStage.ts:55-57,222,713`), `MAX_CHAPTER_EVIDENCE_CHARS=36_000` / scout critique last `10` / brief first `14` (`scoutExecution.ts:20,147-155,231-239,320-337`), and uncapped `bodyForRemediation` markdown (`auditAndFinalizeStage.ts:220-235`). | `server/engine/pipeline/planningStage.ts:132-135`; `critiqueAndMatrixStage.ts:174-177`; `synthesisStage.ts:55-57,222,713`; `server/engine/scoutExecution.ts:20,147-155,231-239,320-337`; `auditAndFinalizeStage.ts:220-235` |
| **B-06** | **High** | **`callWithBoundedContinuation` clamps retries and duplicates full prompt.** Clamps `maxContinuations` to `Math.min(4, ...)` (silently overriding `5` passed by `synthesisStage.ts:94` and `auditAndFinalizeStage.ts:236`) and resends full `params.contents` + last `2400` chars on every continuation (`L391`), multiplying token cost and overflow risk. | `server/engine/modelGateway.ts:364-423`; `server/engine/pipeline/synthesisStage.ts:94`; `server/engine/pipeline/auditAndFinalizeStage.ts:236` |
| **B-07** | **High** | **No model-aware tokenizer & zero pre-dispatch context-window enforcement.** Uses `Math.ceil(chars / 4)` only; none of `llmProviderClient.ts`, `modelGateway.ts`, `reportUpdateHandler.ts`, or `chatResearchPipeline.ts` enforce `inputTokenLimit` before calling upstream. | `server/costLedger.ts:157-160`; `server/engine/contextPacker.ts:197-200` |
| **B-08** | **High** | **`models.dev` snapshot strips limits and pricing.** `compactModelsDevPayload` discards `limit.context`, `limit.output`, and `cost` from `models.dev/api.json` (327 providers), retaining only `['id', 'canonical_model_id', 'reasoning', 'reasoning_options']`. | `scripts/update_models_dev_snapshot.ts:5-11,48-64`; `server/data/models_dev_snapshot.json` |
| **B-09** | **High** | **Client lacks context-window meter, compaction trigger, markers, and pinned-memory UI.** `ChatComposer` estimates only the *draft* (`Math.round(draftWordCount * 1.3)`, shown at ≥20 words). `handleSendChatPrompt` / `editChatMessage` / `retryChatMessage` send prompt parameters only; users have zero visibility into what history reaches the model. | `src/components/ChatComposer.tsx:293-297,910-918`; `src/components/app/useCouncilSessionActions.ts:244-279,313-360` |
| **B-10** | **High** | **Direct `ai.models.generateContent` calls bypass `modelGateway` & `costLedger`.** Native Gemini member turns lack timeout guard, `abortSignal`, retry, circuit breaker, rate scheduler, and fallback models. `ragVault.ts` OCR and `askLibraryQuestion` additionally bypass `costLedger` and use unguarded `JSON.parse` (`L1059`). | `server/engine/memberTools.ts:560-725`; `server/ragVault.ts:58-82,1013-1067` |
| **B-11** | **High** | **`costLedger` swallows load/persist errors silently.** Empty `catch {}` on load/persist means a corrupted `usage.json` silently resets spend to `$0` and `budgetCapUsd` to `null`, disabling the hard spend cap. | `server/costLedger.ts:533-534,553-554` |
| **B-12** | **Medium** | **Missing/hardcoded token limits & silent model-switch UX.** `inputTokenLimit`/`outputTokenLimit` come mainly from live `/models` responses (hardcoded `200_000` for Anthropic; omitted for Ollama, SubQ fallback, curated Gemini seeds). `outputTokenLimit` is never displayed in UI. `handleModelChange` / `handleUpdateVisibleModels` swallow errors (`.catch(() => {})`), reset effort silently to `AUTO`, and give zero overflow warning when switching to a smaller window. | `server/modelCatalog.ts:67-96,221-232,275,340-341,356-363`; `src/council/modelCapabilities.ts:58-114,528-536,578-584`; `src/components/providers/ModelCatalogPanel.tsx:277,326-330`; `src/components/providers/types.ts:136-146`; `src/components/app/useCouncilSessionActions.ts:109-125,362-399`; `src/components/ChatPane.tsx:172-184` |
| **B-13** | **Medium** | **Anthropic `effectiveMaxTokens` ignores model output ceiling.** Computes `Math.max(requestedMaxTokens, thinkingBudget + 4096)` (up to `36,096` for `max`), risking 400 errors on models with lower output caps. | `server/llmProviderClient.ts:654-655` |
| **B-14** | **Medium** | **Non-Gemini fallback candidate builder omits provider config flags.** `buildFallbackModelCandidates` omits `openaiConfigured`, `anthropicConfigured`, `openrouterConfigured`, `ollamaConfigured`, `lmstudioConfigured`, `customConfigured` (relying on `entry?.available`, fragile before initial catalog refresh). | `server/engine/modelGateway.ts:575-595` |
| **B-15** | **Medium** | **Nested retry amplification.** Up to 5 fallback candidates × 3 transient retries (`maxRetries=2`) × 3 scheduled 429 retries (`max429Retries=2`) × 5 global fetch interceptor attempts on `coarena.ai`. | `server/coarenaFetchInterceptor.ts:109`; `server/engine/modelGateway.ts` |
| **B-16** | **Medium** | **`costLedger` sync disk writes, race-prone cap check, fallback pricing.** Runs sync `atomicWriteFile` per LLM call (`L552`); checks cap pre-call only without reservation (`L584-598`), letting parallel waves overshoot; falls back to `$0.50/$1.50` per 1M (`L117-121`) instead of `models.dev` pricing. | `server/costLedger.ts:117-121,552,584-598` |
| **B-17** | **Medium** | **Missing truncation/compaction/partial metadata on `ChatMessage`.** Only `FinalReportDocument.truncated`/`truncationWarning` is surfaced in UI; `CostUsageRecord.truncated` (`L973`) is unused and `ChatMessage` has no `truncated`/`compacted`/`partial` fields. | `src/council/types.ts:493-531,973`; `src/components/studio/StudioBanners.tsx:89-101`; `src/components/ReportStudioView.tsx:654` |

---

## C. Failure & Leak Risks (Server `C-01`–`C-22` & Client `C-23`–`C-40`)

### Server Findings

| ID | Severity | Finding | Location |
|---|---|---|---|
| **C-01** | **Critical** | **Superseded-run abort clobbers active run state & auto-`'verified'` shortcut.** When Run B aborts Run A: `chatResearchPipeline.ts` calls `handleStopped()`, overwriting `orchestrationStage = 'stopped'` and resetting **all** `working` members (including Run B's) to `'waiting'`. `handleChatQa`, `handleReportEdit`, and `handleTargetedResearchAppend` catch abort errors and unconditionally set `orchestrationStage = 'error'`. `handleTargetedResearchAppend` also mutates `evidence`/`report`/`citations` without checking `signal.aborted`, and hardcodes `verdict: 'verified'` (`L1125-1139`) without running verification. | `server/engine/chatResearchPipeline.ts:85-93,175-178`; `server/engine/reportUpdateHandler.ts:628-644,887-910,1051,1111,1125-1139,1190-1213` |
| **C-02** | **Critical** | **Destructive edit/retry truncation.** `editChatMessageAndResend` (and `retryChatMessage`, which delegates to it) overwrites `session.chat = [...session.chat.slice(0, idx), updatedUserMsg, newAssistantMsg]` with zero branching/snapshot and without rolling back `evidence`, `citations`, `board`, `report`, or `sections`. | `server/councilEngine.ts:1251-1375` (esp. `L1317`) |
| **C-03** | **Critical** | **Unbounded `session.board` & O(M×B) `rebuildNarratorView`.** `session.board` grows indefinitely in RAM, `board.jsonl`, and every SSE clone/diff; `rebuildNarratorView` rescans full `board`/`evidence`/`citations` on every activity, post, or stage update. | `server/engine/narratorAndActivity.ts:189,266-566` |
| **C-04** | **High** | **Unbounded `sessions` Map loaded eagerly at startup.** `initCouncilEngine` loads every council into RAM with zero LRU eviction; `chat`, `evidence`, `citations`, and retired/killed `members` (up to 60 conversation entries each) accumulate forever. | `server/councilEngine.ts:141,244-261` |
| **C-05** | **High** | **Unpersisted, uncleaned `prisma2020ByCouncil` & `robByCouncil` Maps.** All PRISMA 2020 and RoB assessment state is lost on server restart and leaked on `removeCouncilSession`. | `server/routes/phase2Routes.ts:72-73` |
| **C-06** | **High** | **Full-session deep clone & packet retention in `sseDiff.ts`.** Every broadcast executes `JSON.parse(JSON.stringify(session))` and retains `lastSnapshotByCouncil` + up to `200` serialized packets per session for 5m post-disconnect, causing severe GC/CPU/RAM spikes at 500+ turns. | `server/engine/sseDiff.ts:74-76,112-113,144-154` |
| **C-07** | **High** | **Incomplete crash/restart recovery.** Startup resets `member.state === 'working'` -> `'stopped'`, but leaves `session.orchestrationStage` and `assistantMsg.stage` stuck in `'planning'|'researching'|'synthesizing'|'auditing'`. Background extraction failures are swallowed (`.catch(() => undefined)`) and `recoverStaleRunningCells` is never called on startup. | `server/councilEngine.ts:250-256`; `server/routes/phase2Routes.ts:666,745,783` |
| **C-08** | **High** | **100% mid-generation output loss.** Because all LLM calls are non-streaming, any crash, timeout, abort, or disconnect mid-generation discards every generated token. | `server/llmProviderClient.ts:565`; `server/engine/modelGateway.ts:682,840` |
| **C-09** | **High** | **Non-atomic multi-file saves & Windows overwrite fallback.** `saveCouncilSessionAsync` writes files in parallel via `Promise.all` without cross-file atomicity; Windows `EPERM`/`EBUSY`/`EACCES` fallback writes directly over the target file (non-atomic). | `server/workspaceStore.ts:82-132,259-298` |
| **C-10** | **High** | **Single corrupt `board.jsonl` line drops entire session.** `loadCouncilSession` parses lines without per-line `try/catch`; one truncated line throws and returns `null`, making the whole session vanish. | `server/workspaceStore.ts:435-441,532-535` |
| **C-11** | **High** | **Synchronous full-body HTTP compression.** Custom middleware buffers entire responses (`chunks: Buffer[]`) and invokes `zlib.brotliCompressSync`/`gzipSync`, blocking the event loop on large session/export responses. | `server.ts:154-255` (esp. `L241-243`) |
| **C-12** | **High** | **No SSE write backpressure.** `writeSseFrame` ignores `res.write(...)` return value (no `drain` pause/coalesce), risking unbounded socket buffer growth for slow clients. | `server/engine/sseDiff.ts:78-91` |
| **C-13** | **High** | **In-memory `multer` upload buffering.** `multer.memoryStorage()` buffers up to `12 × 25 MB` uploads simultaneously in RAM. | `server.ts:1352-1358`; `server/routes/libraryRoutes.ts:43-49` |
| **C-14** | **High** | **Uncancellable scholarly/audit/matrix operations.** Only `runSessionStormRoundtable` registers with `sessionAuxControllers` (and aborts on client disconnect at `server.ts:1317-1342`). `wakeAllCouncilPieces`, `runManualCitationAuditPass` (unlinked `AbortController`), `runSessionMatrixExtraction`, `addSessionMatrixCustomColumn`, `enrichSessionEpistemicMetadata`, and `runSessionFullNliAudit` cannot be cancelled on stop/delete. | `server/councilEngine.ts:1394-1412`; `server/engine/scholarlyOps.ts:174`; `server.ts:1317-1342` |
| **C-15** | **Medium** | **Untracked `setTimeout`s & non-`.unref()`ed debounce timers.** `scheduleMemberWake` (`120ms`), `launchPipelineAsync` (`40ms`), and `launchChatIntentAsync` (`20ms`) are not cancelled on stop/remove; SSE `pendingTimers` lack `.unref()`. | `server/councilEngine.ts:891-906,997,1054`; `server/engine/sseDiff.ts:446-452` |
| **C-16** | **Medium** | **Losing `Promise.race` rejections risk `unhandledRejection`.** `withTimeoutSignal`, `runWithTimeoutGuard`, and `waveExecutor` do not attach `.catch()` to losing `fn(signal)` promises after timeout/abort rejects the race. | `server/llmProviderClient.ts:241-268`; `server/engine/modelGateway.ts:168-218`; `server/engine/waveExecutor.ts:234` |
| **C-17** | **Medium** | **Incomplete `gracefulShutdown`.** Never closes `discoveryAuditLog` (`closeDiscoveryAuditDb`), does not abort active runs, and forces `process.exit(0)` after 3s even with pending writes/SQLite checkpoints. | `server.ts:1653-1677` |
| **C-18** | **Medium** | **Unbounded/leaked caches & incomplete session deletion.** `ledgerCache` (`costLedger.ts:128`), `saveGenerationByCouncil` (`workspaceStore.ts:251,565-573`), `vectorCacheByDim` (full-library Float32 load, `libraryDb.ts:282`), `modelQuarantineMap` (lazy expiry only, `modelResilience.ts:25`), `mediaCache` (`60 × 5 MB` = up to `300 MB`, `server.ts:140,491-494`); `removeCouncilSession` skips `phase2Routes` Maps, `extractionQueueStore`, `discoveryAuditLog`, and `saveGenerationByCouncil`. | `server/costLedger.ts:128`; `server/workspaceStore.ts:251,565-573`; `server/libraryDb.ts:282`; `src/council/modelResilience.ts:25`; `server.ts:140,491-494`; `server/councilEngine.ts:404-417` |
| **C-19** | **Medium** | **Duplicate ID risk from `.length + 1` counters.** Used for `ev-N` and `cit-N` (unlike safe max-ID scanners in `reportUpdateHandler.ts:930-940` and `multiPartPlanner.ts:471-488`); breaks immediately if arrays are compacted or pruned. | `server/engine/memberTools.ts:233,271,362,492`; `server/engine/pipeline/planningStage.ts:257`; `server/engine/pipeline/scoutStage.ts:110,516`; `server/routes/phase2Routes.ts:406` |
| **C-20** | **Medium** | **No per-session write mutex.** Concurrent `POST /chat`, `PUT /report`, `wakeAllCouncilPieces`, `matrix/extract`, `storm/run`, and async mutations race on the shared in-memory `CouncilSession`. | `server/councilEngine.ts:141` |
| **C-21** | **Medium** | **Inline raw tool payloads in `member.conversation`.** Stores full `toolArgs`/`toolResult` objects (e.g., full `read_section` text, up to 100 full `read_board` posts) in memory and wire payloads. | `server/engine/memberTools.ts:694-704` |
| **C-22** | **Low** | **Weak session ID suffix.** `Date.now().toString(36).slice(-4)` can collide within the same millisecond or wrap every ~19 days if the slug matches. | `server/councilEngine.ts:433` |

### Client Findings

| ID | Severity | Finding | Location |
|---|---|---|---|
| **C-23** | **Critical** | **`resyncFromServer()` resets `lastSeq = null`.** Disables `packet.prevSeq !== state.lastSeq` validation, causing the next SSE delta to apply blindly onto `fresh` even on mismatched sequence numbers. | `src/components/app/useSessionSubscription.ts:70-72,138-148` |
| **C-24** | **Critical** | **Unchecked `applyDeltaOp` + silent `catch {}` blocks.** `sd` splices without length/offset checks; `ai` indexes `base[idx]` unchecked; `ak` drops missing items silently. `handleSnapshot`, `handleDelta`, and `handleLegacyState` wrap JSON parse and `applyDeltaOp` in empty `catch {}` blocks — corrupt frames vanish silently without resync or error UI. | `src/council/sseDelta.ts:275-349`; `src/components/app/useSessionSubscription.ts:196-231` |
| **C-25** | **High** | **Dual-writer race between REST handlers and SSE `streamState`.** `useSessionSubscription` keeps `streamState` in a private closure while ~15 handlers in `useCouncilSessionActions` (plus `ReportStudioView`/`StormRoundtablePanel`) call `setSession(updated)` directly. The next SSE delta re-applies onto stale `streamState.session`, reverting REST updates. | `src/components/app/useSessionSubscription.ts:126,208-221`; `src/components/app/useCouncilSessionActions.ts:255-279,306-360,401-601` |
| **C-26** | **High** | **Session-load & `getUsage()` REST vs SSE races.** When `session_snapshot` beats initial `getCouncil()`, `streamState.lastSeq === null` skips `setSession`, **but** lines 163-169 still overwrite `sessionUsage`, `selectedModel`, `selectedThinking`, `selectedProvider`, and `selectedResearchMode` with stale REST data. `getUsage()` (`L186-191`) also lacks a seq guard. | `src/components/app/useSessionSubscription.ts:155-191` |
| **C-27** | **High** | **Zero virtualization across all long-lived feeds.** `ChatMessageList` (also mounts `<motion.div>` spring entrance per message), `BoardView`, `SubAgentChatView`, `PieceInspectorDrawer`, `OverviewView` activity feed, and `LeftNavigationRail` render every row into DOM even though `useVirtualRows` already exists. | `src/components/chat/ChatMessageList.tsx:159-180,616`; `src/components/BoardView.tsx:345-350`; `src/components/SubAgentChatView.tsx:477-480`; `src/components/PieceInspectorDrawer.tsx:365-378`; `src/components/OverviewView.tsx:675-682`; `src/components/LeftNavigationRail.tsx:546-564` |
| **C-28** | **High** | **1-second re-render storm across full chat history.** `ChatPane` holds `elapsedSec` in state (1s `setInterval`) and passes it into `ChatMessageList`, re-rendering all 500+ messages every second and re-running unmemoized `sanitizeChatOutput(msg.text)` + `.split('\n\n')` + `renderInlineChatProse` regexes on every assistant turn. | `src/components/ChatPane.tsx:124,141-151,549`; `src/components/chat/ChatMessageList.tsx:172-173,318-325` |
| **C-29** | **High** | **Unbounded client payloads + `deepClone` in delta ops.** Full `CouncilSession` (incl. `member.conversation` raw tool payloads) stays live in React state, gets deep-cloned via `deepClone` during delta patching, and triggers full `JSON.parse`. `KnowledgeVaultView.qaMessages` also grows unboundedly. | `src/council/types.ts:254-348,890-929`; `src/council/sseDelta.ts:261-273,278,287,316`; `src/components/KnowledgeVaultView.tsx:320` |
| **C-30** | **High** | **No HTTP timeout, abort default, retry/backoff, or response validation in `CouncilClient.request()`.** Hung requests spin forever; malformed 200 OK bodies silently resolve as `{}` cast to `T`. | `src/council/client.ts:155-165` |
| **C-31** | **High** | **Draft loss & cross-chat corruption on async send / session switch.** `ChatPane.handleSubmit` clears `draft` and `localStorage` before `await onSendPrompt`; switching sessions mid-flight restores a failed prompt into the *new* session's composer. `handleSendChatPrompt` also lacks an active-session check before `setSession(updated)`. | `src/components/ChatPane.tsx:360-383`; `src/components/app/useCouncilSessionActions.ts:255-279`; `src/components/HomeLaunchpadView.tsx:444-445` |
| **C-32** | **High** | **Lost partial state on refresh & missing reconnect resync.** No client persistence of in-progress streamed output or run start time (`elapsedSec` resets to `0` on refresh); SSE `onerror` flips status to `Reconnecting`, and `onopen` never calls `resyncFromServer()`. | `src/components/ChatPane.tsx:141-151`; `src/components/app/useSessionSubscription.ts:233-238` |
| **C-33** | **Medium** | **Unused client upload validation & unbounded raw prompt size.** `validateUploadedDocumentMeta` (`MAX_VAULT_FILE_BYTES = 25 MB`, `MAX_VAULT_BATCH_FILES = 5`) is never called by `ChatPane` or `handleChatVaultUpload`. Large paste suggests `.md` offload at `2500` chars (`chatHelpers.tsx:16`, duplicated at `HomeLaunchpadView.tsx:108`), but raw prompts have no hard cap. | `src/components/app/useCouncilSessionActions.ts:603-637`; `src/components/ChatPane.tsx:408-434`; `src/council/ragCore.ts:144-145,192-212` |
| **C-34** | **Medium** | **Un-debounced draft writes, swallowed quota errors & leaked drafts.** `saveComposerDraft` writes on every keystroke; quota errors are silently swallowed; `handleDeleteSession` never removes `council.composerDraft.v1:<id>` or `council.manuscript.draft.v1:<id>`. | `src/components/InlineLibraryScopePopover.tsx:30-42`; `src/council/manuscriptAutosave.ts:77-88`; `src/components/app/useCouncilSessionActions.ts:166-192` |
| **C-35** | **Medium** | **Auto-scroll fights reading history & misses intra-message growth.** Unconditional `scrollIntoView` triggers on `messages.length`/`orchestrationStage` even when scrolled up, yet doesn't follow text appended inside the current message. | `src/components/chat/ChatMessageList.tsx:90-92` |
| **C-36** | **Medium** | **Sub-agent timeline dedup collisions & sort fragility.** Dedup key `${kind}:${title.slice(0, 48)}` drops distinct turns sharing prefixes over 500+ turns; `timestamp.localeCompare` breaks across mixed timezone offsets. | `src/components/SubAgentChatView.tsx:282-303` |
| **C-37** | **Medium** | **Stale session refs/drafts on session switch.** `CouncilTraceView` initializes `budgetDraft` once without `useEffect` sync (unlike `SettingsWorkspaceView.tsx:136`); `BoardView.initialMaxSeqRef` is computed once on mount, causing rows above the prior session's max seq to animate as new arrivals. | `src/components/CouncilTraceView.tsx:154-156`; `src/components/BoardView.tsx:138,348` |
| **C-38** | **Medium** | **Uncleaned `setTimeout` timers across 9 components.** Fire-and-forget timers without unmount cleanup. | `src/components/ChatPane.tsx:215,233`; `src/components/BoardView.tsx:427`; `src/components/ExtractionMatrixPanel.tsx:766`; `src/components/StormRoundtablePanel.tsx:451`; `src/components/LiveOrchestrationGraph.tsx:668`; `src/components/PdfPassageViewer.tsx:321,1032,1225,1232,1344,1420,1448`; `src/components/pdf/AnnotationsSidebar.tsx:89`; `src/features/visuals/VisualRenderer.tsx:193`; `src/features/visuals/engines/MarkmapEngine.tsx:145` |
| **C-39** | **Low** | **Unmemoized `LiveCouncilActivityDrawer` counters.** While display slices last 12 items, `runningCount`, `searchCount`, and `totalDurationMs` scan the full `activities` array every render. | `src/components/chat/LiveCouncilActivityDrawer.tsx:193-196` |
| **C-40** | **Low** | **Missing `<MotionConfig reducedMotion="user">` & `animate-pulse` violations.** CSS honors `prefers-reduced-motion` (`src/index.css:805-823`), but `motion/react` JS springs still animate without `<MotionConfig>`. Five sites use `animate-pulse` despite `DESIGN.md:161`. | `src/main.tsx:1-5`; `src/index.css:805-823`; `src/components/chat/ChatHeaderBar.tsx:514`; `src/components/LeftNavigationRail.tsx:154`; `src/components/studio/StudioMoreMenu.tsx:121`; `src/components/pdf/AnnotationsSidebar.tsx:182`; `src/components/PdfPassageViewer.tsx:1740` |

> Existing good client cleanup verified: `EventSource` close/listeners (`useSessionSubscription.ts:243-251`), `AbortController` (`StormRoundtablePanel.tsx:254-266,352-384`; `PdfPassageViewer.tsx:733`), `ResizeObserver`/replay interval (`LiveOrchestrationGraph.tsx:545-558,601-609`), matrix polling interval (`ExtractionMatrixPanel.tsx:241-261`), `beforeunload` autosave flush (`useStudioDraftState.ts:125-142`).

---

## D. Existing Reusable Modules & `DESIGN.md` Visual Rules

### Backend Reusable Assets (`D-01`–`D-16`)

| ID | Module | Reusable Capabilities |
|---|---|---|
| **D-01** | `server/engine/contextPacker.ts` | `fuseReciprocalRank`, `rerankWithMmr`, `buildProvenanceHeader`, `packContextWithBudget` (strict `maxTokenBudget` hard guard, numeric table-row reservation, telemetry). Reuse for Layer 4 packing & `recall`. |
| **D-02** | `server/engine/multiPartPlanner.ts:449-488` | `compactRollingContext`, `RollingContextEntry`, `CompletedPartCheckpoint`, `getMaxEvidenceNumber` (existing rolling summary compaction & safe max-ID allocator). |
| **D-03** | `server/libraryDb.ts` | Proven `node:sqlite` WAL pattern (`BEGIN IMMEDIATE`, `prepareCached`, `mmap_size`, `busy_timeout`), FTS5 `porter unicode61`, `Float32Array` vector cache + SIMD-unrolled `scanTopKVectors`, `hybridSearchLibrary`/`Async`, `vault_queries` ring buffer. |
| **D-04** | `server/ragVault.ts` | `embedTextsWithCache`, `embeddingTwoTierCache` (content-addressed 2-tier cache), `packLibrarySearchHits`, `retrieveVaultEvidenceForCouncil`, `withVaultLock` (`L86-107`). |
| **D-05** | `server/reranker.ts` | Local + API reranker already wired in `libraryDb.ts:2053,2118`. |
| **D-06** | `server/engine/promptPrefixCache.ts` | `buildSharedPdfPrefixContext` & `PromptPrefixCache` (byte-identical canonical prefix for Anthropic `cache_control` / OpenAI `prompt_cache_key`). Extend to Layer 1–3 prefix. |
| **D-07** | `server/engine/llmResponseCache.ts` & `server/engine/unifiedCache.ts` | Two-tier L1 LRU + L2 atomic NDJSON disk cache with byte budgets, TTL/SWR, negative caching, and abort-aware singleflight. |
| **D-08** | `server/costLedger.ts` | `estimateTokensFromChars`, `MODEL_PRICING_TABLE`, `BudgetExceededError`, `checkSessionBudgetOrThrow`, idempotency-key deduplication, `cacheSavings`. |
| **D-09** | `server/revisionsDb.ts` | Immutable SQLite snapshot pattern (reusable for turn checkpoints / edit branches). |
| **D-10** | `server/extractionQueue.ts` | Durable SQLite job queue with pause/resume/retry/`recoverStaleRunningCells` (reusable for background compaction & embedding backfill). |
| **D-11** | `server/discoveryAuditLog.ts` | Append-only SHA-256 replay-verified audit ledger pattern (reusable for compaction provenance & summary-to-source lineage). |
| **D-12** | `server/engine/sseDiff.ts` & `src/council/sseDelta.ts` | Sequence-numbered SSE hub with cursor replay & delta ops (extend with windowed slices, `chat_token_delta`, and backpressure). |
| **D-13** | `server/engine/providerCircuitBreaker.ts`, `src/council/rateLimiter.ts`, `server/engine/waveExecutor.ts` | Backoff/jitter, circuit breaker, RPM/concurrency scheduler, bounded wave execution with `completedIds`/`previousResults`. |
| **D-14** | `server/encryptedPageStore.ts` | AES-256-GCM encrypted SQLite page store + SQLCipher probe for optional encryption at rest. |
| **D-15** | `server/engine/scoutExecution.ts:213-289` | `synthesizeScoutTrackBrief` structured high-density dossier compressor pattern. |
| **D-16** | `scripts/update_models_dev_snapshot.ts` & `server/reasoningRegistry.ts` | Fetches & caches `models.dev/api.json` (327 providers); extend `compactModelsDevPayload` to preserve `limit.context`, `limit.output`, and `cost`. |

### Frontend Reusable Assets (`D-17`–`D-25`)

| ID | Module | Reusable Capabilities |
|---|---|---|
| **D-17** | `src/components/matrix/useVirtualRows.ts:1-329` | Tested dynamic-height row virtualizer (`ResizeObserver`, `measureRowHeight`, `scrollToRow`, rAF throttling). Reuse for chat, board, sub-agent, overview, and piece inspector feeds. |
| **D-18** | `src/council/manuscriptAutosave.ts:1-176`, `src/components/studio/useStudioDraftState.ts:50-360`, `src/components/studio/StudioBanners.tsx:50-101` | Debounced autosave, draft recovery, and calm folio conflict/truncation banners (`pending-remote-update-banner`, `report-truncated-banner`). |
| **D-19** | `src/components/CouncilTraceView.tsx:333-427`, `src/components/SettingsWorkspaceView.tsx:362-448`, `src/components/providers/types.ts:136-146`, `src/components/StormTelemetryStrip.tsx:1-554` | Telemetry/budget bar, `formatContextWindow()`, and compact FSM/DAG/cache-hit progressive disclosure strip. |
| **D-20** | `src/components/CitationBadge.tsx:1-412` & `src/components/studio/StudioEvidenceDossierDrawer.tsx:1-418` | Spring portal Evidence Preview Card and dossier slide-over drawer (reuse for memory/citation provenance and compacted-marker links). |
| **D-21** | `src/components/RevisionHistoryDrawer.tsx:1-402` & `src/components/InlineDiffBanner.tsx:1-310` | Snapshot list, LCS line diff, and restore controls (reuse for inspecting compacted summaries vs archived turns or memory edits). |
| **D-22** | `src/components/chat/LiveCouncilActivityDrawer.tsx:22,58-148` & `src/components/ChatPane.tsx:408-434` | `summarizeSwarmProgress`, `MAX_VISIBLE_ROSTER_CHIPS = 12`, and `LARGE_PASTE_THRESHOLD = 2500` smart `.md` offload chip. |
| **D-23** | `src/council/sseDelta.ts`, `src/council/modelResilience.ts`, `src/council/modelCapabilities.ts`, `src/council/outputSanitizer.ts` | Delta ops, error classifier (extend with `context_overflow`), capability fields, sanitizer (memoize per `(id, length, updatedAt)`). |
| **D-24** | `src/components/InlineLibraryScopePopover.tsx:471-517` | `PAGE_SIZE = 5` client-side scope pagination pattern. |
| **D-25** | `src/components/OverviewView.tsx:734-789`, `researchSkills.ts`, `src/components/BoardView.tsx:63-65,150-170` | `session.prefs` (`prefs.md` editor) memory seeds, custom workflows, and `#seq` 900ms warm amber ink-sweep jump. |

### `D-26` — Root `DESIGN.md` Visual Rules (Mandatory for All New Long-Chat UX)
- **Three-theme semantic CSS tokens only (`var(--c-*)`)** — zero hardcoded light hexes, never pure `#000`/`#FFFFFF` (`DESIGN.md:124-130,156,162`):
  - *Light (`Alabaster Paper`)*: desk `#F4F2EC`, paper `#FCFBF8`, recessed `#EAE6DC`, elevated `#FFFFFF`, ink `#12171D`, accent `#164E63`, active `#C2410C`, done `#15803D`, warn `#B45309`, error `#B91C1C`.
  - *Sepia (`Archival Folio`)*: desk `#EFE9DC`, paper `#F8F4EA`, ink `#1E1915`, accent `#9A3412`.
  - *Dark (`Obsidian Telemetry`)*: desk `#0C0E12`, paper `#131720`, elevated `#202736`, ink `#EDEAE2`, accent `#38BDF8`, active `#FB923C`, done `#4ADE80`, warn `#FBBF24`, error `#F87171`.
- **Accent restraint** (`DESIGN.md:132-135`): solid ink (`--c-btn-ink-bg`) for primary actions; petrol/sky & terracotta strictly for active rings, citation pills, committed selections; `signal-warn`/`warn-tint`/`warn-border` for near-limit context & recovery states; `signal-error`/`error-tint` for overflow/failed turns.
- **Typography** (`DESIGN.md:68-105,136-140`): `Fraunces` (`font-editorial`) for headings/manuscript/compacted summary prose; `Plus Jakarta Sans` for UI chrome/labels; `JetBrains Mono` (`font-mono tabular-nums`) for context meter counts, token metrics, `#seq` ranges, `[04]` refs, timestamps, latency, and `<kbd>` hints.
- **Motion & performance** (`DESIGN.md:107-113,142-151,158`): `motion/react` tokens (`springSnappy` 520/34, `springTactile` 380/28, `springDrawer` 320/32, `easeEditorial` `[0.16, 1, 0.3, 1]`, `pressScale` `0.982`), `layoutId` shared-element tabs, 900ms warm amber `#seq` ink-sweep without remounting, `<MotionConfig reducedMotion="user">`, `React.memo` rows, `Map`/`Set` pre-indexing in `useMemo`.
- **Explicit bans** (`DESIGN.md:120-122,160-163`): no purple/indigo/pink gradients, neon glows, glassmorphism blobs, `animate-pulse` skeletons/dots, or flat static shadcn-style tabs.

---

## Resolution Status (`A-01`–`C-40`, Post-Phase 5)

All implementation phases (1–4), independent adversarial review (`#25`), High/Medium review fixes (`#26`), and 520-turn soak verification (`server/engine/longChatSoak.test.ts`) are complete.

| ID | Status | Resolution Notes |
|---|---|---|
| `A-01` | **Deferred (compat)** | `chats.db` (SQLite WAL) is authoritative for sessions, messages, board, artifacts, pinned memory, summaries, checkpoints, ledger & FTS5. Legacy flat-file projection writes are retained in `workspaceStore.ts` for backward compatibility / exports. |
| `A-02` | **Fixed** | Added windowed pagination REST endpoints (`/messages?limit&beforeSeq`, `/board`, `/artifacts/:id`, `/pinned-memory`, `/branches`, `/runs/:runId/resume`, `/context-budget`, `/recall`, `/compact`); full session GET kept for compat. |
| `A-03` | **Fixed** | `streamUniversalLlmCompletion` + throttled SQLite `partial_text` flushes + lightweight `chat_token_delta` SSE events. |
| `A-04` | **Fixed** | `listCouncilSummaries()` queries SQLite summary columns only; `migrateLegacyWorkspacesOnStartup()` memoized per workspaces root (resettable via `resetLegacyMigrationCache` / `force: true`). |
| `A-05` | **Deferred** | `server/dbMigrations.ts` (`PRAGMA user_version`, `schema_migrations`, rollbackable `up`/`down`) implemented on `chats.db`; adoption across the 4 legacy auxiliary DBs deferred per `DESIGN.md:82`. |
| `A-06` | **Fixed** | `KnowledgeVaultView.qaMessages` hydrated/capped from persisted `vault_queries` (25). |
| `A-07` | **Fixed** | Removed duplicate `?legacy=1` `councilClient.subscribeStream` helper. |
| `A-08` | **Deferred (partial)** | `package.json` `start` updated to `node --import tsx server.ts`; `tsconfig.json` `types` still omits `"node"`. |
| `A-09` | **Fixed** | Reconciled Web Clipper JSON body-limit comment and cap. |
| `A-10` | **Fixed** | Added SSE health/reconnect/degraded banners with `streamSeq` and **Resync Now** (`LongChatStatusBanners`). |
| `B-01` | **Fixed** | 4-layer token-budgeted context assembler (`contextAssembler.ts`) + hierarchical verified rolling compaction (`compactionEngine.ts`) + hybrid FTS5/vector `recall` (`chatRecall.ts`). |
| `B-02` | **Fixed** | `context_overflow` classified with `quarantineMs: 0`; `tryOverflowRecovery` compacts and retries in both standard and streaming paths, replacing stale `cachedPrefix` with `recovered.cachedPrefix`. |
| `B-03` | **Fixed** | Structured multi-turn `messages[]` passed across all 10 providers. |
| `B-04` | **Fixed** | Council member turns receive bounded `member.conversation` digest with artifact previews/IDs + `recall` tool. |
| `B-05` | **Deferred (partial)** | Remediation input bounded & planning injects pinned subset; legacy hardcoded char caps remain in `synthesisStage.ts`, `scoutExecution.ts`, `planningStage.ts:141`, and `critiqueAndMatrixStage.ts:175`. |
| `B-06` | **Fixed** | `callWithBoundedContinuation` honors `maxContinuations` up to 5 with compact continuation window. |
| `B-07` | **Fixed** | Per-provider token estimation (`tokenCounter.ts`) with code/JSON density multiplier, safety margin, and EMA calibration from provider usage. |
| `B-08` | **Deferred (partial)** | `scripts/update_models_dev_snapshot.ts` & `reasoningRegistry.ts` preserve/read `limit` and `cost`; live network regeneration of `server/data/models_dev_snapshot.json` pending online run (`modelCatalog.ts` fallbacks active offline). |
| `B-09` | **Fixed** | Shipped `ContextMeter`, `CompactedMarker` (+ inspect drawer), `PinnedMemoryDrawer` (+ message pin action), and `LongChatStatusBanners`. |
| `B-10` | **Fixed** | Native Gemini member turns and `ragVault.ts` calls route through managed gateway + `costLedger` (note: `ragVault.ts:76` sets `skipBudgetCheck: true`). |
| `B-11` | **Fixed** | `costLedger.ts` logs corrupt `usage.json`, backs up `.corrupt-<ts>`, and preserves `budget_cap_usd` fail-safe from `chats.db`. |
| `B-12` | **Fixed** | Context window source metadata (`live_api` / `models_dev` / `fallback`), per-provider fallbacks, and non-blocking model-switch warning with **Compact & Switch**. |
| `B-13` | **Fixed** | Anthropic `effectiveMaxTokens` clamped to model `outputTokenLimit`. |
| `B-14` | **Fixed** | All 10 `isLlmProviderConfigured(p)` flags passed into `buildFallbackModelCandidates`. |
| `B-15` | **Fixed** | Centralized retry budget inside `modelGateway` (`maxAttempts = 3` per model, max 3 candidates, interceptor retries disabled when managed). |
| `B-16` | **Fixed** | Debounced async persistence, `reserveSessionBudget` pre-flight reservations, and `models.dev` pricing lookup. |
| `B-17` | **Fixed** | Added `status`, `partialText`, `truncated`, `truncationReason`, `artifactIds`, `seq`, `branchId`, `runId`, and `startedAt` to `ChatMessage`. |
| `C-01` | **Fixed** | `activeRuns` ownership map (`isActiveRun(councilId, runId)`) guards every mutation/`catch`/`finally`; removed auto-`'verified'` shortcut. |
| `C-02` | **Fixed** | Non-destructive `forkChatBranchFromMessage` creates isolated `chat_branches` preserving parent branch messages. |
| `C-03` | **Fixed** | Board posts live in `chat_board_messages`; `BOARD_MEMORY_TAIL_LIMIT` and `BOARD_SESSION_HYDRATION_TAIL_LIMIT` cap RAM/hydration at 200 posts; incremental `rebuildNarratorView`; board compaction & dense hydration paginate past 500 posts. |
| `C-04` | **Fixed** | Bounded LRU hot-session cache (`DEFAULT_MAX_HOT_SESSIONS = 16`, never evicting active runs); lazy startup hydration. |
| `C-05` | **Fixed** | `prisma_2020_json` and `rob_assessments_json` persisted in `chat_sessions`. |
| `C-06` | **Fixed** | `buildWindowedWireSession` windows SSE frames to 60 chat turns / 100 board posts and caps delta history buffer at `8 MB` / 200 frames. |
| `C-07` | **Fixed** | `recoverInterruptedRunsOnStartup` marks stale checkpoints/messages `'interrupted'` preserving `partial_text`, resets `orchestration_stage='stopped'`, and calls `recoverStaleRunningCells()`. |
| `C-08` | **Fixed** | Streaming + throttled `partial_text` flushes; fixed `isActive: () => isRunOwner()` in all 3 handlers so abort/stop always commits the final `partial_text` flush to SQLite. |
| `C-09` | **Fixed** | SQLite WAL primary storage + Windows `EPERM`/`EBUSY`/`EACCES` rename retry (`fsAtomic.ts`). |
| `C-10` | **Fixed** | Per-line `JSON.parse` salvage in legacy `board.jsonl` migration; corrupt lines recorded as `diagnostic` artifact. |
| `C-11` | **Fixed** | Replaced sync compression with streaming async `zlib` middleware (`httpCompression.ts`), bypassing SSE/binary responses. |
| `C-12` | **Fixed** | SSE backpressure checks `res.write()`, pauses on `false`, coalesces `chat_token_delta`, and triggers snapshot resync past 200 frames / `8 MB`. *(Minor note: `emitTokenDelta` does not push into `historyByCouncil`, so reconnect mid-token triggers one self-healing `resyncFromServer()`.)* |
| `C-13` | **Fixed** | `multer` switched to disk-backed temp storage (`uploadTemp.ts`) with cleanup in `finally`. |
| `C-14` | **Fixed** | Scholarly/audit/matrix/wake ops registered with `sessionAuxControllers` and linked to disconnect aborts. |
| `C-15` | **Fixed** | Session timers tracked in `sessionTimers` Map cleared on stop/remove; SSE debounce timers `.unref()`ed. |
| `C-16` | **Fixed** | Losing `Promise.race` promises attach `.catch(() => {})` across timeout/wave helpers. |
| `C-17` | **Fixed** | `gracefulShutdown` aborts active runs, flushes partial writes, and closes all 5 SQLite DBs cleanly. |
| `C-18` | **Fixed** | Bounded `ledgerCache` (32), `vectorCacheByDim` (`128 MB`), `modelQuarantineMap` (256), `mediaCache` (24 / `48 MB`), and complete session-delete cleanup. |
| `C-19` | **Fixed** | Monotonic SQLite `next_evidence_num` / `next_citation_num` counters (`UPDATE ... RETURNING`). |
| `C-20` | **Fixed** | Per-session async mutex `withSessionLock(councilId, fn)` guards mutating endpoints. |
| `C-21` | **Fixed** | Tool payloads >1.5 KB offloaded to `chat_artifacts` with `{ artifactId, preview }` inline. |
| `C-22` | **Fixed** | Council IDs append 6 hex chars (`crypto.randomBytes(3)`) verified unique against `chat_sessions`. |
| `C-23` | **Fixed** | `resyncFromServer()` stores authoritative server `streamSeq` / `X-Council-Stream-Seq`. |
| `C-24` | **Fixed** | Strict bounds checking in `applyDeltaOp` (`DeltaApplyError`); removed silent `catch {}` blocks. |
| `C-25` | **Fixed** | Single SSE state writer in `useSessionSubscription` reconciled strictly by `streamSeq`. |
| `C-26` | **Fixed** | `getCouncil()` metadata and `getUsage()` guarded by `activeCouncilIdRef` + `seq`. |
| `C-27` | **Fixed** | Virtualized `ChatMessageList`, `BoardView`, `SubAgentChatView`, `PieceInspectorDrawer`, `OverviewView`, and `LeftNavigationRail` via `useVirtualRows`. |
| `C-28` | **Fixed** | Isolated 1s timer in leaf `<ElapsedTicker>`; memoized output sanitization/parsing. |
| `C-29` | **Fixed** | Windowed scroll-up pagination, lazy artifact fetching, and capped `qaMessages` hydration (25). |
| `C-30` | **Fixed** | `CouncilClient.request()` enforces timeout/abort, bounded GET/502-504 retries, and strict response validation. |
| `C-31` | **Fixed** | Origin-scoped `{ councilId, draft }` snapshot recovery on failed sends and active-session guards. |
| `C-32` | **Fixed** | Persisted `startedAt`, live `partial_text` streaming, and `EventSource.onopen` reconnect resync. |
| `C-33` | **Fixed** | Upload validation wired (`25 MB` / `5` files); oversized paste `.md` offload warning + raw prompt cap. |
| `C-34` | **Fixed** | Debounced draft persistence (`250 ms`), quota warning banner, and cleanup on session delete. |
| `C-35` | **Fixed** | Sticky-bottom auto-scroll with `"Jump to latest ↓"` pill when scrolled up. |
| `C-36` | **Fixed** | `SubAgentChatView` timeline deduplicated by `(source, id)` and sorted by `Date.parse(timestamp)` + `seq`. |
| `C-37` | **Fixed** | Synced `CouncilTraceView.budgetDraft` and reset `BoardView.initialMaxSeqRef` on session switch. |
| `C-38` | **Fixed** | Shared `useSafeTimeout` unmount cleanup across components. |
| `C-39` | **Fixed** | Memoized `LiveCouncilActivityDrawer` counters keyed on `activities`. |
| `C-40` | **Fixed** | `<MotionConfig reducedMotion="user">` in `src/main.tsx` and 0 `animate-pulse` violations across `src/`. |

*Additional adversarial review fixes applied post-audit (`#26`):* boundary-regex citation ID matching in `verifyCompactionSummary` (`ev-10` no longer satisfies missing `ev-1`), and atomic `runInTransaction` commit for multi-chunk compactions (zero partial summaries committed if a later chunk fails verification).
