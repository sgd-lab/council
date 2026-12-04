# `/council` Roadmap

## Phase 1 — Core Protocol & Standalone Studio (Shipped)
- Multi-agent chess roster (`King` through `Scribe`), `#seq` message board, channel wakeup router, and atomic file-backed workspaces.
- 5 unified views (`Report`, `Vault`, `Overview`, `Board`, `Sources`) with Tiptap v3 editor, Extraction Matrix, and STORM Roundtable peer review.
- 7 lazy-loaded open-source visualization engines (`@xyflow/react` + `elkjs`, `markmap`, `echarts`, `mafs`, `function-plot`, `plotly.js-dist-min`, `@react-three/fiber`).

## Phase 2 — Swiss Research Instrument Polish (In Progress)
- Complete 3-theme Kestrel CSS token migration (`light`, `sepia`, `dark`) across all 21 components and visualization themes.
- Declarative `motion.json` transitions and `⌘K` Command Palette across all views.
- CI pipeline (`tsc --noEmit` + `vite build`) and contributor documentation.

## Phase 3 — Native Project Kestrel Integration (Planned)
- Mount `/council` directly inside `sgd-lab/Kestrel` via `/council <brief>` slash directive.
- Bridge `StreamHub` resumable SSE (`Last-Event-ID`), AES-256-GCM BYOK vault, and 5-tier K-CMS memory.
- One-click **Promote to Document Studio** (`ArtifactCanvasEditor.tsx`) preserving unified `[1]` PDF + `[W1]` web citations.
