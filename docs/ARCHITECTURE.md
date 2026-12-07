# Council — Technical Architecture

Council is a local-first, full-stack TypeScript application (**Express + Vite 8 + React 19 + Tiptap v3 + Node 24 `node:sqlite`**) built around strict separation of concerns between retrieval, synthesis, epistemic verification, and archival publication.

---

## 1. System Topology

```text
Browser UI (React 19 + Vite 8 + Tiptap v3 + 7 Lazy Visual Engines)
       │  REST API + Server-Sent Events (/api/councils/:id/stream)
       ▼
Express Server (server.ts — 127.0.0.1 loopback default + optional Bearer auth)
  ├── Orchestration & Grounding
  │   ├── server/councilEngine.ts      Multi-agent loop, continuation guard, NLI audit
  │   ├── server/llmProviderClient.ts  10 LLM providers + provider-agnostic embeddings
  │   ├── server/researchMesh.ts       Web & academic search router + PDF/HTML deep read
  │   └── server/academicSearch.ts     OpenAlex, arXiv, PubMed, Crossref, Semantic Scholar
  ├── Epistemic Rigor & Scholarly Pipeline
  │   ├── server/epistemicEngine.ts    Tier 1–4 classification, retractions, full-manuscript NLI
  │   ├── server/scholarlyPipeline.ts  Full-text extraction matrix, PRISMA 2020, STORM roundtable
  │   ├── server/copilotService.ts     6 inline selection copilot actions with tracked diffs
  │   └── server/docxExporter.ts       Native .docx scholarly export
  └── Local-First Persistence (.council-workspaces/)
      ├── library.db (SQLite WAL)      Global collections, documents, pages, chunks, bboxes, FTS5
      ├── revisions.db (SQLite WAL)    Immutable manuscript snapshots & diffs
      ├── provider_keys.json           AES-256-GCM encrypted provider credentials
      └── <council-id>/                state.json, board.jsonl, evidence.json, view.json
```

---

## 2. Multi-Agent Chess-Table Orchestration

Council decouples retrieval, drafting, and auditing across distinct roles coordinated via an append-only `#seq`-ordered message board (`board.jsonl`):

| Role | Identifier | Boundary & Responsibility |
| :--- | :--- | :--- |
| **Chair (King)** | `coordinator` | Decomposes the brief into non-overlapping tracks, allocates models, governs sign-off. |
| **Strategist (Queen)** | `strategist` | Manages cross-section dependencies, shared terminology, and synthesis structure. |
| **Scout (Knight)** | `scout-*` | Runs parallel queries across the retrieval mesh and extracts verbatim grounded snippets. |
| **Author (Rook)** | `author-*` | Drafts isolated manuscript sections strictly from retrieved evidence records. |
| **Auditor (Bishop)** | `auditor-*` | Runs adversarial claim-level NLI audits and flags `unsupported` / `contradicted` claims without silently editing prose. |
| **Extractor (Pawn)** | `extractor-*` | Processes batch PDFs, tables, and matrix columns in parallel. |
| **Monitor (Sentinel)** | `monitor` | Detects stalled runs and emits targeted wakeups referencing exact `#seq` IDs. |
| **Narrator (Scribe)** | `narrator` | Maintains live `view.json` telemetry and attention queues. |

---

## 3. Epistemic Grounding & Citation Integrity

1. **No Silent Rubber-Stamping:** `runAdversarialCitationAudit()` never defaults failed/aborted LLM checks to `'verified'`—failures are surfaced explicitly as `'unaudited'`.
2. **Full-Manuscript NLI:** Chunked auditing covers 100% of manuscript claims with five statuses prioritized by severity (`contradicted > unsupported > partially_supported > unaudited > verified`) shared via [src/council/citationStatus.ts](../src/council/citationStatus.ts).
3. **Source Tiering & Retractions:** `server/epistemicEngine.ts` classifies every source into **Tiers 1–4**, enforces the optional **Block Tier-4** scholarly guard, checks **Crossref Crossmark** & **OpenAlex** for retractions, and classifies citation stance (`supporting`, `contrasting`, `mentioning`).
4. **Continuation Guard:** `server/llmProviderClient.ts` detects `MAX_TOKENS` / `length` truncation across providers and executes bounded continuation turns, flagging `report.truncated` if limits persist.

---

## 4. Universal LLM Router & Cost Ledger

- **10 Supported Providers:** `gemini`, `openai`, `anthropic` (native `/v1/messages`), `openrouter`, `ollama` (zero-key local + `/api/tags` discovery), `lmstudio`, `subq`, `coarena`, `crowllm`, and `custom` (OpenAI-compatible).
- **Cost & Budget Control (`server/costLedger.ts`):** Tracks per-call input/output tokens and USD spend, streams `session.usageSummary` over SSE, and throws `BudgetExceededError` immediately when a user-configured cap is reached.

---

## 5. Local SQLite Global Library (`server/libraryDb.ts`)

Uses Node's built-in `node:sqlite` (`DatabaseSync` with WAL mode):
- **Tables:** `collections`, `documents`, `document_collections`, `council_documents`, `document_pages`, `document_chunks` (including normalized PDF bounding boxes `[x, y, w, h]` and `Float32Array` embedding BLOBs), `chunks_fts` (FTS5 `porter unicode61`).
- **Parsers (`server/documentParser.ts`):** Local zero-key PDF extraction via `pdfjs-dist` with line-level bounding boxes, `mammoth` (DOCX), `xlsx` (spreadsheets), Markdown/CSV/JSON/text, image preview/OCR, and optional `DOCLING_API_URL` or vision OCR fallback for scanned pages.
- **Importers (`server/importers.ts`):** Local read-only `zotero.sqlite` sync (via safe temp copy), Zotero Web API v3, DOI/arXiv/PMID/URL resolution, BibTeX/RIS parsing, and Unpaywall / Europe PMC JATS XML full-text retrieval.

---

## 6. Visualization & Export Architecture

- **7 Lazy-Loaded Engines (`src/features/visuals/`):** `@xyflow/react` + `elkjs`, `echarts` (SVG + CSV export), `markmap`, `mafs`, `function-plot`, and opt-in `plotly.js-dist-min` / `three` (`@react-three/fiber`). All visual blocks validate against Zod schemas and carry numeric provenance (`data_bound` vs `illustrative_unverified`).
- **Scholarly Exports (`src/council/cslFormatter.ts`, `src/council/scholarlyExport.ts`, `server/docxExporter.ts`):** APA 7, IEEE, Nature, Chicago, MLA 9, Vancouver, Harvard; `.docx`, `.tex`, `.typ`, `.md`, `.bib`, `.ris`, `.csl.json`, and SHA-256 self-contained `proof-bundle.html`.

---

## 7. Security Boundaries

See [SECURITY.md](../SECURITY.md) for loopback-default binding, optional timing-safe Bearer authentication, AES-256-GCM key storage, and DNS-resolved SSRF protection.
