# `/council` — Multi-Agent Deep Research & Archival Writing Studio

![/council Research & Writing Workspace](docs/assets/council-workspace-preview.svg)

`/council` is an open-source, chess-table multi-agent workspace purpose-built for **deep researchers, investigative analysts, academic authors, and long-form technical writers**. Instead of trusting a single-shot chat response to gather sources, synthesize prose, and fact-check itself, `/council` coordinates specialized autonomous pieces across a shared `#seq`-ordered board—turning complex, contradictory source material into citation-audited, publication-grade reports with interactive diagrams and charts.

---

## Why `/council` Exists

Most AI research tools collapse research and writing into one opaque prompt loop: sources get blended together, contradictions are quietly smoothed over, and diagrams fall back to rigid static flowcharts.

`/council` takes a fundamentally different approach:
- **Adversarial Separation of Roles:** Research Scouts gather raw verbatim snippets and log atomic claims; Section Authors own isolated manuscript sections; Citation Auditors verify every claim against primary evidence and flag contradictions instead of silently overwriting prose.
- **Claim-First Drafting & Contradiction Surfacing:** When primary sources disagree, `/council` preserves the divergence explicitly in the Claim Ledger and Multi-Perspective Peer Review panel so the writer decides how to frame it.
- **Archival Publication Canvas:** Long-form writing happens directly inside a calm, Swiss-editorial Tiptap v3 editor (`Fraunces` + `Plus Jakarta Sans` + `JetBrains Mono`) with clickable inline evidence dossiers, an Evidence Extraction Matrix, and one-click scholarly export.

---

## The Chess-Table Orchestration Model

Every agent on the board has a clear silhouette, strict ownership boundary, and non-color redundant state (`◆ working`, `○ waiting`, `‖ stopped`, `△! stalled`, `× retired`):

| Piece | Role | Responsibility |
| :--- | :--- | :--- |
| **King** (`coordinator`) | Council Chair | Decomposes the brief into non-overlapping tracks, allocates pieces, and governs final sign-off. |
| **Queen** (`strategist`) | Lead Strategist | Coordinates multi-chapter dependencies, shared terminology, and sharded research pools. |
| **Knight** (`scout-*`) | Source Scout | Executes parallel discovery across the multi-provider retrieval mesh and indexes verbatim snippets. |
| **Rook** (`author-*`) | Section Author | Owns isolated manuscript sections (`sections/*.md`) and drafts strictly from grounded claims. |
| **Bishop** (`auditor-*`) | Citation Auditor | Audits inline citations against raw snippets and routes defects back to authors without editing their files. |
| **Pawn** (`extractor-*`) | Sharded Extractor | Processes batch URLs, PDFs, and tables in parallel, then retires cleanly on completion. |
| **Sentinel** (`monitor`) | Stall Monitor | Detects stalled boards or unanswered handoffs and posts targeted `[stall]` wakeups citing exact `#seq` IDs. |
| **Scribe** (`narrator`) | Overview Narrator | Silently maintains the live Overview (`view.json`), outcome threads, and attention queue. |

---

## Five Unified Workspace Views

1. **Report (`ReportStudioView`)**: Four editorial surfaces in one calm workspace—**Document** (Tiptap v3 WYSIWYG canvas + inline interactive figures), **Matrix** (cross-source Evidence Extraction Matrix), **Review** (Multi-Perspective Peer Review Roundtable & blind-spot ledger), and **Markdown** (raw source + scholarly export).
2. **Vault (`KnowledgeVaultView`)**: Ingest PDFs, CSV tables, and pasted reports into searchable chunks, extracted quantitative metrics, and key takeaways.
3. **Overview (`OverviewView` + `LiveOrchestrationGraph`)**: Real-time Parent → Sub-Agent execution hierarchy graph, Attention Queue, Active Workstreams, and recent inter-agent handoffs.
4. **Board (`BoardView` + `LeftRosterRail`)**: Append-only `#seq` message board with channel filters (`#main`, `#sources`, `#drafting`, `#verification`), `@mention` wakeup routing, and `J`/`K` keyboard traversal.
5. **Sources (`ProvidersView`)**: Live Model Catalog, multi-provider retrieval mesh status, and an interactive Query Sandbox.

---

## Lightweight, Open-Source 7-Engine Visualization Stack

Every visualization engine is **100% open-source** and **code-split via `React.lazy()`** so heavy scientific libraries load only when a report actually renders them:

- **Systems, Causal Loops & Architectures:** `@xyflow/react` + `elkjs` (Web Worker automatic layout)
- **Concept Maps & Literature Trees:** `markmap-lib` + `markmap-view`
- **Quantitative Charts & Flows:** `echarts` (tree-shaken `core`, synced to live `light` / `sepia` / `dark` CSS tokens)
- **Interactive 2D Math & Physics:** `mafs` + `function-plot`
- **Deferred Scientific & 3D Models:** `plotly.js-dist-min` and `three` + `@react-three/fiber` + `@react-three/drei`

---

## Project Structure

```text
council/
├── server.ts                       # Express + Vite server entry & REST/SSE API
├── server/
│   ├── councilEngine.ts            # Multi-agent orchestration runtime & tool loop
│   ├── councilPrompts.ts           # Role-specific system prompts (King → Scribe)
│   ├── researchMesh.ts             # Multi-provider retrieval router & fallback policy
│   ├── academicSearch.ts           # Scholarly discovery adapters
│   ├── ragVault.ts                 # Knowledge Vault ingestion & chunk retrieval
│   ├── scholarlyPipeline.ts        # Citation compilation & export pipeline
│   ├── modelCatalog.ts             # Live model & capability registry
│   └── workspaceStore.ts           # Atomic file-backed workspace persistence
├── src/
│   ├── App.tsx                     # 3-zone shell, resizable split pane, 3-theme & ⌘K wiring
│   ├── index.css                   # Semantic 3-theme CSS tokens (light / sepia / dark)
│   ├── design/                     # Declarative motion.json, theme & keyboard utilities
│   ├── components/                 # 22 UI views, editors, drawers, and CommandPalette
│   ├── council/                    # Pure protocol state machine, types, client, & unit tests
│   └── features/visuals/           # Lazy-loaded 7-engine VisualRenderer & Zod schemas
└── docs/
    ├── assets/                     # Visual previews and diagrams
    ├── ARCHITECTURE.md             # System architecture, protocol & design system
    └── GIT_COLLABORATION_GUIDE.md  # Plain-language guide to commits, branches, issues & PRs
```

---

## Quick Start

### Prerequisites
- **Node.js 22+** (or **Bun 1.2+**)
- A `GEMINI_API_KEY` in `.env` (optional search provider keys for Brave, Tavily, Exa, Firecrawl, and TinyFish can also be configured in `.env`; see `.env.example`).

### Install & Run
```bash
# 1. Configure environment variables
cp .env.example .env

# 2. Install dependencies
bun install
# or: npm install --legacy-peer-deps

# 3. Start the full-stack workspace (http://localhost:3000)
npm run dev

# 4. Type-check and build for production
npm run lint
npm run build
```

---

## Documentation
- **[Architecture & Design System](docs/ARCHITECTURE.md)**
- **[Git & GitHub Collaboration Guide](docs/GIT_COLLABORATION_GUIDE.md)**
- **[Contributing Guide](CONTRIBUTING.md)**
