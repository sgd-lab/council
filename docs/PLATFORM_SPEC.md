# Council — Complete Platform Specification (AI-Agent & Benchmarking Reference)

> **Purpose:** Single-file, ground-truth inventory of every shipped feature, subsystem, provider, database schema, transport protocol, security boundary, UI workflow, and known gap in **Council Research Studio**. Structured so an AI agent or technical reviewer can accurately compare Council against other AI research, synthesis, reference-management, or multi-agent platforms and identify concrete improvement opportunities.
>
> **Verification basis:** Derived directly from the codebase (`server.ts`, `server/`, `src/`, `extensions/`, `eval/`, `package.json`). No unbuilt or speculative features are listed as shipped.

---

## 1. Identity, Positioning & Tech Stack

- **Category:** Local-first, open-source (MIT), citation-audited multi-agent research, evidence synthesis, and archival writing studio.
- **Target users:** Academic researchers, PhD/clinical reviewers, policy analysts, technical investigators, and long-form writers who need verifiable provenance, BYOK/local model control, and local data ownership.
- **Core stack:**
  - **Runtime:** Node.js 22+ (Node 24 recommended for native `node:sqlite` `DatabaseSync` without native C++ addons).
  - **Backend:** Express 4 (`server.ts`), WebSockets (`ws` with `permessage-deflate`), Server-Sent Events (SSE), `multer` (disk-backed uploads), `docx`, `mammoth`, `xlsx`, `pdfjs-dist`, `zod` v4, `@google/genai`, built-in `zlib`/`crypto`.
  - **Frontend:** React 19, Vite 8 (with vendor/engine bundle splitting), Tailwind CSS v4 (`@tailwindcss/vite`), Zustand v5 (`src/stores/`), `@base-ui/react` accessible primitives (`src/components/ui/`), custom Swiss-editorial icon & subagent mascot library (`src/components/icons/`), Tiptap v3 (`@tiptap/react` + StarterKit, Table, Typography, Placeholder + TermDrift/QuoteGuard/WritingRecord extensions), `@legendapp/list` virtualization, `motion/react`, `unified`/`remark`/`rehype` + `katex`.
  - **Visualizations:** 3 lazy-loaded Tier-A engines (`echarts` 6, `@xyflow/react` 13 + `elkjs`, `markmap`) + KaTeX math + interactive SVG forest plots (`InteractiveForestPlot.tsx`).
  - **Storage:** 7 local SQLite WAL databases under `.council-workspaces/` + AES-256-GCM encrypted key vault + disk-spilled content-addressed blobs.
  - **Verification suite:** 137 test files (`node --expose-gc --import tsx --test`), 796+ automated unit, integration, adversarial, stress, and soak tests (including 520-turn long-chat and 12-feature soak suites), plus an 8-case golden evaluation benchmark (`npm run eval`) and GitHub Actions CI (`.github/workflows/eval.yml`).

---

## 2. Multi-Agent Research & Subagent Orchestration

Council operates **two integrated orchestration layers**:

### 2.1 Chess-Table Research Pipeline (`server/councilEngine.ts`, `server/engine/`)
- **8 distinct agent roles** coordinated over an append-only `#seq`-ordered board:
  - `coordinator` (King / Chair): decomposes briefs, allocates subagent models (`swarmAllocation.ts`), governs completion.
  - `strategist` (Queen): manages cross-section dependencies, terminology, and multi-part planning (`multiPartPlanner.ts`).
  - `scout-*` (Knight): parallel retrieval across web, academic, and local library meshes (`scoutExecution.ts`).
  - `author-*` (Rook): drafts isolated manuscript sections strictly from grounded evidence records (`synthesisStage.ts`).
  - `auditor-*` (Bishop): adversarial claim-level NLI verification (`auditAndFinalizeStage.ts`, `auditAndPolish.ts`).
  - `extractor-*` (Pawn): structured extraction for Evidence Matrices (`extractionQueue.ts`).
  - `monitor` (Sentinel): detects stalled runs and emits `#seq`-referenced wakeups.
  - `narrator` (Scribe): maintains live telemetry views and attention queues (`narratorAndActivity.ts`).
- **5 checkpointed pipeline stages (`server/engine/pipeline/`):** `planningStage` → `scoutStage` → `synthesisStage` → `critiqueAndMatrixStage` → `auditAndFinalizeStage`.
  - Supports crash resume (`POST /api/councils/:id/runs/:runId/resume`), stage-level re-run truncation (`rerun-from`), full run replay (`replay`), standalone STORM DAG checkpointing with `idempotencyKey` deduplication, and `run_step_traces` timeline observability.
- **Wave execution & strict run ownership:** `waveExecutor.ts` schedules concurrent subagents under provider RPM/concurrency limits; per-session write mutex (`withSessionLock`) and monotonic `runId` + `AbortController` ownership prevent stale async writes.
- **Strict chat intent routing (`chatIntentRouter.ts`, `reportUpdateHandler.ts`):**
  - Modes: `auto`, `research`, `chat`, `edit_report` (persisted across edits, retries, and tab switches).
  - `edit_report` routes exclusively to targeted section edits or inline visual/graph generation with prompt-to-heading matching, Zod visual-spec repair, and single strict retry—never accidentally re-triggering full research.
  - Supports `fast` vs `deep` research modes, configurable subagent counts, and pinned models.

### 2.2 Event-Sourced Subagent & Thread Orchestrator (`server/orchestration/`, `server/providers/ByokProviderAdapter.ts`)
- **Dedicated SQLite event store & projection DB (`orchestration.db` v1):** Tables for `orch_events`, `orch_command_receipts`, `orch_effect_outbox`, `orch_threads`, `orch_runs`, `orch_run_attempts`, and projections via a dedicated `SqliteWorkerClient` (with stripped `execArgv` and N+1-free SQL).
- **Batched 4-lane effect outbox (`EffectOutbox.ts`, `EffectWorker.ts`):** Separates `control` (high-priority interrupts/stops), `turns`, `titles`, and `housekeeping` lanes with batched claims/settlements, lease ownership, retry backoff, and resend-waiting flags.
- **Real-time WebSocket + REST control plane:** `/ws/orchestration` (17 JSON-RPC methods with `permessage-deflate`) and 19 REST routes (`/api/orchestration/*`) with coalesced live deltas (`ThreadLiveEventCoalescer.ts`), replay budgets (`LiveStreamBudget.ts`), and optimized `ThreadStream.ts` deltas.
- **Interactive subagent capabilities:**
  - Parent → child delegation (`delegateTaskTool.ts`, `DelegateLaunches.ts`) up to tree depth 3.
  - Live **steering** of active/completed subagent threads (`POST /api/orchestration/threads/:id/steer`), single-child stop, cascading wave stop on the control lane, turn-scoped retry, thread fork, rollback, and **hot model/provider switching** (`ProviderSwitchService.ts`, `ContextHandoffService.ts`) rendered with an editorial handoff divider (`SwissMetroSplitIcon` + provider marks).
  - Runtime modes (`read_only`, `supervised`, `auto_research`, `full_access`) with ceiling enforcement (`DispatchModeLimit.ts`), usage-limit recovery (`usageLimitRecovery.ts`), and inline **approval/question request cards** (`ChildThreadApprovals.tsx`).
  - Frontend surfaces: relocated left-sidebar `Agents` tab (`Sessions | Files | Agents`), 6 bespoke subagent category mascots (`SubagentMascotIcons.tsx`: `Scout`, `Critique`, `Synthesis`, `Coordinator`, `Analyst`, `Coder`), virtualized `SubagentsPanel.tsx` (`LegendList`), and interactive `SideThreadPane.tsx`.

---

## 3. Scholarly & Editorial Intelligence Suite (`projects.db` v10)

Council ships **10 lazy-loaded Studio feature panels** (`src/components/studio/featurePanelRegistry.ts`) backed by `projects.db` v10, `FeatureRuntime` L1/L2 content-hashed caching (`server/engine/featureRuntime.ts`), off-main-thread text matching (`textMatchWorker.ts`), abortable query hooks (`useAbortableQuery.ts`), and 11 dedicated Express routers:

1. **Multi-Chapter Projects (`projectsDb.ts`, `projectsRoutes.ts`, `ProjectChaptersDrawer.tsx`):** Groups sessions into ordered chapters (`thesis`, `book`, `paper`, `investigation`, `systematic_review`) with word-count aggregation and content hashes.
2. **F1 — "Has My Idea Already Been Done?" (`noveltyEngine.ts`, `noveltyDb.ts`, `noveltyRoutes.ts`, `NoveltyGridPanel.tsx`):** Decomposes a planned contribution into question, population, method, and setting, compares closest library/discovered papers (`same | partly_same | different`) with grounding passages, and proposes differentiation wording.
3. **F2 — "Why Do These Studies Disagree?" (`disagreementEngine.ts`, `disagreementDb.ts`, `disagreementRoutes.ts`, `DisagreementPanel.tsx`):** Lines up positive, null, and negative studies across sample, dose, measure, design, and year, highlighting separating patterns explicitly labeled as hypotheses to test.
4. **F3 — "Same Word, Different Meaning" (`termDriftEngine.ts`, `termDriftDb.ts`, `termDriftRoutes.ts`, `TermDriftExtension.ts`, `TermDriftPanel.tsx`):** Maps how each source defines and operationalizes key terms and highlights draft passages relying on conflicting definitions.
5. **F4 — "Audit My Own Draft" (`draftAuditEngine.ts`, `draftAuditDb.ts`, `draftAuditRoutes.ts`, `DraftAuditPanel.tsx`, `AuditItemDiffCard.tsx`):** Audits full manuscripts/chapters against `library.db` into `supported`, `stretched`, `not_supported`, `cites_review`, or `source_unavailable`, showing exact field/sentence mismatches and exporting a fact-check sheet.
6. **F5 — "Quote & Borrowed-Wording Guard" (`quoteGuardIndex.ts`, `quoteGuardDb.ts`, `quoteGuardRoutes.ts`, `QuoteGuardExtension.ts`, `QuoteGuardPanel.tsx`):** Zero-LLM plain-text shingle index (`library_notes`, `library_shingle_index`) tagging notes as `quote | paraphrase | my_thought`, flagging altered quotes character-by-character, highlighting close unquoted matches, and auto-cleaning shingles on vault deletion.
7. **F6 — "Does My Argument Hold Together?" (`coherenceEngine.ts`, `coherenceDb.ts`, `coherenceRoutes.ts`, `coherenceRules.ts`, `ArgumentCoherencePanel.tsx`, `CoherenceFlowGraph.tsx`, `CoherenceTraceMatrix.tsx`):** Links aims → methods → results → conclusions across project chapters, flagging orphan aims, over-claimed conclusions, and sample-size/term drift.
8. **F7 — "Supervisor Round Trip" (`wordRoundTripParser.ts`, `roundTripTasks.ts`, `roundTripDb.ts`, `roundTripRoutes.ts`, `SupervisorRoundTripPanel.tsx`, `ResponseLetterModal.tsx`, `docxExporter.ts`):** Imports Word `.docx` tracked changes and comments while preserving `council-cite:` bookmark links (including multi-citation IEEE/Vancouver runs), converts comments into tasks (`accept | answer | find_evidence`), and drafts page-referenced response letters.
9. **F8 — "My Writing Record" (`writingRecordDb.ts`, `writingRecordRoutes.ts`, `WritingRecordExtension.ts`, `WritingRecordPanel.tsx`, `aiUseStatementGenerator.ts`):** Records a local edit-provenance timeline (`typed`, `pasted`, `ai_drafted`, `ai_edited`) and generates an AI-use statement explicitly framed as supporting evidence rather than proof.
10. **F12 — "Meta-Analysis You Can Click Through" (`metaAnalysisMath.ts`, `metaAnalysisDb.ts`, `metaAnalysisRoutes.ts`, `InteractiveForestPlot.tsx`, `MetaAnalysisPanel.tsx`):** Deterministic fixed-effect and DerSimonian-Laird random-effects pooling ($I^2$, $\tau^2$, $Q$), leave-one-out sensitivity, Egger's asymmetry, and interactive forest plots linking back to study rows.

*Hardening:* Includes `FeatureRuntime` cache diagnostics endpoint & UI, sensitive audio backup/bundle embargo gating (`server/embargoExportGate.ts`), and `twelveFeaturesSoak.test.ts`.

---

## 4. Model, Search, Academic & Speech Providers

### 4.1 LLM Providers (10 Built-In)
| Provider ID | Protocol | Key Required | Notes |
|---|---|---|---|
| `gemini` | Native `@google/genai` | Yes | Gemini models, embeddings, Google Search grounding, streaming |
| `openai` | OpenAI-compatible | Yes | GPT / o-series reasoning models, `text-embedding-3-small`, custom base URL |
| `anthropic` | Native `/v1/messages` | Yes | Claude models with extended thinking, prompt prefix caching, custom base URL |
| `openrouter` | OpenAI-compatible | Yes | Unified gateway to 200+ frontier & open models, custom base URL |
| `ollama` | OpenAI-compatible | No (Local) | Zero-cost private models & embeddings; auto-discovers local models (`GET /api/providers/ollama/models`) |
| `lmstudio` | OpenAI-compatible | No (Local) | Local OpenAI-compatible inference server (`http://127.0.0.1:1234/v1`) |
| `custom` | OpenAI-compatible | Optional | Any self-hosted/third-party endpoint (vLLM, Groq, DeepSeek, Together, Azure) with connection tester |
| `subq` | OpenAI-compatible | Yes | SubQ Savant reasoning & Snap fast models |
| `coarena` | OpenAI-compatible | Yes | Multi-model router with resilient fetch interceptor (`coarenaFetchInterceptor.ts`) |
| `crowllm` | OpenAI-compatible | Yes | OpenAI-compatible aggregator catalog |

### 4.2 Model Catalog, Reasoning Registry & Reliability (`server/modelCatalog.ts`, `server/reasoningRegistry.ts`, `server/engine/`)
- **Live catalog + `models.dev` metadata:** Merges live provider discovery with cached/bundled `models.dev` context limits, pricing, and reasoning metadata (`scripts/update_models_dev_snapshot.ts`), plus user-curated visible models and per-model reasoning overrides (`auto | effort | toggle | fixed | none`).
- **Provider reliability layer (`providerReliability.ts`, `providerCircuitBreaker.ts`, `streamingHelper.ts`, `structuredOutputRepair.ts`):**
  - Per-provider RPM & concurrency schedulers (`rateLimiter.ts`) with customizable limits.
  - Generalized circuit breakers (`CLOSED | OPEN | HALF_OPEN`) across 429, 5xx, timeout, network/DNS, and stream stall.
  - Inter-chunk stream-stall watchdogs across Gemini, Anthropic, and OpenAI-compat with `emittedAnyText` non-replay guard and `MAX_TOKENS` automatic continuation (including mid-word seam joining).
  - Persisted ordered fallback chains, bounded Zod/JSON repair (`callStructuredJsonWithReliability`), and live provider health/latency probing (`POST /api/providers/health/probe`).
- **Cost & quality routing (`costQualityRouter.ts`, `cascadingRouter.ts`, `costEstimator.ts`, `costLedger.ts`):**
  - Routing presets: `fast`, `balanced`, `max_rigor` + per-task model overrides (`routing.taskOverrides`).
  - Cascading escalation (model tier or same-model `thinkingLevel`) on low confidence or validation failure.
  - Pre-run USD/token cost estimation (`POST /api/councils/estimate-cost`, `POST /api/chat/estimate`).
  - Per-call token/USD/cache-savings ledger (O(1) amortized updates) with pre-flight reservations, hard `BudgetExceededError` caps, and proactive soft-cap actions (`Downgrade`, `Raise Cap`, `Stop`).
- **Multi-layer caching (`unifiedCache.ts`, `fastCache.ts`, `llmResponseCache.ts`, `promptPrefixCache.ts`, `featureRuntime.ts`):**
  - L1 memory + disk-indexed append-only L2 with debounced flushes (tombstone-safe, `SIGINT`-safe), stale-while-revalidate (SWR), singleflight request coalescing, negative caching, deterministic LLM response cache (`cache.policy: off | deterministic | auto`), provider-native prompt prefix caching, and `FeatureRuntime` scholarly cache.

### 4.3 Web & Academic Search Mesh (13 Providers)
- **Keyless / built-in academic & web indices (6):** `openalex`, `arxiv`, `pubmed`, `crossref`, `google_search` (Gemini grounding), `context_dev`.
- **Optional BYOK web/extraction providers (7):** `tavily`, `perplexity` (Search & Sonar), `xai` (Live Search), `tinyfish`, `brave`, `exa` (neural search), `firecrawl` (search-to-Markdown).
- **Routing policy:** `auto` or single-provider mode, per-provider enable/disable, RPM/concurrency tracking, cooldowns, and fallback to Google Search.

### 4.4 Cloud Speech-to-Text Providers (4 Built-In, `server/speech/`)
- `openai` (`gpt-transcribe`), `xai` (`grok-voice-transcribe-2.0`), `openrouter` (`google/gemini-2.5-flash` with ZDR catalog filtering), `elevenlabs` (`scribe_v3`).
- Real-time browser PCM16 16 kHz capture via `AudioWorklet` (`src/speech/pcmWorklet.ts`, `pcmResampler.ts`), WebSocket streaming (`/ws/speech`) and REST fallback (`POST /api/speech/transcribe`, up to 25 MiB audio / 10 min session), silence filtering, filler-word removal (`fillerWords.ts`), custom vocabulary & alias replacement (`customWords.ts`), optional LLM transcript post-processing (`postProcessing.ts`), live waveform pill (`VoiceInputPill.tsx`, `VoiceLevelLine.tsx`), and global dictation shortcut (`useDictationShortcut.ts`).

---

## 5. Long-Lived Durable Chat & Context Engine (`chats.db` v8)

Designed and soak-tested for **500+ turn** sessions (`server/engine/longChatSoak.test.ts`):
- **Authoritative SQLite WAL store (`server/chatsDb.ts`, `server/dbMigrations.ts`):** Rollbackable `up`/`down` migrations with SHA-256 checksums, `BEGIN IMMEDIATE` transactions, incremental upsert-only `saveCouncilSessionToDb` with branch/partial fingerprint invalidation, prepared statement cache, `chat_fts_map` rowid index, monotonic `ev-N`/`cit-N` counters, idempotency-key deduplication, bounded LRU hot-session cache (16), and non-destructive legacy flat-file migration.
- **4-layer token-budgeted context assembly (`contextAssembler.ts`, `tokenCounter.ts`):** Per-provider self-calibrating token estimation, `context_overflow` classification without provider quarantining, and multi-turn `messages[]` formatting across all 10 providers.
- **Verified hierarchical compaction (`compactionEngine.ts`):** Never deletes raw messages. Builds linked `compaction_summaries` (hierarchical rollups `L1`–`L6+`) with Zod validation and boundary-checked citation/anchor/numeric preservation; automatic retry and fail-closed fallback.
- **Hybrid long-term recall & artifact offloading (`chatRecall.ts`):** Synchronous FTS5 (`chat_fts` + `chat_fts_map`) + Float32 vector (`chat_embeddings`) recall injected into Layer 4b and exposed as agent tools (`recall`, `read_artifact`). Payloads >1.5 KB offload to `chat_artifacts`; payloads >512 KB spill to `.artifacts/<sha256>.blob` with SHA-256 integrity checks.
- **Non-destructive branching & streaming durability:** Editing or retrying any past message spawns a `chat_branches` branch instead of deleting history. Coalesced token deltas, shared SSE snapshots, and throttled SQLite `partial_text` flushing preserve output across aborts/restarts and prevent reconnect resync storms.
- **Frontend long-chat UX:** Windowed scroll-up pagination, `ContextMeter`, `CompactedMarker`, `PinnedMemoryDrawer`, `LongChatStatusBanners`, delta SSE (`sseDiff.ts`) with replay buffer & `Last-Event-ID` resync, session-switch race guards, and origin-scoped draft recovery.

---

## 6. Global Library, Document Parsing, Retrieval & Reader (`library.db` v3)

- **Cross-project SQLite WAL library (`server/libraryDb.ts`, `server/ragVault.ts`):**
  - Tables: `collections`, `documents`, `document_collections`, `council_documents`, `document_pages`, `document_chunks`, `document_tables`, `document_metrics`, `chunks_fts` (`porter unicode61` + `document_chunks_fts_map`), `annotations`, plus citation graph & alert tables.
  - **High-scale performance (v3):** Int8 scalar-quantized vector cache (`embedding_i8_blob`, `embedding_i8_scale`) with binary min-heap + 8×-unrolled dot product, batched embeddings, and exact Float32 rescoring (~4× memory compression, 1.0000 recall@10, profiled at 10k docs / 50k chunks via `scripts/profile_library_10k.ts`), SQL-paginated `GET /api/library`, and virtualized Library/Rail lists.
  - **Hybrid search & packing:** BM25 FTS5 + vector cosine fusion + reranker (`server/reranker.ts`) + incremental $O(K \cdot N)$ RRF/MMR token-budget context packing (`contextPacker.ts`) with guaranteed budget for structured tables.
- **Multi-format local ingestion (`server/documentParser.ts`, `server/importers.ts`):**
  - Local files: PDF (with normalized per-chunk `[x, y, w, h]` bounding boxes via `pdfjs-dist`), DOCX (`mammoth`), XLSX/CSV (`xlsx`), Markdown, JSON, plain text, and images (with optional self-hosted Docling `DOCLING_API_URL` & vision OCR fallback).
  - Academic & reference importers: batch **DOI**, **arXiv ID**, **PMID**, **URL**, **BibTeX**, **RIS**, **Unpaywall / Europe PMC Open Access** full-text fetch, and **Zotero** (read-only local `zotero.sqlite` or Web API v3).
  - Universal `Ctrl+V` clipboard ingestion (screenshots, images, PDFs, Markdown, long text) and drag-and-drop uploads.
- **Universal Document Reader (`PdfPassageViewer.tsx`, `AnnotationsSidebar.tsx`, `KnowledgeVaultView.tsx`):**
  - Interactive `pdfjs-dist` viewer with fast indexed Find/open, amber bounding-box passage jumps, persistent PDF highlights & margin notes (exportable as `json`, `markdown`, or `zotero`), full Markdown viewer (`Formatted | Raw | Chunks` + in-doc Find + highlight-to-ask), native image preview, and Finder-style drag-to-folder collections.
  - Stay-in-chat source scoping: inline searchable Library Scope popover (`InlineLibraryScopePopover.tsx`), `@filename` / `@folder` autocomplete (`composerMentions.ts`), and left-rail quick-scope.

---

## 7. Epistemic Verification, Claim Provenance & Forensics

- **No silent rubber-stamping:** Failed or aborted verification calls explicitly surface as `'unaudited'`, never `'verified'`. Shared severity ordering (`contradicted > unsupported > partially_supported > unaudited > verified`) in `src/council/citationStatus.ts`.
- **3-stage hybrid NLI claim verifier (`server/verification/`, `server/epistemicEngine.ts`):**
  - `claimExtractor.ts`: extracts cited and uncited factual assertions across the entire manuscript.
  - `passageRetriever.ts`: cached batch passage retrieval across session evidence and `library.db`.
  - `hybridVerifier.ts`: local fast-path + LLM NLI verification with chunked 100% manuscript auditing and surgical remediation passes.
- **Source tiering, retractions & stance:**
  - Epistemic **Tiers 1–4** classification with optional **Block Tier-4** scholarly gate.
  - Automated **Crossref Crossmark & OpenAlex retraction detection** (`retractionIndex.ts`).
  - Citation stance classification (`support | contrast | mention`).
- **Claim-level provenance & Reviewer Mode (`server/engine/claimProvenance.ts`, `ClaimProvenanceDrawer.tsx`, `ReviewerModeSurface.tsx`):**
  - Pre-indexed sentence-level provenance graph linking every factual sentence to source, passage, verdict, confidence, and producing/auditor models with multi-signal conflict detection.
  - **"Why do you believe this?"** drawer and persistent reviewer verdicts (`claim_reviews` table in `chats.db` v5: `approved | rejected | needs_edit` + notes) fed back into synthesis, remediation, copilot, and STORM prompts.
- **Deterministic statistical forensics (`server/statisticalForensics.ts`, `StatisticalForensicsPanel.tsx`):**
  - **GRIM** (Granularity-Related Inconsistency of Means) check.
  - **Statcheck** p-value recomputation & decision-error detection for `t`, `F`, `chi2`, `r`, and `z` test statistics, with binary-search line mapping.
  - Ratio and table-sum percentage/denominator consistency checks across manuscripts, matrices, and tables.

---

## 8. Scholarly Synthesis, Systematic Review & Writing Tools

- **Full-text Evidence Extraction Matrix (`scholarlyPipeline.ts`, `extractionQueue.ts`, `ExtractionMatrixPanel.tsx`, `VirtualizedMatrixGrid.tsx`):**
  - Domain templates + custom AI columns (reorderable, deletable), full-text per-paper RAG extraction, single cell/row/column re-extraction, human-verified cell locks, keyboard navigation (`matrixKeyboard.ts`), and a resumable SQLite batch extraction queue (`extraction_queue.db`: pause, resume, cancel, retry failed).
- **PRISMA 2020 systematic screening & Active Learning (`prismaEngine.ts`, `activeLearningScreener.ts`, `Prisma2020Panel.tsx`):**
  - Deduplication, multi-stage inclusion/exclusion decisions, dual-reviewer conflict detection, PRISMA 2020 flow counts, and Active Learning priority ranking for unscreened records.
- **Risk of Bias appraisal (`riskOfBias.ts`, `RiskOfBiasPanel.tsx`):**
  - 4 structured domain templates: **Cochrane RoB 2** (RCTs), **ROBINS-I** (non-randomized interventions), **Newcastle-Ottawa Scale (NOS) Cohort**, and **NOS Case-Control** (star scoring + traffic-light summaries).
- **Closed-loop multi-model STORM Peer-Review Roundtable (`stormStateMachine.ts`, `StormRoundtablePanel.tsx`, `StormTelemetryStrip.tsx`):**
  - Assign distinct LLM models to custom reviewer personas (e.g., Methodologist, Domain Skeptic, Policy Economist), track blind spots, dispatch targeted scouts for gaps, and propose/apply inline manuscript critique patches via tracked diffs (`InlineDiffBanner.tsx`, `WorkDiffModal.tsx`).
- **Inline Writing Copilot (`copilotService.ts`):** 6 grounded actions over selected report prose—`verify_claim`, `find_citations`, `tighten`, `counter_argument`, `check_units_scope`, `academic_tone`—plus Notion-style Report Selection → Ask AI excerpt cards (`Explain` / `Verify` / `Simplify` / `Challenge`).
- **Research Skills & Sandboxed Folder Plugins (`researchSkills.ts`, `pluginRegistry.ts`):**
  - 6 built-in slash skills (`/citation-check`, `/reviewer-feedback`, `/systematic-matrix`, `/counter-evidence`, `/data-chart-synthesis`, `/literature-survey`) + user custom skills.
  - Declarative folder plugins under `.council-workspaces/plugins/<slug>/skill.json` (+ `prompt.md`) with `.strict()` Zod validation (zero arbitrary code execution), symlink-confined paths, explicit read/verify tool allowlist, and UI management (`PluginsAndMcpPanel.tsx`).

---

## 9. Citation Graph, Snowballing & Research Alerts (`library.db` v2)

- **Citation Graph engine (`citationGraphService.ts`, `iterativeDiscovery.ts`, `CitationGraphView.tsx`):**
  - Parses Crossref `reference[]` and OpenAlex `related_works` into `citation_graph_nodes` and `citation_graph_edges`.
  - Multi-hop (`maxHops: 1 | 2`) rate-scheduled forward/backward expansion, indexed subgraph traversal, Label Propagation co-citation clustering, damped local PageRank, seminal & missing-key paper ranking, interactive `@xyflow/react` + `elkjs` graph explorer, and 1-click snowballing into PRISMA 2020 screening.
- **Discovery audit & replay (`discoveryAuditLog.ts`):** SQLite `discovery-audit.db` v1 records search queries, providers, and result hashes for replay verification.
- **Scheduled local research alerts (`researchAlerts.ts`, `ResearchAlertsPanel.tsx`):** Opt-in background monitors (`research_alerts`, `research_alert_hits`) that check for newly published matching works and honor Air-Gap mode.

---

## 10. Studio UI, Visuals, Collaboration & Accessibility

- **Browser-grade tabbed workspace (`App.tsx`, `WorkspaceTabBar.tsx`, `SessionSplitWorkspace.tsx`):**
  - Tabs for `Home` (with `ResearchTopicPrefsPopover` personalized suggestions), `Session`, `Library`, `PDF`, and `Settings` with pinning, middle-click close, right-click context menus (`Pin`, `Close Others`, `Close Right`), `Alt+1–9`, `Alt+N`, `Alt+W`, `Alt+Shift+T`, `F6` pane switch, `⌘K` global everything-search command palette, `?` shortcuts modal, Escape-key propagation guards, and customizable keybinding matching (`src/lib/keybindings.ts`).
  - Left rail (`Sessions | Files | Agents`) + split-pane session workspace: Chat/Composer on left, tabbed Right Panel (`Report [1]`, `Matrix [2]`, `PDF [3]`, `STORM [4]`, `Review [R]`, `Subagents [5]`, lazy Scholarly Studio panels, and dynamic open `SideThreadPane` tabs) with maximize toggle.
  - Full-parity Settings workspace (`SettingsWorkspaceView.tsx`): 8 sections (`Preferences`, `Providers & Models` [6 sub-tabs: API Vault, Model Registry & Reasoning, Rate Limits & Pool, Cost & Routing, Health & Fallbacks, Search Mesh & Sandbox], `Connectors`, `Usage & Budget`, `Skills`, `Privacy`, `Backups`, `Diagnostics` [including FeatureRuntime cache stats]).
- **Tiptap v3 Manuscript Canvas & Archival Vernier TOC (`RichReportEditor.tsx`, `StudioOutlineSidebar.tsx`, `reportToc.ts`):**
  - Rich-text + raw Markdown source editing (`StudioMarkdownSourceEditor.tsx`), autosave (`manuscriptAutosave.ts`), interactive citation popovers (`EvidenceCitationExtension.tsx`, `CitationBadge.tsx`), inline/block KaTeX math (`ReportMathExtension.tsx`), inline scholarly guard extensions (`TermDriftExtension`, `QuoteGuardExtension`, `WritingRecordExtension`), and nested H1–H4 Vernier TOC with ProseMirror node decorations, `IntersectionObserver` scroll-spy, reading progress gauge, topic filter, and `.ink-sweep-highlight` section jumps.
- **3 Lazy-Loaded Tier-A Visual Engines (`src/features/visuals/`):**
  - `echarts` (`EChartsEngine.tsx`): quantitative comparisons, time series, Sankey, heatmaps with SVG & CSV export.
  - `reactflow` (`ReactFlowEngine.tsx` + `elkjs`): systems architectures, causal loops, PRISMA & delivery flows.
  - `markmap` (`MarkmapEngine.tsx`): collapsible concept taxonomies & literature trees.
  - All engines are Zod-validated (`schemas.ts`), theme-synced across `light`/`sepia`/`dark`, error-bounded (`VisualErrorBoundary.tsx`), and tagged with numeric provenance (`data_bound` vs `illustrative_unverified`).
- **Collaboration & revision history (`revisionsDb.ts`, `diffEngine.ts`, `RevisionHistoryDrawer.tsx`, `ReportCommentsDrawer.tsx`):**
  - Immutable SQLite manuscript snapshots (`revisions.db` v1 with covering indexes) with labeling, restore, and 70k-line-safe Myers A-vs-B diff comparison.
  - Threaded report comments & tracked suggestions (`report_comments` in `chats.db` v7) with quote-anchored context and 1-click **Accept Suggestion** (mutates report + creates labeled snapshot).
- **Dynamic Theme, Typography & Accessibility (`src/theme/`, `src/design/`):**
  - 3 calibrated WCAG 2.1 AA built-in palettes (`light` Alabaster Paper, `sepia` Archival Folio, `dark` Obsidian Telemetry) + custom user themes, custom CSS (sanitized against remote fetches via `themeCss.ts`), OKLCH chip contrast solver (>=5:1), and configurable UI/serif/code/composer font stacks & sizes (`appearanceFonts.ts`).
  - Built on accessible `@base-ui/react` primitives (`src/components/ui/`), custom icon & mascot system (`src/components/icons/`), keyboard focus traps, skip-to-content, polite `aria-live` announcements, `<MotionConfig reducedMotion="user">`, `ActionableErrorBanner`, `OnboardingChecklistCard`, and `WhatsNewModal`.
- **Modular client state (`src/stores/`):** Zustand stores for `composerStore`, `orchestrationStreamStore`, `researchPanelsStore`, `themeStore`, `threadStore`, `threadStreamReducer`, and `uiLayoutStore`.

---

## 11. Exports, External Sync, Extensions & MCP Server

- **Publication & archival exports (`exportRoutes.ts`, `docxExporter.ts`, `scholarlyExport.ts`, `cslFormatter.ts`, `councilPack.ts`, `projectBundle.ts`):**
  - **7 CSL citation styles:** APA 7, IEEE, Nature, Chicago, MLA 9, Vancouver, Harvard.
  - **Document formats:** Native `.docx` (including pipe tables and `council-cite:` bookmark round-trip across single & multi-citation runs), LaTeX (`.tex` with conditional `\usepackage{svg}`), Typst (`.typ`), Markdown, formatted bibliography, `.bib`, `.ris`, `.csl.json`.
  - **Verification & sharing formats:** Self-contained SHA-256 Verified Offline Proof Bundle (`proof-bundle.html`), XSS/CSP-hardened Share-HTML (`share-html`), light-paper `@media print` PDF layout with provenance appendix, POSIX Overleaf `.zip`, portable `.councilpack.json` (export & import), and `.council-project.zip` project bundles.
- **Two-way & external sync bridges (`server/sync/`):**
  - **Obsidian Vault bridge** (`obsidianVaultBridge.ts`) with sync target management UI (`BackupAndSyncPanel.tsx`).
  - **Overleaf Git bridge** (`overleafGitBridge.ts`) + Overleaf `.zip` export.
  - **Zotero two-way sync** (`zoteroTwoWaySync.ts`) using canonical citation keys (`canonicalKey.ts`).
- **Browser & Office extensions (`extensions/`):**
  - **Chrome MV3 Web Clipper (`extensions/web-clipper/`):** Extracts scholarly metadata (DOI, arXiv, PMID, authors, venue, PDF links) and highlights from any page into local `library.db` via `/api/clipper/*` (40 MB upload limit, CORS preflight, `X-Council-Token`).
  - **Microsoft Word Add-in (`extensions/word-addin/`):** Taskpane Office Add-in (`manifest.xml`, `wordBridge.ts`) backed by `/api/word-addin/*` to search `library.db`, insert/refresh live CSL content-control citations & bibliographies, and run Council NLI + statistical forensics on selected Word paragraphs.
- **Hardened Model Context Protocol (MCP) server (`server/mcp/`, `docs/MCP.md`):**
  - JSON-RPC 2.0 (`2024-11-05` & `2025-03-26`) over **stdio** (`npm run mcp`, auto-detecting `Content-Length` or NDJSON) and opt-in Bearer-authenticated HTTP (`POST /api/mcp`).
  - **10 tools:** `council_search_library`, `council_ask_library`, `council_get_document`, `council_list_annotations`, `council_get_matrix`, `council_get_report`, `council_verify_claim`, `council_verify_claims`, `council_run_forensics`, and gated budget-capped `council_run_research` (read-only by default).
  - **2 resources:** `council://library/documents`, `council://councils/sessions`.

---

## 12. Reproducibility, Evaluation, Backups, Privacy & Security

- **Reproducible research protocols (`researchProtocol.ts`, `ResearchProtocolPanel.tsx`):**
  - Records canonical SHA-256 protocol snapshots (`research_protocols`, `protocol_runs` in `chats.db` v6) with secret/PII-safe prompt hashes.
  - Export/import `.council.yaml` (strict Zod validation), 1-click **"Re-run this protocol"**, run-to-run drift diffing, and RO-Crate / export appendices.
- **Golden evaluation & CI regression harness (`server/eval/`, `eval/`):**
  - 8 golden test cases (`eval/golden/dataset.json`) covering clinical, climate/grid, ML, contradictory evidence, retracted/Tier-4 sources, hallucination traps, and causal/numeric overclaims.
  - `npm run eval` emits JSON + Markdown reports, enforces `--baseline eval/baseline.json` + `eval/thresholds.json` regression gates, caps spend via `COUNCIL_EVAL_MAX_USD`, bypasses caches, and runs in `.github/workflows/eval.yml`.
- **Full backup, restore & sensitive audio controls (`backupService.ts`, `embargoExportGate.ts`, `zipArchive.ts`):**
  - Zero-dependency zip-slip & CRC-32 PKZIP engine (optimized $O(n)$ buffer assembly).
  - Consistent SQLite `VACUUM INTO` backups across workspace databases with optional AES-256-GCM passphrase encryption, sensitive audio embargo/backup controls, integrity verification, mandatory pre-restore safety snapshots, and scheduled retention pruning (`backup_runs` in `chats.db` v8).
- **Privacy, Air-Gap & Security boundaries (`airGapGuard.ts`, `piiScanner.ts`, `dataInventory.ts`, `providerKeyStore.ts`, `ssrfGuard.ts`):**
  - **Loopback-default binding (`127.0.0.1`)** + automatic ephemeral or `COUNCIL_API_TOKEN` timing-safe Bearer auth whenever exposed beyond loopback, covering REST, SSE, `/ws/orchestration`, `/ws/speech`, and fail-closed `POST /api/mcp`.
  - **One-Switch Air-Gap Mode:** Persisted runtime lock blocking all non-loopback / non-RFC1918/ULA-allowlisted outbound network calls, with persistent UI status badge.
  - **Pre-egress PII & secret scanner:** Scans all cloud LLM and embedding egress (`off | warn | redact | block`), preserves `[ev-N]`/`[cit-N]` tokens, skips local Ollama/LM Studio, and writes counts-only `pii_audit_events` (`chats.db` v4) with zero raw prose persisted.
  - **Data transparency:** JSON/CSV Data Inventory (`GET /api/system/data-inventory`) and atomic verified **Wipe Project** (`POST /api/councils/:id/wipe`).
  - **At-rest & transport hardening:** AES-256-GCM encrypted `provider_keys.json`, optional encrypted page cache (`encryptedPageStore.ts`), DNS-resolved SSRF + manual redirect-hop checks (`ssrfGuard.ts`, `speech/urlGuard.ts`), image magic-byte validation, workspace path confinement, `Cache-Control: no-store` on exports, 16 MB MCP stdio frame cap + rate/concurrency limits, and secret-redacting `StructuredLogger` + `/health` + `/api/system/diagnostics`.

---

## 13. Storage & Transport Surface Summary

### SQLite WAL Databases (`.council-workspaces/` — 7 Databases)
| Database | Schema Version | Primary Contents |
|---|---|---|
| `chats.db` | **v8** | `chat_sessions`, `chat_branches`, `chat_messages`, `chat_board_messages`, `chat_artifacts`, `pinned_memory`, `compaction_summaries`, `run_checkpoints`, `research_ledger`, `chat_fts`, `chat_fts_map`, `chat_embeddings`, `app_settings` (v2), `run_step_traces` (v3), `pii_audit_events` (v4), `claim_reviews` (v5), `research_protocols` & `protocol_runs` (v6), `report_comments` (v7), `backup_runs` & `sync_targets` (v8) |
| `library.db` | **v3** | `collections`, `documents`, `document_collections`, `council_documents`, `document_pages`, `document_chunks`, `document_tables`, `document_metrics`, `chunks_fts`, `document_chunks_fts_map`, `annotations`, `citation_graph_nodes`, `citation_graph_edges`, `research_alerts`, `research_alert_hits` (v2), Int8 quantized vector columns & pagination indexes (v3) |
| `projects.db` | **v10** | `projects`, `project_chapters`, `scholarly_feature_cache`, `novelty_analyses`, `disagreement_analyses`, `tracked_terms`, `term_source_definitions`, `draft_audits`, `draft_audit_items`, `library_notes`, `library_shingle_index`, `library_shingle_meta`, `project_coherence_runs`, `roundtrip_imports`, `roundtrip_items`, `writing_record_events`, `meta_analysis_studies` |
| `orchestration.db` | **v1** | `orch_schema_migrations`, `orch_events`, `orch_command_receipts`, `orch_effect_outbox`, `orch_threads`, `orch_runs`, `orch_run_attempts` |
| `revisions.db` | **v1** | `report_revisions` (immutable manuscript revision snapshots, labels & covering indexes) |
| `extraction_queue.db` | — | Resumable batch extraction jobs & per-document task state |
| `discovery-audit.db` | **v1** | Auditable search queries, provider hits & replay hashes |

### Network & IPC Surface
- **HTTP REST API:** ~308 endpoints across `server.ts`, 26 modular routers in `server/routes/`, `server/orchestration/routes.ts`, and `server/speech/routes.ts`.
- **SSE:** `/api/councils/:id/stream` (coalesced delta diff frames, shared snapshots, `Last-Event-ID` replay, backpressure).
- **WebSockets:** `/ws/orchestration` (subagent/thread JSON-RPC & live streams, `permessage-deflate`) and `/ws/speech` (PCM16 16 kHz voice streaming).
- **MCP:** Local stdio (`npm run mcp`) + opt-in authenticated HTTP (`POST /api/mcp`).

---

## 14. Known Scope Boundaries & Competitive Improvement Areas

Explicitly **not yet built** (useful baseline when benchmarking Council against commercial research SaaS, IDE agent harnesses, or team knowledge tools):

1. **F9 — Viva Practice (Voice Examiner & Contradiction Detector):** Planned adversarial voice-examiner workflow combining STORM personas and voice dictation to detect live contradictions against a thesis or library sources; not yet built.
2. **F10 — Interviews as Sources, with Promises Attached (Full Workflow):** While `server/embargoExportGate.ts` provides sensitive-audio backup/bundle gating scaffolding, full timestamped interview recording ingestion, offline Whisper transcription, and passage-level promise tagging (`on_record | background | off_record | anonymous`) are not yet built.
3. **F11 — Chronology & People Board:** Planned structured timeline and actor/entity ledger for journalists, historians, and investigators; not yet built.
4. **Multi-user / Cloud Team Collaboration:** Single-local-user design by intent; no multi-user accounts, RBAC, real-time CRDT co-editing, or hosted cloud sync server.
5. **Offline Local Speech-to-Text (STT):** Voice dictation currently uses 4 cloud STT providers (`openai`, `xai`, `openrouter`, `elevenlabs`); no local Whisper.cpp / WebGPU / Ollama STT backend yet for Air-Gap voice dictation.
6. **Native Desktop / Mobile Packaging:** Runs as a local Node.js + browser web app (`http://127.0.0.1:3000`); no signed Electron/Tauri desktop installer or native iOS/Android companion app.
7. **Extension Store Packaging & Distribution:** Chrome Web Clipper and Microsoft Word Add-in exist as source under `extensions/` and work locally, but lack one-command packaged store builds / signed manifests.
8. **General-Purpose Python/R Notebook Kernel:** Includes deterministic TypeScript statistical forensics (GRIM/Statcheck) and fixed/random-effects meta-analysis (`metaAnalysisMath.ts` + interactive forest plots), but no general-purpose sandboxed Python/R notebook kernel for arbitrary custom scripts.
9. **Full Semantic Scholar / Dimensions / Patent / ClinicalTrials.gov Native Connectors:** Academic search currently covers OpenAlex, arXiv, PubMed, Crossref, Unpaywall, and Europe PMC directly; dedicated Semantic Scholar, ClinicalTrials.gov, Google Patents, or SEC/EDGAR connectors are not yet built-in.
10. **Automated E2E Browser Visual & Print Regression CI:** GitHub Actions CI (`eval.yml`) runs `lint`, `build`, `npm test`, and mock `eval`, but does not yet run headless Playwright visual/print regression checks across all 3 themes.
11. **Audio Overview / Podcast & Slide Deck Generation:** Export pipeline targets scholarly documents (DOCX, LaTeX, Typst, Proof Bundle, Overleaf), not multi-speaker audio briefings or native `.pptx` slide decks.
12. **Built-In Local Embedding Model Zero-Config Runtime:** Local embeddings work via Ollama (`nomic-embed-text`, etc.), but there is no bundled in-process ONNX/Transformers.js fallback when neither Ollama nor a cloud API key is configured.
