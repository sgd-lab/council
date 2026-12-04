# `/council` Architecture & Design System Guide

This document explains how `/council` works end-to-end—from its multi-agent orchestration engine and isolated workspace persistence to its Kestrel-compatible 3-theme design system and declarative motion layer.

---

## 1. Multi-Agent Chess Protocol

`/council` adapts a shared-board multi-agent architecture specifically for deep research and long-form writing. Rather than letting one monolithic agent search, draft, and self-grade in a single prompt, responsibilities are separated by role:

| Piece | Role | Primary Responsibility |
| :--- | :--- | :--- |
| **King (`coordinator`)** | Council Chair | Decomposes the user's brief into non-overlapping workstreams, spawns pieces, resolves escalations, and never writes body prose inline. |
| **Queen (`strategist`)** | Lead Strategist | Optional sub-chair for complex multi-chapter monographs; coordinates sharded scouts and shared glossary terms. |
| **Knight (`scout-*`)** | Source Scout | Executes parallel discovery queries across the multi-provider search mesh and logs structured evidence + atomic claims. |
| **Rook (`author-*`)** | Section Author | Holds exclusive write ownership over assigned manuscript sections (`sections/*.md`), drafting strictly from verified claims. |
| **Bishop (`auditor-*`)** | Citation Auditor | Cross-checks claims against raw retrieved snippets and flags unsupported or contradictory statements back to Rooks/Scouts without editing their files. |
| **Pawn (`extractor-*`)** | Sharded Extractor | Homogeneous worker pool for batch URL/document extraction; permanently retired (`kill`) when the batch completes. |
| **Sentinel (`monitor`)** | Stall Monitor | Detects deadlocked boards (all live pieces waiting while work remains unfinished) and posts targeted `[stall]` wakeups citing exact `#seq` numbers. |
| **Scribe (`narrator`)** | Overview Narrator | Silent observer that never posts to the board; maintains atomic `view.json` snapshots powering the Overview dashboard. |

### Message Board & Addressing Rules
- Every board post receives a strictly monotonic sequence number (`#seq`).
- `@name` wakes a specific piece across any channel (a wakeup doorbell, never a passive CC).
- `@#channel` wakes every member subscribed to that workstream channel (`#sources`, `#drafting`, `#verification`).
- `@all` broadcasts a global rule or decision to all live pieces.
- Workers park cleanly between turns so idle pieces consume zero tokens until explicitly addressed.

---

## 2. Workspace Persistence & Server Architecture

The Express + Vite backend (`server.ts` + `server/*`) stores every council workspace on disk under `.council-workspaces/<councilId>/`:
- `state.json` — Active session metadata, roster states, channels, and provider routing policy.
- `board.jsonl` — Append-only `#seq` message log.
- `evidence.json` & `citations.json` — Raw retrieved snippets, provider provenance, and citation audit verdicts.
- `report.md` & `sections/*.md` — Isolated section drafts and the assembled publication manuscript.
- `view.json` & `prefs.md` — Silent Narrator snapshot and relayed user overview preferences.

---

## 3. Lazy-Loaded 7-Engine Visualization System (`src/features/visuals/`)

To replace rigid static flowcharts without bloating initial page load, `/council` uses a typed `VisualArtifactSpec` registry (`src/features/visuals/registry.ts`) with strict `React.lazy()` code-splitting:
- **Lightweight Core (lazy chunks):** `@xyflow/react` + `elkjs` (Web Worker layout) for interactive system/causal diagrams; `markmap` for hierarchical concept maps; tree-shaken `echarts` for quantitative charts and flows; `mafs` + `function-plot` for 2D math and physics.
- **Deferred Scientific Engines (loaded only on demand):** `plotly.js-dist-min` for statistical distributions/3D surfaces and `@react-three/fiber` + `@react-three/drei` for interactive 3D spatial models.
- Every visual renders inside `<VisualErrorBoundary>` so a malformed LLM spec degrades cleanly without crashing the report editor.

---

## 4. Swiss Research Instrument UI & Declarative Motion

### 3-Theme Kestrel Token Architecture (`src/index.css`)
All surfaces, typography, hairlines, and semantic status colors map to CSS custom properties scoped by `[data-theme="light" | "sepia" | "dark"]`:
- **`light` (Swiss Archival):** `#F5F6F8` desk, `#FFFFFF` paper, `#111317` ink, `#E4E7EC` hairlines, `#1D4ED8` cobalt accent.
- **`sepia` (Archival Rag Paper):** `#F2EFE7` desk, `#FAF8F3` paper, `#1C1917` ink, `#DDD7C9` hairlines.
- **`dark` (Calibrated Instrument Slate):** `#0B0F17` desk, `#101622` paper, `#E6ECF5` ink, `#1E293B` hairlines, `#3B82F6` cobalt accent.

### Declarative Motion (`src/design/motion.json` & `src/design/motion.ts`)
Rather than scattering ad-hoc durations across components, UI motion curves live in `src/design/motion.json` and wrap the app in `<MotionConfig reducedMotion="user">`:
- **`arrive`** (`[0.16, 1, 0.3, 1]`, `180ms`): Drawers docking, modals opening, panel transitions.
- **`exit`** (`[0.4, 0, 1, 1]`, `120ms`): Dismissing overlays and transient notices.
- **`snap`** (`[0.34, 1.56, 0.64, 1]`, `220ms`): Active tab indicator and high-signal state confirmations.
- **`squash`** (volume-preserving `scaleX` / `scaleY`, `240ms`): Subtle tactile settle for chess-piece state transitions.
