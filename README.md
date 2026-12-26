<div align="center">

<br />

<img src="docs/assets/council-readme-v2-vernier.svg" alt="Council" width="480" />

**Open-source, local-first, citation-audited multi-agent research & archival writing studio.**

Built for PhD scholars, clinical & technical researchers, policy analysts, and investigative writers who need verifiable claim provenance, BYOK/local model control, and local SQLite data ownership.

[![License: MIT](https://img.shields.io/badge/License-MIT-12171D.svg)](#license)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-164E63.svg)](#quick-start)
[![Tests](https://img.shields.io/badge/Tests-137%20files%20%7C%20796%2B%20cases-15803D.svg)](#verification--cli-tools)
[![Storage](https://img.shields.io/badge/Storage-7%20SQLite%20WAL%20DBs-C2410C.svg)](#core-capabilities)

</div>

<br />

![Council Research & Writing Studio](docs/assets/council-workspace-preview.svg)

> **AI-Agent & Benchmarking Spec:** See **[`docs/PLATFORM_SPEC.md`](docs/PLATFORM_SPEC.md)** for a single-file, complete technical inventory of every shipped feature, provider, database schema, transport protocol, security control, and known scope boundary.

---

## Why Council?

- **Adversarial Verification, Never Silent Rubber-Stamping:** Scouts gather verbatim passages, Section Authors draft strictly from grounded evidence, and a 3-stage **Hybrid NLI Citation Auditor** + **Statistical Forensics Engine (GRIM / Statcheck)** checks every claim—surfacing `verified`, `partially_supported`, `unsupported`, `contradicted`, and `unaudited` statuses explicitly.
- **Scholarly & Editorial Intelligence Suite (`projects.db` v10):** Manage multi-chapter theses, books, and systematic reviews with 10 lazy-loaded studio tools—Novelty Grid, Disagreement Analyzer, Term Drift Guard, Full-Draft Citation Audit, zero-LLM Quote & Borrowed-Wording Guard, Cross-Chapter Argument Coherence, Word Supervisor Round Trip, Writing Record & AI-Use Statement, and Click-Through Meta-Analysis Forest Plots.
- **Event-Sourced Multi-Agent & Interactive Subagent Orchestration:** Run 8-role chess-table research pipelines alongside an event-sourced **Subagent Orchestrator** (`orchestration.db` + `/ws/orchestration`) with live side-thread steering, single-agent or wave stops, hot model switching with editorial handoff cards, fork/rollback, inline approval cards, and a dedicated left-sidebar `Agents` tab with 6 bespoke category mascots.
- **Zero-Lock-In BYOK & Local Models:** Connect **10 LLM providers** (Gemini, OpenAI, Anthropic, OpenRouter, SubQ, Coarena, CrowLLM, Custom OpenAI-compatible endpoints, or zero-key local **Ollama / LM Studio**), **13 search/academic providers**, and **4 cloud speech-to-text providers** with circuit breakers, stream-stall watchdogs, fallback chains, cost estimation, and hard USD spend caps.
- **500+ Turn Durable Local-First Architecture:** All sessions, libraries, multi-chapter projects, revisions, orchestration events, and extraction queues stay in **7 local SQLite WAL databases** (`node:sqlite`, zero native C++ build dependencies), with One-Switch Air-Gap Mode, pre-egress PII/secret scanning, AES-256-GCM key vault, sensitive audio backup controls, and encrypted `VACUUM INTO` backups.

---

## Core Capabilities

### 1. Multi-Agent Research & Event-Sourced Subagents
- **Checkpointed 5-Stage Research Pipeline:** `planning` → `scout` → `synthesis` → `critique & matrix` → `audit & finalize` with crash resume, stage-level re-run (`rerun-from`), full replay, and redacted `run_step_traces` timeline observability.
- **Interactive Subagent Threads:** Delegate nested subagent tasks (up to depth 3), monitor status/cost/tokens in the left-sidebar `Agents` tab (`Sessions | Files | Agents`) and virtualized `SubagentsPanel` (`LegendList`) with 6 bespoke category mascots (`Scout`, `Critique`, `Synthesis`, `Coordinator`, `Analyst`, `Coder`), and steer or retry individual subagents inside `SideThreadPane` with hot provider/model switching and inline approval/question cards.
- **Strict Chat Intent Routing:** `Auto`, `Research`, `Chat`, and `Edit Report` modes (plus `Fast` / `Deep` research toggle) ensure report edits target exact headings or inline visual specs without re-triggering full research runs.

### 2. Scholarly & Editorial Intelligence Suite (`projects.db` v10)
10 lazy-loaded Studio panels (`featurePanelRegistry.ts`) backed by `FeatureRuntime` L1/L2 caching and content-hash invalidation:
- **Multi-Chapter Projects:** Group sessions into `thesis`, `book`, `paper`, `investigation`, or `systematic_review` projects with chapter ordering, word counts, and cross-chapter navigation.
- **"Has My Idea Already Been Done?" (Novelty Grid):** Decomposes a planned contribution into question, population, method, and setting, comparing closest papers (`same | partly_same | different`) with passages and suggested differentiation wording.
- **"Why Do These Studies Disagree?" (Disagreement Analyzer):** Aligns positive, null, and negative studies by sample, dose, measure, design, and year, surfacing separating hypotheses explicitly labeled as hypotheses to test.
- **"Same Word, Different Meaning" (Term Drift):** Tracks how each source defines and measures key constructs and flags draft passages relying on conflicting definitions (`TermDriftExtension`).
- **"Audit My Own Draft" (Full-Draft Citation Audit):** Checks full theses or chapters against `library.db`, sorting citations into `supported`, `stretched`, `not_supported`, `cites_review`, or `source_unavailable` with side-by-side field/sentence diff cards and fact-check sheet export.
- **"Quote & Borrowed-Wording Guard":** Plain-text shingle index (zero LLM cost) tagging library notes as `quote`, `paraphrase`, or `my_thought`, highlighting altered quotes character-by-character and flagging close unquoted matches (`QuoteGuardExtension`).
- **"Does My Argument Hold Together?" (Argument Coherence):** Links aims → methods → results → conclusions across chapters, flagging orphan aims, over-claimed conclusions, and drifting sample sizes/terms (`CoherenceFlowGraph`, `CoherenceTraceMatrix`).
- **"Supervisor Round Trip":** Imports Word `.docx` tracked changes and comments while preserving `council-cite:` bookmark links, turns each comment into a task (`accept | answer | find_evidence`), and drafts a page-referenced response letter.
- **"My Writing Record":** Local edit-provenance timeline (`typed`, `pasted`, `ai_drafted`, `ai_edited`) plus a ready-to-paste AI-use statement (framed as supporting evidence, not proof).
- **"Meta-Analysis You Can Click Through":** Deterministic fixed-effect and DerSimonian-Laird random-effects pooling ($I^2$, $\tau^2$, $Q$), leave-one-out sensitivity, Egger's asymmetry, and interactive forest plots (`InteractiveForestPlot`).

### 3. Durable 500+ Turn Chat & Context Management (`chats.db` v8)
- **4-Layer Token-Budgeted Context Assembly:** Per-provider self-calibrating token budgeting, `context_overflow` recovery without quarantining, and multi-turn `messages[]` formatting across all 10 LLM providers.
- **Verified Hierarchical Compaction & Hybrid Recall:** Raw messages are never deleted; Zod-verified rollups preserve citations/anchors/numbers while FTS5 (`chat_fts_map`) + Float32 vector hybrid recall, incremental delta session saves, and content-addressed artifact offloading (>1.5 KB DB, >512 KB `.artifacts/<sha256>.blob`) keep memory bounded.
- **Non-Destructive Branching & Streaming Durability:** Edit or retry any past turn on a new `chat_branches` branch; coalesced SSE token deltas and throttled SQLite `partial_text` flushing preserve streamed output across aborts or restarts; `ContextMeter`, `CompactedMarker`, and `PinnedMemoryDrawer` expose context state transparently.

### 4. Global Library, Universal Reader & Citation Graph (`library.db` v3)
- **High-Scale SQLite Library:** FTS5 (`porter unicode61` + rowid map) + Int8 scalar-quantized vector cache with exact Float32 rescoring (~4× smaller cache, 1.0000 recall@10, SQL-paginated API, virtualized lists).
- **Multi-Source Ingestion:** Local PDFs (normalized `[x, y, w, h]` bounding boxes via `pdfjs-dist`), DOCX, XLSX, CSV, Markdown, JSON, images (optional self-hosted Docling + vision OCR), batch **DOI / arXiv / PMID / URL / BibTeX / RIS / Unpaywall / Europe PMC**, **Zotero** (local `zotero.sqlite` or Web API v3), and universal `Ctrl+V` clipboard paste.
- **Universal Document Reader:** Interactive PDF viewer with fast indexed Find, amber bounding-box passage jumps, and persistent annotations (`json` / `markdown` / `zotero` export), Markdown reader (`Formatted | Raw | Chunks` + Find + select-to-ask), image preview, and stay-in-chat Library Scope popover + `@filename`/`@folder` mentions.
- **Citation Graph & Research Alerts:** Multi-hop Crossref/OpenAlex snowballing, indexed subgraph traversal, Label Propagation co-citation clusters, local PageRank, interactive `@xyflow/react` + `elkjs` graph explorer, discovery audit replay (`discovery-audit.db`), and air-gap-aware scheduled alerts.

### 5. Epistemic Rigor, Systematic Reviews & STORM Roundtables
- **3-Stage Hybrid NLI Auditor & Source Gating:** Classifies sources into Tiers 1–4 with optional **Block Tier-4** gate, Crossref Crossmark & OpenAlex retraction detection, citation stance (`support | contrast | mention`), and pre-indexed sentence-level **Claim Provenance ("Why do you believe this?")** + **Reviewer Mode** (`claim_reviews` fed back into prompts).
- **Statistical Forensics:** Deterministic **GRIM** mean consistency, **Statcheck** (`t`, `F`, `chi2`, `r`, `z` p-value & decision-error checks), and ratio/table-sum percentage verification.
- **Evidence Extraction Matrix, PRISMA 2020 & Risk of Bias:** Full-text per-paper RAG extraction, custom columns, human-verified cell locks, resumable SQLite batch queue (`extraction_queue.db`), PRISMA 2020 deduplication + dual-reviewer conflict detection + Active Learning ranking, and 4 Risk of Bias templates (**Cochrane RoB 2**, **ROBINS-I**, **NOS Cohort**, **NOS Case-Control**).
- **Multi-Model STORM Roundtable & Writing Copilot:** Assign different LLMs to reviewer personas, dispatch scouts for blind spots, apply tracked inline diffs, and run 6 grounded Writing Copilot actions (`verify_claim`, `find_citations`, `tighten`, `counter_argument`, `check_units_scope`, `academic_tone`).

### 6. Studio UX, Voice Dictation, Visuals, Exports & Ecosystem
- **Tabbed Research Workspace:** Multi-tab studio (`Home`, `Session`, `Library`, `PDF`, `Settings`) with pinning, `Alt+1–9`, `Alt+Shift+T`, `⌘K` command palette, `?` shortcuts, custom Swiss-editorial icon system (`src/components/icons/`), Tiptap v3 manuscript canvas, nested H1–H4 **Archival Vernier TOC**, threaded report comments with 1-click **Accept Suggestion**, and immutable `revisions.db` Myers diffing.
- **Real-Time Voice Dictation:** Browser PCM16 16 kHz `AudioWorklet` streaming over `/ws/speech` (with REST fallback) across OpenAI, xAI, OpenRouter (ZDR), and ElevenLabs Scribe v3—with silence filtering, filler-word removal, custom vocabulary aliases, and optional LLM transcript cleanup.
- **3 Lazy-Loaded Tier-A Visual Engines + KaTeX:** `echarts` (SVG + CSV export), `@xyflow/react` + `elkjs`, and `markmap`, all Zod-validated, theme-synced across calibrated WCAG 2.1 AA `light` / `sepia` / `dark` + custom runtime themes & fonts, and tagged with numeric provenance (`data_bound` vs `illustrative_unverified`).
- **Publication Exports, Sync, Extensions & MCP:** 7 CSL styles (APA 7, IEEE, Nature, Chicago, MLA 9, Vancouver, Harvard), native `.docx` (with `council-cite:` bookmark round-trip), LaTeX, Typst, `.bib`/`.ris`/`.csl.json`, SHA-256 `proof-bundle.html`, CSP `share-html`, `@media print`, `.councilpack.json`, `.council-project.zip`, Overleaf `.zip`/Git bridge, Obsidian Vault sync, Zotero two-way sync, Chrome MV3 Web Clipper, Microsoft Word Add-in, reproducible `.council.yaml` protocols, sandboxed declarative folder plugins, and a hardened **MCP server** (10 tools, 2 resources, stdio + authenticated HTTP).

---

## Quick Start

### Prerequisites
- **Node.js 22+** (Node 24 recommended for native `node:sqlite`)
- **At least one LLM provider:**
  - **Local / Free (Zero API Keys):** Run [Ollama](https://ollama.com/) or [LM Studio](https://lmstudio.ai/) locally—Council auto-discovers models.
  - **Cloud BYOK:** Configure keys in `.env` or encrypted in-app under **Settings → Providers & Models** (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, or custom OpenAI-compatible endpoints).

### Install & Run

```bash
git clone https://github.com/sgd-lab/council.git
cd council
npm install
cp .env.example .env   # optional when using Ollama or in-app encrypted vault
npm run dev            # Express API + Vite dev server on http://127.0.0.1:3000
```

Open **`http://localhost:3000`**.

### Verification & CLI Tools

```bash
npm run lint    # Strict TypeScript type-check (tsc --noEmit)
npm test        # Automated unit, integration, adversarial, stress & soak tests (137 files, 796+ cases)
npm run eval    # 8-case golden citation/claim regression benchmark (JSON + Markdown)
npm run build   # Production Vite bundle with vendor/engine code-splitting
npm run mcp     # Local stdio Model Context Protocol (MCP) server (see docs/MCP.md)
```

---

## Project Structure

```text
council/
├── server.ts                         # Express + Vite host, auth, SSE & WS attachment
├── server/
│   ├── councilEngine.ts              # Multi-agent orchestration runtime & session lifecycle
│   ├── llmProviderClient.ts          # 10-provider LLM router, streaming & embeddings
│   ├── chatsDb.ts & libraryDb.ts     # SQLite WAL stores (chats.db v8, library.db v3)
│   ├── projectsDb.ts                 # Multi-chapter projects & scholarly intelligence store (projects.db v10)
│   ├── *Engine.ts & *Db.ts           # Novelty, Disagreement, Term Drift, Draft Audit, Quote Guard, Coherence, Round Trip, Writing Record, Meta-Analysis
│   ├── epistemicEngine.ts            # Tier 1–4 gating, retractions & NLI auditing
│   ├── scholarlyPipeline.ts          # Evidence Matrix, PRISMA 2020 & STORM helpers
│   ├── statisticalForensics.ts       # Deterministic GRIM, Statcheck & percentage checks
│   ├── riskOfBias.ts                 # Cochrane RoB 2, ROBINS-I, NOS Cohort & Case-Control
│   ├── citationGraphService.ts       # Multi-hop snowballing, clustering & PageRank
│   ├── backupService.ts & zipArchive.ts # VACUUM INTO encrypted backups, embargo gate & PKZIP engine
│   ├── airGapGuard.ts & ssrfGuard.ts # Air-Gap lock & DNS-resolved SSRF protection
│   ├── engine/                       # Pipeline stages, compaction, recall, routing, FeatureRuntime, TwoTierCache, PII, protocols
│   ├── orchestration/                # Event-sourced subagent orchestrator (orchestration.db, /ws/orchestration)
│   ├── providers/                    # ByokProviderAdapter for orchestrated subagent turns
│   ├── speech/                       # 4-provider cloud STT, post-processing & /ws/speech
│   ├── verification/                 # 3-stage hybrid NLI verifier & retraction index
│   ├── mcp/                          # Hardened JSON-RPC 2.0 MCP server (stdio + HTTP)
│   ├── eval/                         # Golden evaluation metrics, diffing & CLI
│   ├── sync/                         # Obsidian, Overleaf Git & Zotero two-way bridges
│   └── routes/                       # 26 modular Express API routers
├── src/
│   ├── App.tsx                       # Tabbed workspace shell, split panes & global shortcuts
│   ├── stores/                       # Zustand stores (composer, thread, orchestration, layout, theme)
│   ├── theme/                        # Runtime palette engine, OKLCH solver & font preferences
│   ├── speech/                       # Browser AudioWorklet PCM16 capture & /ws/speech client
│   ├── components/
│   │   ├── icons/                    # Custom Council icon system & 6 subagent category mascots
│   │   ├── studio/                   # Lazy Studio Feature Registry & 10 scholarly intelligence panels
│   │   ├── editor/                   # Tiptap v3 canvas, TermDrift/QuoteGuard/WritingRecord extensions
│   │   └── ...                       # Subagents/SideThread, Reader, Providers, Settings, UI primitives
│   ├── council/                      # Protocol state, CSL styles, exports, diff engine & skills
│   └── features/visuals/             # 3 lazy Tier-A visual engines (ECharts, ReactFlow+ELK, Markmap)
├── extensions/
│   ├── web-clipper/                  # Chrome MV3 scholarly web & PDF clipper
│   └── word-addin/                   # Microsoft Word citation & verification taskpane
├── eval/                             # 8-case golden dataset, baseline & regression thresholds
└── docs/
    ├── PLATFORM_SPEC.md              # Single-file complete platform spec for AI agents & benchmarking
    ├── ARCHITECTURE.md               # System topology, 7 SQLite schemas & subsystem architecture
    ├── MCP.md                        # MCP server setup, 10 tools, 2 resources & folder plugins
    └── ROADMAP.md                    # Shipped milestones and real upcoming work
```

---

## Documentation Index

- **[`docs/PLATFORM_SPEC.md`](docs/PLATFORM_SPEC.md)** — Complete single-file feature, architecture, API, database, and scope-boundary spec (built for AI agents & competitive comparison).
- **[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)** — Technical topology, orchestration engines, 7 SQLite WAL databases, caching, verification, visuals, and exports.
- **[`docs/MCP.md`](docs/MCP.md)** — Stdio & HTTP MCP server configuration for Claude Desktop, Cursor, and Antigravity, plus declarative folder plugins.
- **[`DESIGN.md`](DESIGN.md)** — `Alabaster Paper` / `Archival Folio` / `Obsidian Telemetry` WCAG AA tokens, custom icon & mascot system, runtime theme/font engine, typography, and motion.
- **[`SECURITY.md`](SECURITY.md)** — Local-first trust model, Air-Gap & PII scanner, AES-256-GCM encryption, loopback/Bearer auth, and SSRF hardening.
- **[`docs/ROADMAP.md`](docs/ROADMAP.md)** — Shipped releases and remaining unbuilt roadmap items.
- **[`CHANGELOG.md`](CHANGELOG.md)** & **[`CONTRIBUTING.md`](CONTRIBUTING.md)**.

## License

MIT
