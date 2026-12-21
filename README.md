<div align="center">

<br />

<img src="docs/assets/council-readme-v2-vernier.svg" alt="Council" width="480" />

**Open-source, citation-audited multi-agent research & archival writing studio.**

Built for PhD scholars, clinical & technical researchers, policy analysts, and investigative writers who refuse black-box summaries, unverified citations, and closed-source lock-in.

[![License: MIT](https://img.shields.io/badge/License-MIT-12171D.svg)](#license)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-164E63.svg)](#quick-start)
[![Tests](https://img.shields.io/badge/Tests-599%20passing-15803D.svg)](#verification)
[![Local-First SQLite](https://img.shields.io/badge/Storage-Local%20SQLite%20WAL-C2410C.svg)](#global-library--local-pdf-grounding)

</div>

<br />

![Council Research & Writing Studio](docs/assets/council-workspace-preview.svg)

---

## Why Council?

Most commercial AI research platforms trap your papers behind monthly subscriptions, hide which model or prompt touched a claim, and ask a single LLM to search, summarize, and grade its own homework.

**Council** is local-first, model-agnostic, and epistemically adversarial by architecture:

- **Adversarial Multi-Agent Orchestration:** Scouts gather verbatim passages, Section Authors draft strictly from grounded claims, and an independent **Full-Manuscript NLI Citation Auditor** verifies every claim against primary snippets—surfacing `verified`, `partially_supported`, `unsupported`, `contradicted`, and `unaudited` statuses without silently rubber-stamping prose.
- **Zero-Lock-In BYOK & Local Models:** Connect **10 LLM providers**—Gemini, OpenAI, Anthropic, OpenRouter, SubQ, Coarena, CrowLLM, Custom OpenAI-compatible endpoints, or **zero-key local Ollama / LM Studio**—with a real-time per-call **Cost & Budget Ledger** and hard USD spend caps.
- **Local SQLite Global Library with Pixel-Level PDF Citations:** Index PDFs, DOCX, XLSX, CSV, Markdown, and pasted screenshots into a persistent cross-project SQLite WAL + FTS5 + vector library. Every citation jumps directly to the exact **amber-highlighted PDF bounding box**, or renders full Markdown/Office/Image sources cleanly side-by-side.
- **Publication-Ready Synthesis Studio:** Draft inside a calm Swiss-editorial Tiptap v3 canvas (`light`, `sepia`, `dark`), extract structured **Full-Text Evidence Matrices** with **PRISMA 2020** screening, run **Multi-Model STORM Peer-Review Roundtables**, and export directly to **`.docx`**, **LaTeX**, **Typst**, **7 CSL styles**, **BibTeX/RIS**, or a **SHA-256 Offline Proof Bundle**.

---

## How Council Compares to Closed-Source Research Platforms

| Capability | Council (Open Source) | Commercial Research SaaS (Anara, Elicit, Scite, Jenni) |
| :--- | :--- | :--- |
| **Pricing & Lock-In** | 100% open source, BYOK + free local Ollama/LM Studio, hard USD budget caps | \$15–\$60/mo per seat, opaque credit pools, proprietary cloud lock-in |
| **Epistemic Verification** | 100% full-manuscript claim NLI audit + Tier 1–4 source gating + Crossmark/OpenAlex retraction checks | Spot-check summaries or single-pass citation matching |
| **Multi-Model Peer Review** | Adversarial **STORM Roundtable** with per-persona model overrides + tracked inline diffs | Single-model self-critique |
| **Evidence Extraction Matrix** | Full-text per-paper RAG extraction, custom columns, human-verified cell locks, PRISMA 2020 screening | Abstract-only or paywalled matrix row limits |
| **Local Library & Zotero** | Local SQLite WAL + FTS5, pixel-exact PDF bbox reader, Zotero local SQLite & Web API v3, DOI/arXiv/PMID/BibTeX/RIS | Cloud-only storage; limited local Zotero sync |
| **Publication Exports** | Native `.docx`, LaTeX (`\includesvg`), Typst, 7 CSL styles, `.bib`, `.ris`, `.csl.json`, SHA-256 Proof Bundle | Mostly Markdown/Word; rarely Typst or cryptographic audit bundles |
| **Data Ownership** | All workspaces, SQLite indexes, and AES-256-GCM encrypted keys stay strictly on your machine | Documents uploaded to vendor servers |

---

## Core Capabilities

### 1. Muscle-Memory Research Workspace
- **Browser-Grade Tabbed Studio:** Multi-tab workspace (`Home`, `Library`, `Settings`, open research sessions) with middle-click close, right-click tab context menus (`Pin`, `Close Others`, `Close Right`), `Alt+1`–`Alt+9` switching, and `Ctrl+Shift+T` tab restore.
- **Stay-in-Chat Grounding:** Scope library sources without leaving your chat via the inline **5-item searchable Library Scope popover**, `@filename` / `@folder` mention autocomplete, left-rail hover `+` quick-scope, drag-and-drop file upload, and **universal `Ctrl+V` clipboard paste** (screenshots, images, PDFs, Markdown, and long text).
- **Notion-Grade Report Selection → Ask AI:** Highlight any line or paragraph in a generated report to float **`Ask AI`** (attaches a removable `"Selected from Report"` excerpt card to Chat), 1-click **`Explain` / `Verify` / `Simplify` / `Challenge`**, or **Inline Document Edit Copilot** with tracked diffs.
- **Global `⌘K` Command Palette & `?` Shortcuts:** Fuzzy-search every Library document, folder, chat session, research skill (`/citation-check`, `/systematic-matrix`, `/counter-evidence`, etc.), theme, and action.

### 2. Global Library & Local PDF Grounding
- **Cross-Project SQLite Engine (`node:sqlite`):** Single-file WAL database with FTS5 full-text indexing (`porter unicode61`) and Float32 vector embeddings—zero native C++ build headaches.
- **1-Click Multi-Source Ingestion:** Upload local PDFs, DOCX, XLSX, CSV, Markdown, and images (with optional Docling & vision OCR fallback), or import directly by **DOI, arXiv ID, PMID, URL, BibTeX, RIS, Unpaywall / Europe PMC Open Access**, or **Zotero** (read-only local `zotero.sqlite` or Web API v3).
- **Universal Document Reader:** Interactive `pdfjs-dist` viewer with amber bounding-box passage jumps for PDFs, full formatted Markdown rendering (`Formatted | Raw | Chunks` + in-doc Find + highlight-to-ask), native image preview, and Finder-style drag-to-folder organization.

### 3. Epistemic Rigor, Extraction Matrices & STORM Roundtables
- **Epistemic Source Engine:** Classifies evidence into **Tiers 1–4** (peer-reviewed journals → preprints/institutional → journalism → unverified web) with an optional scholarly **Block Tier-4** gate, automated **Crossref Crossmark & OpenAlex retraction detection**, and open **Support / Contrast / Mention** citation stance analysis.
- **Full-Text Evidence Extraction Matrix & PRISMA 2020:** Define domain templates or custom AI columns, re-extract single cells/rows/columns from full-text chunks, lock human-verified cells, and run PRISMA 2020 screening with human overrides.
- **Closed-Loop Multi-Model STORM Roundtable:** Assign different LLMs to distinct reviewer personas (e.g., Methodologist, Domain Skeptic, Policy Economist), dispatch targeted scouts for blind spots, and accept critique patches via tracked inline diffs.
- **Immutable Revision History:** Every report milestone and manual edit is snapshotted in SQLite (`revisions.db`) with instant diff comparison and rollback.

### 4. Publication Exports & Evidence-Bound Visuals
- **7 CSL Styles + Academic Formats:** APA 7, IEEE, Nature, Chicago, MLA 9, Vancouver, and Harvard—exported cleanly as native **`.docx`**, **LaTeX (`.tex`)**, **Typst (`.typ`)**, **Markdown**, **`.bib`**, **`.ris`**, **`.csl.json`**, and a self-contained **SHA-256 Verified Offline Proof Bundle (`proof-bundle.html`)**.
- **7 Lazy-Loaded Open-Source Visualization Engines:** `@xyflow/react` + `elkjs` (systems & PRISMA 2020 flowcharts), `echarts` (with SVG + CSV export), `markmap` (literature trees), `mafs` + `function-plot` (2D math/physics), and opt-in `plotly` / `three` (`@react-three/fiber`)—all synced to live `light` / `sepia` / `dark` tokens and tagged with numeric provenance (`data_bound` vs `illustrative_unverified`).

---

## Quick Start

### Prerequisites
- **Node.js 22+** (Node 24 recommended for built-in `node:sqlite`)
- **At least one LLM provider:**
  - **Local / Free (Zero API Keys):** Run [Ollama](https://ollama.com/) or [LM Studio](https://lmstudio.ai/) locally—Council auto-discovers installed models.
  - **Cloud BYOK:** Any API key for **Gemini**, **OpenAI**, **Anthropic**, **OpenRouter**, or custom OpenAI-compatible endpoints (configurable via `.env` or encrypted in-app under **Settings → Providers**).

### Install & Run

```bash
# 1. Clone and install dependencies
git clone https://github.com/sgd-lab/council.git
cd council
npm install

# 2. Copy environment template (optional if configuring keys in-app or using Ollama)
cp .env.example .env

# 3. Start the full-stack studio (Express API + Vite HMR on http://127.0.0.1:3000)
npm run dev
```

Open **`http://localhost:3000`** in your browser.

### Verification & Ecosystem CLIs

```bash
npm run lint    # TypeScript strict type-check (tsc --noEmit)
npm test        # 599 unit, integration, adversarial & soak tests across 94 suites
npm run eval    # Golden-set citation & claim regression benchmark (JSON + Markdown)
npm run build   # Production Vite bundle
npm run mcp     # Local stdio Model Context Protocol (MCP) server (see docs/MCP.md)
```

---

## Project Structure

```text
council/
├── server.ts                       # Express + Vite server entry, loopback auth & SSE stream
├── server/
│   ├── councilEngine.ts            # Multi-agent orchestration runtime & adversarial audit loop
│   ├── llmProviderClient.ts        # 10-provider LLM router, embeddings & continuation guard
│   ├── epistemicEngine.ts          # Tier 1–4 gating, retraction checks & full-manuscript NLI
│   ├── scholarlyPipeline.ts        # Full-text extraction matrix, PRISMA 2020 & STORM roundtable
│   ├── libraryDb.ts                # SQLite WAL + FTS5 + Float32 vector Global Library
│   ├── documentParser.ts           # Local PDF bbox, DOCX, XLSX, Markdown & image parser
│   ├── importers.ts                # Zotero (SQLite + API), DOI/arXiv/PMID, BibTeX/RIS & OA
│   ├── revisionsDb.ts              # SQLite immutable manuscript revision snapshots
│   ├── copilotService.ts           # 6 inline grounded writing copilot actions
│   ├── docxExporter.ts             # Native .docx scholarly exporter
│   ├── costLedger.ts               # Per-call token/USD ledger & hard budget enforcement
│   ├── providerKeyStore.ts         # AES-256-GCM encrypted local key vault
│   ├── ssrfGuard.ts                # DNS-resolved SSRF, redirect-hop & magic-byte protection
│   └── routes/                     # Modular library, provider, Phase 2 & export Express routes
├── src/
│   ├── App.tsx                     # Tabbed studio shell, split panes, ⌘K, toasts & shortcuts
│   ├── index.css                   # 3-theme Swiss-editorial CSS tokens (light / sepia / dark)
│   ├── components/                 # Studio views, Tiptap editor, Universal Reader & composers
│   ├── council/                    # Protocol state machine, CSL formatter, exports & skills
│   └── features/visuals/           # Lazy-loaded 7-engine VisualRenderer & Zod schemas
└── docs/
    ├── ARCHITECTURE.md             # Technical architecture, data model & security boundaries
    └── ROADMAP.md                  # Shipped milestones (v0.3) and upcoming Phase 3 ecosystem
```

---

## Essential Documentation

- **[Architecture](docs/ARCHITECTURE.md)** — Runtime architecture, SQLite schema, epistemic pipeline, and 7-engine visual stack.
- **[MCP Server & Plugin Guide](docs/MCP.md)** — Stdio/HTTP MCP setup for Claude Desktop, Cursor, and Antigravity plus sandboxed declarative plugins.
- **[Design System](DESIGN.md)** — `Alabaster Paper` / `Archival Folio` / `Obsidian Telemetry` tokens, WCAG AA contrast, typography, motion, and Quorum Seal branding.
- **[Next-Phase Audit & Plan](docs/next/PLAN.md)** — Complete 12-workstream blueprint, schema migration registry (`chats.db` v8, `library.db` v3), and feature flags ([Audit](docs/next/AUDIT.md)).
- **[Roadmap](docs/ROADMAP.md)** — Shipped capabilities and future milestones.
- **[Security](SECURITY.md)** — Local-first trust boundaries, Air-Gap & PII scanner, AES-256-GCM key storage, loopback auth, and SSRF hardening.
- **[Contributing](CONTRIBUTING.md)** & **[Changelog](CHANGELOG.md)**.

## License

MIT
