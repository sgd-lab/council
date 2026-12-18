<div align="center">

<br />

<img src="docs/assets/council-readme-v2-vernier.svg" alt="Council" width="480" />

**Open-source, citation-audited multi-agent research & archival writing studio.**

Built for PhD scholars, clinical & technical researchers, policy analysts, and investigative writers who refuse black-box summaries, unverified citations, and closed-source lock-in.

[![License: MIT](https://img.shields.io/badge/License-MIT-12171D.svg)](#license)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-164E63.svg)](#quick-start)
[![Test Suites](https://img.shields.io/badge/Tests-82%20suites-15803D.svg)](#verification)
[![Local-First SQLite](https://img.shields.io/badge/Storage-Local%20SQLite%20WAL-C2410C.svg)](#global-library--local-pdf-grounding)

</div>

<br />

![Council Research & Writing Studio](docs/assets/council-workspace-preview.svg)

---

## Why Council?

Most commercial AI research platforms trap your papers behind monthly subscriptions, hide which model or prompt touched a claim, and ask a single LLM to search, summarize, and grade its own homework.

**Council** is local-first, model-agnostic, token-efficient, and epistemically adversarial by architecture:

- **Adversarial Multi-Agent Orchestration:** Scouts gather verbatim passages, Section Authors draft strictly from grounded claims, and an independent **Hybrid NLI Citation Auditor** verifies every claim against primary snippets—surfacing `verified`, `partially_supported`, `unsupported`, `contradicted`, and `unaudited` statuses without silently rubber-stamping prose.
- **Multi-Layer Cache, Cascading Router & Budget Ledger:** Connect **10 LLM providers** (Gemini, OpenAI, Anthropic, OpenRouter, SubQ, Coarena, CrowLLM, Custom OpenAI-compatible, or **zero-key local Ollama / LM Studio**) backed by a unified **L1/L2 + Prompt Prefix + Search/Metadata Cache**, **Cascading Model Router** (with thinking-level escalation), **RRF + MMR Token-Budget Context Packer**, and hard USD spend caps.
- **Local SQLite Global Library with Pixel-Level PDF Citations:** Index PDFs, DOCX, XLSX, CSV, Markdown, and pasted screenshots into a persistent cross-project SQLite WAL + FTS5 + vector library. Every citation jumps directly to the exact **amber-highlighted PDF bounding box**, or renders Markdown/Office/Image sources cleanly side-by-side.
- **Publication-Ready Synthesis Studio:** Draft inside a calm Swiss-editorial Tiptap v3 canvas (`light`, `sepia`, `dark`) with an **Archival Vernier Interactive Table of Contents**, strict **Edit Report / Visual Generation** mode routing, **Full-Text Evidence Matrices** with **PRISMA 2020** & **Risk-of-Bias** appraisal, **Multi-Model STORM Peer-Review Roundtables**, and verified exports to **Print/PDF**, **`.docx`**, **LaTeX**, **Typst**, **`.councilpack`**, **7 CSL styles**, **BibTeX/RIS**, or a **SHA-256 Offline Proof Bundle**.

---

## How Council Compares to Closed-Source Research Platforms

| Capability | Council (Open Source) | Commercial Research SaaS (Anara, Elicit, Scite, Jenni) |
| :--- | :--- | :--- |
| **Pricing & Efficiency** | 100% open source, BYOK + free local Ollama/LM Studio, multi-layer cache + cascading router, hard USD caps | \$15–\$60/mo per seat, opaque credit pools, proprietary cloud lock-in |
| **Epistemic Verification** | 100% full-manuscript hybrid NLI audit + Tier 1–4 gating + Crossmark/OpenAlex retractions + statistical forensics | Spot-check summaries or single-pass citation matching |
| **Multi-Model Peer Review** | Adversarial **STORM Roundtable** with per-persona model overrides, state-machine controls & tracked diffs | Single-model self-critique |
| **Evidence Extraction Matrix** | Full-text per-paper RAG extraction, resumable background queue, PRISMA 2020 + active learning, Risk of Bias | Abstract-only or paywalled matrix row limits |
| **Local Library & Ecosystem** | Local SQLite WAL + FTS5, pixel-exact PDF bbox reader, local MCP server, Air-Gap mode, Obsidian/Overleaf/Zotero sync, Web Clipper & Word Add-in | Cloud-only storage; limited local integrations |
| **Publication Exports** | Print/PDF (`@media print` light-paper layout), native `.docx`, LaTeX, Typst, `.councilpack`, 7 CSL styles, `.bib`/`.ris`/`.csl.json`, SHA-256 Proof Bundle | Mostly Markdown/Word; rarely Typst, portable packs, or cryptographic audit bundles |
| **Data Ownership** | Workspaces, SQLite indexes, encrypted page cache, and AES-256-GCM keys stay strictly on your machine | Documents uploaded to vendor servers |

---

## Core Capabilities

### 1. Muscle-Memory Studio, Edit Routing & Archival Vernier TOC
- **Browser-Grade Tabbed Workspace:** Multi-tab studio (`Home`, `Library`, `Settings`, sessions, PDFs) with middle-click close, tab context menus, `Alt+1`–`Alt+9` switching, `Ctrl+Shift+T` restore, and `⌘K` Command Palette.
- **Strict Chat Routing Modes (`Auto` / `Research` / `Edit Report`):** Switching to **Edit Report** routes prompts directly to targeted section edits or inline visual/graph generation (with prompt-to-heading matching and automatic visual-spec validation/retry) instead of launching a new research run, and persists across edits, retries, and tab switches.
- **Archival Vernier Interactive Table of Contents:** Nested H1–H4 outline with live ProseMirror heading anchors (`ReportHeadingExtension`), `IntersectionObserver` scroll-spy, Vernier active tick, reading progress gauge, topic filter, per-section word/citation pills, smooth `.ink-sweep-highlight` jumps, Markdown source-mode line jump, and mobile/Reading Mode drawer.
- **Stay-in-Chat Grounding & Report Selection → Ask AI:** Inline searchable Library Scope popover, `@filename` / `@folder` mentions, universal `Ctrl+V` clipboard paste, and Notion-style report selection popovers (`Ask AI`, `Explain`, `Verify`, `Simplify`, `Challenge`, or Inline Copilot diffs).

### 2. Multi-Layer Cache, Cascading Router & Context Packing
- **Unified Caching Layer:** Bounded TTL + SWR + negative-caching (`unifiedCache.ts`, `fastCache.ts`) for academic search, metadata, Open Access full-text, and deterministic LLM responses (`llmResponseCache.ts`), plus provider-native prompt prefix caching (`promptPrefixCache.ts`) tracked live in `costLedger.ts`.
- **Cascading Model Routing & Circuit Breakers:** Routes low-complexity tasks to fast models and escalates model tier or same-model `thinkingLevel` on uncertainty (`cascadingRouter.ts`), protected by per-provider circuit breakers (`providerCircuitBreaker.ts`) and idempotency keys.
- **Token-Budget Context Packing:** Packs RAG chunks via RRF + MMR deduplication (`contextPacker.ts`) while guaranteeing critical tables and rubrics fit inside model budgets.

### 3. Global Library, Epistemic Rigor & Extraction Matrices
- **Cross-Project SQLite Engine (`node:sqlite`):** WAL + FTS5 (`porter unicode61`) + Float32 vector embeddings with local `pdfjs-dist` bounding-box parsing, DOCX/XLSX/Markdown/image ingestion, Zotero two-way sync, DOI/arXiv/PMID/BibTeX/RIS, and Unpaywall / Europe PMC Open Access retrieval.
- **Epistemic Verification & Forensics:** Tier 1–4 source gating (`Block Tier-4`), Crossmark/OpenAlex retraction checks, hybrid claim verification (`server/verification/`), and statistical forensics (`server/statisticalForensics.ts`).
- **Evidence Matrix, PRISMA 2020 & STORM:** Resumable background extraction queue (`extractionQueue.ts`), active-learning PRISMA 2020 screening (`prismaEngine.ts`, `activeLearningScreener.ts`), Risk-of-Bias appraisal (`riskOfBias.ts`), multi-model STORM roundtables (`stormStateMachine.ts`), and SQLite revision history (`revisions.db`).

### 4. Publication Exports, Visual Engines & Ecosystem
- **Reliable Download & Print/PDF Pipeline:** Unified `downloadHelper.ts` (`fetch` + `Content-Disposition` + safe `Blob` lifecycle) powering Print/PDF (`@media print` light-paper rules + 2-rAF print trigger), `.docx` (with pipe-table parsing), LaTeX (conditional `\usepackage{svg}`), Typst, `.councilpack` archives, 7 CSL styles, `.bib`/`.ris`/`.csl.json`, CSV/SVG/PNG visual exports, and SHA-256 `proof-bundle.html`.
- **7 Lazy-Loaded Visual Engines:** `@xyflow/react` + `elkjs`, `echarts`, `markmap`, `mafs`, `function-plot`, and opt-in `plotly` / `three` (`@react-three/fiber`), synced to `light`/`sepia`/`dark` tokens with numeric provenance tags.
- **Open Ecosystem & Privacy:** Local **MCP Server** (`npm run mcp`), **One-Switch Air-Gap Mode** (`airGapGuard.ts`), **Obsidian / Overleaf / Zotero** sync bridges (`server/sync/`), plus **Chrome Web Clipper** and **Microsoft Word Add-in** (`extensions/`).

---

## Quick Start

### Prerequisites
- **Node.js 22+** (Node 24 recommended for built-in `node:sqlite`)
- **At least one LLM provider:**
  - **Local / Free (Zero API Keys):** Run [Ollama](https://ollama.com/) or [LM Studio](https://lmstudio.ai/) locally—Council auto-discovers installed models.
  - **Cloud BYOK:** Any API key for **Gemini**, **OpenAI**, **Anthropic**, **OpenRouter**, or custom OpenAI-compatible endpoints (via `.env` or encrypted in-app under **Settings → Providers**).

### Install & Run

```bash
git clone https://github.com/sgd-lab/council.git
cd council
npm install
cp .env.example .env   # optional if configuring keys in-app or using Ollama
npm run dev            # Express API + Vite HMR on http://127.0.0.1:3000
```

Open **`http://localhost:3000`** in your browser. To run the local MCP server for Claude Desktop, Cursor, or VS Code, use `npm run mcp`.

### Verification

```bash
npm run lint    # TypeScript strict type-check (tsc --noEmit)
npm test        # 82 unit & integration test suites
npm run build   # Production Vite bundle
```

---

## Project Structure

```text
council/
├── server.ts                       # Express + Vite entry, loopback auth, clipper mount & SSE
├── server/
│   ├── councilEngine.ts            # Multi-agent orchestration runtime & intent dispatch
│   ├── engine/                     # Pipeline stages, unified/prefix/LLM caches, cascading router,
│   │                               # context packer, chatIntentRouter, reportUpdateHandler, sseDiff
│   ├── verification/               # Claim extractor, passage retriever, hybrid verifier & retractions
│   ├── sync/                       # Obsidian vault, Overleaf git & Zotero two-way sync bridges
│   ├── mcp/                        # Local Model Context Protocol stdio server, tools & resources
│   ├── routes/                     # Modular library, provider, Phase 2, sync, clipper, Word & export routes
│   ├── libraryDb.ts & ragVault.ts  # SQLite WAL + FTS5 + vector Global Library & RAG retrieval
│   ├── epistemicEngine.ts          # Tier 1–4 gating, retraction checks & full-manuscript NLI
│   ├── scholarlyPipeline.ts        # Extraction matrix, PRISMA 2020, Risk of Bias & STORM roundtable
│   ├── extractionQueue.ts          # Resumable SQLite-backed batch extraction queue
│   ├── llmProviderClient.ts        # 10-provider LLM router, embeddings & continuation guard
│   ├── costLedger.ts & fastCache.ts# Per-call token/USD/cache-savings ledger & SWR search cache
│   ├── airGapGuard.ts & ssrfGuard.ts# Air-Gap network lock & DNS-resolved SSRF protection
│   └── docxExporter.ts & councilPack.ts # Native .docx & portable .councilpack archive exporters
├── src/
│   ├── App.tsx                     # Tabbed studio shell, split panes, ⌘K & persistent chatMode
│   ├── index.css                   # 3-theme Swiss-editorial tokens + @media print PDF layout
│   ├── components/                 # Studio views, Tiptap editor, Vernier TOC, Reader & Matrix
│   ├── council/                    # Protocol state, reportToc, downloadHelper, CSL & exports
│   └── features/visuals/           # Lazy-loaded 7-engine VisualRenderer & Zod schemas
├── extensions/                     # Chrome Web Clipper & Microsoft Word Add-in
└── docs/
    ├── ARCHITECTURE.md             # System topology, caching, orchestration & data model
    └── ROADMAP.md                  # Shipped milestones & upcoming work
```

---

## Essential Documentation

- **[Architecture](docs/ARCHITECTURE.md)** — System topology, multi-agent & caching pipelines, SQLite schema, and export/visual architecture.
- **[Design System](DESIGN.md)** — `Alabaster Paper` / `Archival Folio` / `Obsidian Telemetry` tokens, typography, motion, and Archival Vernier craft.
- **[Roadmap](docs/ROADMAP.md)** — Shipped capabilities and upcoming ecosystem priorities.
- **[Security](SECURITY.md)** — Local-first trust boundaries, Air-Gap mode, AES-256-GCM key storage, loopback auth, and SSRF hardening.
- **[Contributing](CONTRIBUTING.md)** & **[Changelog](CHANGELOG.md)**.

## License

MIT
