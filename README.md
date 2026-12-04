# `/council` — Multi-Agent Deep Research & Long-Form Writing Studio

`/council` is an open-source, chess-themed multi-agent orchestration workspace built for **deep researchers, investigative analysts, academic authors, and long-form technical writers**. Inspired by Antigravity's `/swarm` protocol and architected as a standalone module that integrates cleanly into [Project Kestrel](https://github.com/sgd-lab/Kestrel), `/council` coordinates specialized AI agents across a shared `#seq`-indexed message board to discover primary sources, build an auditable claim ledger, draft isolated manuscript sections, and verify every citation before publication.

## Who It Is For
- **Deep Researchers & Policy Analysts** who need parallel multi-engine source discovery and explicit contradiction tracking instead of single-shot summaries.
- **Technical & Academic Writers** who want a calm, archival publication editor (Tiptap + KaTeX + interactive figures) backed by passage-level citation auditing.
- **Engineers Building AI Research Tools** who want a clean, zero-slop React 19 + TypeScript + Vite + Express reference implementation with lazy-loaded interactive visualization engines.

## Core Capabilities
- **Chess-Piece Multi-Agent Orchestration**: Every agent plays a distinct role on the board—**King** (Council Chair/Coordinator), **Queen** (Lead Strategist), **Knights** (Source Scouts), **Rooks** (Isolated Section Authors), **Bishops** (Adversarial Citation Auditors), **Pawns** (Sharded Extractors), **Sentinel** (Stall Monitor), and **Scribe** (Silent Overview Narrator maintaining atomic `view.json`).
- **Five Unified Workspace Views**:
  - **Report**: Tiptap v3 archival publication canvas with inline citation inspection, Evidence Extraction Matrix, Multi-Perspective Peer Review (STORM Roundtable), Markdown source mode, and scholarly export.
  - **Vault**: Research Knowledge Vault for ingesting PDFs, CSVs, and reports into searchable chunks, extracted quantitative metrics, and key takeaways.
  - **Overview**: Live Parent → Sub-Agent execution hierarchy graph, Attention Queue, Active Workstreams, and recent inter-agent handoffs.
  - **Board**: Append-only `#seq` message board with channel filtering (`#main`, `#sources`, `#drafting`, `#verification`), `@name`/`@#channel`/`@all` wakeup routing, and the Chess Roster rail.
  - **Sources**: Live Model Catalog, multi-provider retrieval mesh status, and an interactive Query Sandbox.
- **Lightweight, 100% Open-Source 7-Engine Visualization Stack**: Strictly code-split via `React.lazy()` so heavy engines load only when a report needs them—`@xyflow/react` + `elkjs` (Web Worker), `markmap`, tree-shaken `echarts`, `mafs`, `function-plot`, deferred `plotly.js-dist-min`, and deferred `@react-three/fiber`.
- **Kestrel-Compatible Swiss Design System**: Three calibrated themes (`light`, `sepia`, `dark`), declarative motion curves in `src/design/motion.json`, and a keyboard-first `⌘K` Command Palette.

## Project Structure

```text
council/
├── server.ts                       # Express + Vite server entry & REST/SSE routes
├── server/
│   ├── councilEngine.ts            # Multi-agent orchestration runtime & tool loop
│   ├── councilPrompts.ts           # Role-specific system prompts (King..Scribe)
│   ├── researchMesh.ts             # Multi-provider search router & fallback policy
│   ├── academicSearch.ts           # Scholarly discovery adapters
│   ├── ragVault.ts                 # Knowledge Vault ingestion & retrieval
│   ├── scholarlyPipeline.ts        # Export & citation compilation pipeline
│   ├── modelCatalog.ts             # Live model & capability registry
│   └── workspaceStore.ts           # Atomic file-backed workspace persistence
├── src/
│   ├── App.tsx                     # 3-zone shell, resizable split pane, 3-theme & Cmd+K wiring
│   ├── index.css                   # Semantic 3-theme CSS tokens (light / sepia / dark)
│   ├── design/
│   │   ├── motion.json             # Single source of truth for UI easing curves & springs
│   │   └── motion.ts               # Typed Framer Motion (motion/react) helpers
│   ├── components/                 # 22 UI views, drawers, editors, and CommandPalette
│   ├── council/                    # Pure protocol state machine, types, client, & unit tests
│   └── features/visuals/           # Lazy-loaded 7-engine VisualRenderer & Zod schemas
└── docs/
    ├── ARCHITECTURE.md             # Technical architecture, protocol & design system guide
    └── GIT_COLLABORATION_GUIDE.md  # Plain-language guide to commits, branches, issues & PRs
```

## Quick Start

### Prerequisites
- **Node.js 22+** (or **Bun 1.2+**)
- A `GEMINI_API_KEY` in `.env` (see `.env.example` for optional third-party search provider keys such as Brave, Tavily, Exa, Firecrawl, and TinyFish; native Gemini Search grounding works out of the box when optional keys are omitted).

### Install & Run
```bash
# 1. Copy environment template and add your API key
cp .env.example .env

# 2. Install dependencies
bun install
# or: npm install --legacy-peer-deps

# 3. Start the full-stack dev server (Express + Vite on http://localhost:3000)
npm run dev

# 4. Type-check and build for production
npm run lint
npm run build
```

## Documentation & Guides
- **[Architecture & Design System Guide](docs/ARCHITECTURE.md)** — Deep dive into the chess-piece protocol, message board addressing, 7-engine visual registry, and Kestrel theme tokens.
- **[Git & GitHub Collaboration Guide](docs/GIT_COLLABORATION_GUIDE.md)** — Simple, practical explanations of commits, branches, issues, and pull requests for contributors.
- **[Contributing Guide](CONTRIBUTING.md)** — How to set up locally, follow code quality standards, and submit clean pull requests.
