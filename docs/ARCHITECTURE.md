# Council — Technical Architecture

Council is a local-first, full-stack TypeScript application (**Express + Vite 8 + React 19 + Tiptap v3 + Node 22+ `node:sqlite`**) built around strict separation of concerns between retrieval, caching, synthesis, epistemic verification, and archival publication.

---

## 1. System Topology

```text
Browser UI (React 19 + Vite 8 + Tiptap v3 + Archival Vernier TOC + 7 Lazy Visual Engines)
       │  REST API + Delta Server-Sent Events (/api/councils/:id/stream)
       ▼
Express Server (server.ts — 127.0.0.1 loopback default + optional Bearer auth + Air-Gap guard)
  ├── Orchestration, Routing & Caching (server/engine/)
  │   ├── councilEngine.ts          Multi-agent loop, intent dispatch & mode persistence
  │   ├── chatIntentRouter.ts       Strict Auto / Research / Edit Report & visual routing
  │   ├── reportUpdateHandler.ts    Section targeting, heading matching & visual spec repair
  │   ├── cascadingRouter.ts        Model-tier & thinkingLevel escalation + circuit breaker
  │   ├── contextPacker.ts          RRF + MMR token-budget packing with table preservation
  │   ├── unifiedCache.ts           L1/L2 TTL + SWR + negative cache, LLM & prefix caches
  │   ├── sseDiff.ts                Delta SSE event buffering & idle session cleanup
  │   └── pipeline/                 Modular planning, scout, synthesis, critique & audit stages
  ├── Verification, Forensics & Scholarly Pipeline
  │   ├── verification/             Claim extractor, passage retriever, hybrid verifier & retractions
  │   ├── epistemicEngine.ts        Tier 1–4 classification, Crossmark/OpenAlex checks, NLI
  │   ├── scholarlyPipeline.ts      Evidence matrix, PRISMA 2020, Risk of Bias & STORM
  │   ├── extractionQueue.ts        Resumable SQLite batch extraction queue
  │   └── statisticalForensics.ts   Quantitative consistency & statistical checks
  ├── Ecosystem & Exports
  │   ├── mcp/                      Local Model Context Protocol stdio server
  │   ├── sync/                     Obsidian vault, Overleaf git & Zotero two-way sync
  │   ├── routes/                   Library, provider, Phase 2, sync, clipper, Word & export APIs
  │   └── docxExporter.ts & councilPack.ts
  └── Local-First Persistence (.council-workspaces/)
      ├── library.db (SQLite WAL)   Global collections, documents, pages, chunks, bboxes, FTS5
      ├── revisions.db (SQLite WAL) Immutable manuscript snapshots & diffs
      ├── provider_keys.json        AES-256-GCM encrypted provider credentials
      └── <council-id>/             state.json, board.jsonl, evidence.json, view.json
```

---

## 2. Multi-Agent Chess-Table Orchestration & Intent Routing

Council decouples retrieval, drafting, and auditing across distinct roles coordinated via an append-only `#seq`-ordered message board (`board.jsonl`) and wave execution (`server/engine/waveExecutor.ts`):

| Role | Identifier | Boundary & Responsibility |
| :--- | :--- | :--- |
| **Chair (King)** | `coordinator` | Decomposes the brief into non-overlapping tracks, allocates models (`swarmAllocation.ts`), governs sign-off. |
| **Strategist (Queen)** | `strategist` | Manages cross-section dependencies, shared terminology, and synthesis structure. |
| **Scout (Knight)** | `scout-*` | Runs parallel queries across the retrieval mesh and extracts verbatim grounded snippets. |
| **Author (Rook)** | `author-*` | Drafts isolated manuscript sections strictly from retrieved evidence records. |
| **Auditor (Bishop)** | `auditor-*` | Runs adversarial claim-level NLI audits and flags `unsupported` / `contradicted` claims without silently editing prose. |
| **Extractor (Pawn)** | `extractor-*` | Processes batch PDFs, tables, and matrix columns via the resumable `extractionQueue.ts`. |
| **Monitor (Sentinel)** | `monitor` | Detects stalled runs and emits targeted wakeups referencing exact `#seq` IDs. |
| **Narrator (Scribe)** | `narrator` | Maintains live `view.json` telemetry and attention queues. |

- **Strict Chat Mode Routing (`chatIntentRouter.ts` & `reportUpdateHandler.ts`):** When the user selects **Edit Report**, prompts route exclusively to targeted section edits or inline visual/graph generation (with prompt-to-heading matching and Zod visual-spec repair + single strict retry) instead of re-triggering research. `selectedChatMode` is preserved across edits, retries, and workspace tab switches.
- **Delta SSE Streaming (`sseDiff.ts`):** Streams incremental state diffs with bounded replay buffers and 5-minute idle cleanup, avoiding full-snapshot clones in memory.

---

## 3. Caching, Cascading Router & Context Packing

- **Multi-Layer Cache (`unifiedCache.ts`, `fastCache.ts`, `llmResponseCache.ts`, `promptPrefixCache.ts`):** Combines bounded in-memory/disk TTL + stale-while-revalidate (SWR) + negative caching for academic search, metadata, Open Access full-text, and deterministic LLM calls, alongside provider-native prompt prefix caching scoped to multi-batch runs.
- **Cascading Model Router (`cascadingRouter.ts` & `providerCircuitBreaker.ts`):** Starts eligible subtasks on fast/low-cost tiers and escalates either model tier or same-model `thinkingLevel` when confidence or validation fails.
- **Token-Budget Context Packer (`contextPacker.ts`):** Packs retrieved RAG passages using RRF + MMR deduplication while reserving guaranteed budget for structured tables and static rubrics.
- **Universal 10-Provider LLM Router & Cost Ledger (`llmProviderClient.ts`, `costLedger.ts`):** Supports `gemini`, `openai`, `anthropic` (`/v1/messages`), `openrouter`, `ollama`, `lmstudio`, `subq`, `coarena`, `crowllm`, and `custom` OpenAI-compatible endpoints with per-call token/USD/cache-savings tracking, bounded idempotency keys, `MAX_TOKENS` continuation guards, and hard `BudgetExceededError` caps.

---

## 4. Epistemic Grounding & Local SQLite Global Library

- **No Silent Rubber-Stamping:** `server/verification/` and `server/epistemicEngine.ts` never default failed/aborted checks to `'verified'`—failures surface explicitly as `'unaudited'`. Severity ordering (`contradicted > unsupported > partially_supported > unaudited > verified`) is shared via `src/council/citationStatus.ts`.
- **Source Tiering, Retractions & Forensics:** Classifies sources into **Tiers 1–4**, enforces optional **Block Tier-4** gating, checks Crossref Crossmark & OpenAlex retractions, classifies citation stance, and runs statistical forensics (`statisticalForensics.ts`).
- **Global Library (`server/libraryDb.ts`, `server/ragVault.ts`):** Uses Node's built-in `node:sqlite` (`DatabaseSync` in WAL mode) with `collections`, `documents`, `document_collections`, `council_documents`, `document_pages`, `document_chunks` (normalized PDF bounding boxes `[x, y, w, h]` + `Float32Array` embeddings), and `chunks_fts` (`porter unicode61`). Supported by `pdfjs-dist`, `mammoth`, `xlsx`, optional Docling/vision OCR, and Zotero/DOI/arXiv/PMID/BibTeX/RIS/Unpaywall/Europe PMC importers.

---

## 5. Studio UI, Archival Vernier TOC, Visuals & Exports

- **Archival Vernier TOC (`src/council/reportToc.ts`, `ReportHeadingExtension.ts`, `StudioOutlineSidebar.tsx`):** Parses nested H1–H4 headings + synthetic References with deduplicated slugs, attaches live ProseMirror `Decoration.node` IDs without polluting undo history, tracks active position via `IntersectionObserver`, and supports smooth `.ink-sweep-highlight` jumps in both rich-text and Markdown source modes.
- **7 Lazy-Loaded Visual Engines (`src/features/visuals/`):** `@xyflow/react` + `elkjs`, `echarts`, `markmap`, `mafs`, `function-plot`, and opt-in `plotly` / `three` (`@react-three/fiber`), all Zod-validated and tagged with numeric provenance (`data_bound` vs `illustrative_unverified`).
- **Unified Export & Print/PDF Pipeline (`src/council/downloadHelper.ts`, `server/routes/exportRoutes.ts`, `server/docxExporter.ts`, `server/councilPack.ts`):** All downloads go through `fetch` + `res.ok` + `Content-Disposition` + `Blob` with `Cache-Control: no-store`. Supports light-paper `@media print` PDF export (2-rAF trigger), native `.docx` (including pipe tables), LaTeX (conditional `\usepackage{svg}`), Typst, `.councilpack`, 7 CSL styles, `.bib`/`.ris`/`.csl.json`, and SHA-256 `proof-bundle.html`.

---

## 6. Security Boundaries

See [SECURITY.md](../SECURITY.md) for loopback-default binding, optional timing-safe Bearer authentication, One-Switch Air-Gap Mode, AES-256-GCM key storage, and DNS-resolved SSRF protection.
