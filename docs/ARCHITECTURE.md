# Council — Technical Architecture

Council is a local-first, full-stack TypeScript application (**Express 4 + Vite 8 + React 19 + Zustand v5 + Tiptap v3 + Node 22+ `node:sqlite`**) built around strict separation between retrieval, caching, multi-agent orchestration, epistemic verification, and archival publication.

For a complete feature-by-feature inventory, see [PLATFORM_SPEC.md](./PLATFORM_SPEC.md).

---

## 1. System Topology

```text
Browser UI (React 19 + Zustand v5 + Base UI + Tiptap v3 + LegendList + 3 Lazy Visual Engines)
       │  ~245 REST endpoints · Delta SSE (/api/councils/:id/stream)
       │  WebSockets: /ws/orchestration (subagents) · /ws/speech (PCM16 voice)
       ▼
Express Server (server.ts — 127.0.0.1 loopback default + timing-safe Bearer auth + Air-Gap guard)
  ├── Chess-Table Research Engine & Long-Chat Runtime (server/engine/)
  │   ├── councilEngine.ts           Multi-agent pipeline, session lock & run ownership
  │   ├── pipeline/                  5 checkpointed stages (planning → scout → synthesis → critique → audit)
  │   ├── contextAssembler.ts        4-layer token-budgeted prompt assembly + tokenCounter.ts
  │   ├── compactionEngine.ts        Verified hierarchical summary rollups (never deletes raw turns)
  │   ├── chatRecall.ts              FTS5 + Float32 vector hybrid recall & artifact offloading
  │   ├── chatIntentRouter.ts        Auto / Research / Chat / Edit Report routing + reportUpdateHandler.ts
  │   ├── modelGateway.ts            Retry, fallback chains, stream-stall watchdogs & continuation joins
  │   ├── costQualityRouter.ts       fast / balanced / max_rigor presets, cascadingRouter & costEstimator
  │   ├── unifiedCache.ts            L1/L2 TTL + SWR + singleflight, LLM & prompt-prefix caches
  │   ├── piiScanner.ts              Pre-egress PII/secret scanning (off | warn | redact | block)
  │   ├── claimProvenance.ts         Sentence-level provenance graph & Reviewer Mode linkage
  │   ├── researchProtocol.ts        Canonical SHA-256 .council.yaml protocols & drift diffing
  │   └── sseDiff.ts                 Delta SSE framing, Last-Event-ID replay & idle cleanup
  ├── Event-Sourced Subagent Orchestrator (server/orchestration/ & server/providers/)
  │   ├── Orchestrator.ts            Command dispatch, delegation, steering, fork/rollback & approvals
  │   ├── EffectOutbox.ts & Worker   4-lane outbox (control | turns | titles | housekeeping)
  │   ├── ProjectionStore.ts         SQLite event log & projections via SqliteWorkerClient
  │   ├── ProviderSwitchService.ts   Hot model/provider switching & ContextHandoffService
  │   ├── ByokProviderAdapter.ts     Adapts all 10 BYOK/local LLM providers to orchestrated turns
  │   └── wsServer.ts & routes.ts    /ws/orchestration (17 JSON-RPC methods) + 19 REST endpoints
  ├── Verification, Forensics, Scholarly Pipeline & Speech
  │   ├── verification/              3-stage hybrid NLI verifier (extract → retrieve → verify) & retractions
  │   ├── epistemicEngine.ts         Tier 1–4 gating, Crossmark/OpenAlex checks & stance classification
  │   ├── scholarlyPipeline.ts       Evidence Matrix, PRISMA 2020, activeLearningScreener & STORM
  │   ├── riskOfBias.ts              Cochrane RoB 2, ROBINS-I, NOS Cohort & NOS Case-Control
  │   ├── statisticalForensics.ts    Deterministic GRIM, Statcheck (t/F/chi2/r/z) & percentage checks
  │   ├── citationGraphService.ts    Multi-hop snowballing, Label Propagation clusters & local PageRank
  │   ├── speech/                    4-provider cloud STT (OpenAI/xAI/OpenRouter/ElevenLabs) + /ws/speech
  │   └── eval/                      8-case golden benchmark suite, baseline diffs & CI thresholds
  ├── Ecosystem, Sync, Backups & Extensions
  │   ├── mcp/                       Hardened stdio & opt-in HTTP MCP server (10 tools, 2 resources)
  │   ├── pluginRegistry.ts          Symlink-confined declarative folder plugins (zero code execution)
  │   ├── sync/                      Obsidian Vault, Overleaf Git & Zotero two-way sync bridges
  │   ├── backupService.ts           VACUUM INTO full backups, AES-256-GCM encryption & zipArchive.ts
  │   ├── routes/                    15 modular Express routers (library, provider, export, clipper, Word, etc.)
  │   └── extensions/                Chrome MV3 Web Clipper & Microsoft Word Add-in
  └── Local-First Persistence (.council-workspaces/ — 6 SQLite WAL DBs)
      ├── chats.db (v8)              Sessions, branches, messages, board, artifacts, compaction, traces, PII, protocols, comments, backups
      ├── library.db (v3)            Collections, documents, pages, chunks+bboxes, FTS5, Int8 vectors, annotations, citation graph, alerts
      ├── orchestration.db (v1)      Event log, command receipts, 4-lane outbox, threads, runs & attempts
      ├── revisions.db (v1)          Immutable manuscript revision snapshots & labels
      ├── extraction_queue.db        Resumable batch matrix extraction jobs
      ├── discovery-audit.db (v1)    Auditable search query logs & replay hashes
      ├── provider_keys.json         AES-256-GCM encrypted provider credentials
      └── .artifacts/<sha256>.blob   Content-addressed disk spill for artifacts >512 KB
```

---

## 2. Dual Orchestration Model

### 2.1 Chess-Table Research Pipeline (`server/councilEngine.ts`, `server/engine/pipeline/`)
Coordinates 8 specialized roles (`coordinator`, `strategist`, `scout-*`, `author-*`, `auditor-*`, `extractor-*`, `monitor`, `narrator`) over an append-only `#seq` board and 5 checkpointed stages (`planningStage` → `scoutStage` → `synthesisStage` → `critiqueAndMatrixStage` → `auditAndFinalizeStage`).
- **Concurrency & Ownership:** `waveExecutor.ts` respects per-provider RPM/concurrency pools; per-session `withSessionLock` mutexes and monotonic `runId` + `AbortController` guards prevent stale writes.
- **Resumability & Observability:** Stage checkpoints (`run_checkpoints`) and redacted per-step telemetry (`run_step_traces`) enable crash resume, `rerun-from` stage truncation, full run replay, and `RunTimelineView` inspection.
- **Strict Intent Routing:** `chatIntentRouter.ts` and `reportUpdateHandler.ts` isolate `edit_report` prompts to heading-matched manuscript edits and Zod-validated visual generation without re-launching research.

### 2.2 Event-Sourced Subagent Orchestrator (`server/orchestration/`)
Provides interactive, long-lived thread trees backed by `orchestration.db` v1 and `ByokProviderAdapter`:
- **4-Lane Effect Outbox:** Prioritizes `control` interrupts/stops ahead of `turns`, `titles`, and `housekeeping` with lease recovery.
- **Thread Operations:** Parent→child delegation (depth ≤ 3), live steering (`POST /api/orchestration/threads/:id/steer`), single-child stop, cascading wave stop, turn retry, fork, rollback, hot model/provider switching with context handoff, runtime-mode ceilings (`read_only`, `supervised`, `auto_research`, `full_access`), and inline approval/question prompts.
- **Streaming:** `/ws/orchestration` delivers coalesced live deltas (`ThreadLiveEventCoalescer.ts`) within replay byte budgets (`LiveStreamBudget.ts`), consumed by `src/stores/orchestrationStreamStore.ts`, `SubagentsPanel.tsx`, and `SideThreadPane.tsx`.

---

## 3. Providers, Reliability, Caching & Cost Control

- **10 LLM Providers (`server/llmProviderClient.ts`, `server/providerKeyStore.ts`):** `gemini` (`@google/genai`), `anthropic` (`/v1/messages`), `openai`, `openrouter`, zero-key local `ollama` & `lmstudio`, `subq`, `coarena`, `crowllm`, and `custom` OpenAI-compatible endpoints.
- **13 Search & Academic Providers (`server/researchMesh.ts`, `server/academicSearch.ts`):** Built-in/keyless `openalex`, `arxiv`, `pubmed`, `crossref`, `google_search`, `context_dev`; optional BYOK `tavily`, `perplexity`, `xai`, `tinyfish`, `brave`, `exa`, `firecrawl`.
- **4 Speech Providers (`server/speech/CloudSpeech.ts`):** `openai`, `xai`, `openrouter` (ZDR), and `elevenlabs` (`scribe_v3`), streamed over `/ws/speech` from a browser PCM16 16 kHz `AudioWorklet` or uploaded via `POST /api/speech/transcribe`.
- **Reliability & Cost (`server/engine/providerReliability.ts`, `costQualityRouter.ts`, `costLedger.ts`):**
  - Generalized circuit breakers (`CLOSED | OPEN | HALF_OPEN`), inter-chunk stream-stall watchdogs with `emittedAnyText` non-replay guard, `MAX_TOKENS` continuation with mid-word seam joining, persisted ordered fallback chains, and bounded Zod/JSON repair.
  - `fast | balanced | max_rigor` presets, per-task model overrides, cascading tier/thinking escalation, pre-run USD estimates, pre-flight cost reservations, hard `BudgetExceededError` caps, and L1/L2 SWR + singleflight + deterministic LLM + prompt-prefix caches.

---

## 4. Durable 500+ Turn Context & High-Scale Global Library

- **Long-Chat Engine (`chats.db` v8):** 4-layer token-budgeted context assembly (`contextAssembler.ts`), verified hierarchical summary rollups (`compactionEngine.ts`) that preserve raw turns, FTS5 + vector hybrid recall (`chatRecall.ts`), automatic artifact offloading (>1.5 KB DB, >512 KB `.artifacts/<sha256>.blob`), non-destructive `chat_branches`, and throttled SQLite `partial_text` streaming durability.
- **Global Library (`library.db` v3):** Cross-project SQLite WAL store with FTS5 (`porter unicode61`) and Int8 scalar-quantized vector cache (`embedding_i8_blob`, `embedding_i8_scale`) rescored with exact Float32 cosine similarity (~4× smaller memory footprint, 1.0000 recall@10). Supports `pdfjs-dist` bounding-box parsing, DOCX/XLSX/CSV/MD/image ingestion, optional Docling/vision OCR, persistent PDF annotations, and Zotero/DOI/arXiv/PMID/BibTeX/RIS/Unpaywall/Europe PMC importers.

---

## 5. Epistemic Verification, Scholarly Workflows & Exports

- **Verification & Forensics:** 3-stage hybrid NLI verifier (`server/verification/`), Tier 1–4 source classification + Block Tier-4 gate, Crossref Crossmark & OpenAlex retractions, sentence-level Claim Provenance & Reviewer Mode (`claim_reviews`), and deterministic GRIM / Statcheck / percentage forensics (`statisticalForensics.ts`).
- **Systematic Review & Synthesis:** Full-text Evidence Matrix + resumable `extraction_queue.db`, PRISMA 2020 screening + Active Learning ranker, 4 Risk of Bias templates (`RoB 2`, `ROBINS-I`, `NOS Cohort`, `NOS Case-Control`), multi-model STORM Peer-Review Roundtable (`stormStateMachine.ts`), 6 inline Writing Copilot actions, and `.council.yaml` reproducible protocols (`researchProtocol.ts`).
- **Frontend Studio & 3 Core Visual Engines:**
  - Modular Zustand stores (`src/stores/`), `@base-ui/react` primitives (`src/components/ui/`), runtime palette & font engine (`src/theme/themePalette.ts`, `appearanceFonts.ts`), Tiptap v3 + nested H1–H4 Archival Vernier TOC, threaded report comments (`report_comments`), and Myers revision diffing (`revisions.db`).
  - **3 Lazy-Loaded Tier-A Visual Engines (`src/features/visuals/`):** `echarts` (SVG + CSV export), `@xyflow/react` + `elkjs`, and `markmap`—plus KaTeX math—all Zod-validated, theme-synced, and provenance-tagged (`data_bound` vs `illustrative_unverified`).
- **Exports & Integrations:** 7 CSL styles (APA 7, IEEE, Nature, Chicago, MLA 9, Vancouver, Harvard), native `.docx`, LaTeX, Typst, `.bib`/`.ris`/`.csl.json`, SHA-256 `proof-bundle.html`, CSP `share-html`, `@media print`, `.councilpack.json`, `.council-project.zip`, Overleaf `.zip`/Git bridge, Obsidian Vault bridge, Zotero two-way sync, Chrome Web Clipper, Word Add-in, and hardened MCP server (`docs/MCP.md`).

---

## 6. Security & Privacy Boundaries

See [SECURITY.md](../SECURITY.md) for loopback-default binding, timing-safe Bearer auth (REST, SSE, WS, HTTP MCP), One-Switch Air-Gap Mode, pre-egress PII/secret scanning, AES-256-GCM key & backup encryption, DNS-resolved SSRF protection, and declarative plugin sandboxing.
