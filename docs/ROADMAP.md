# Council Roadmap

## Shipped

### Core Studio & Epistemic Pipeline (`v0.3.0`)
- **Universal Providers & Local Library:** 10-provider LLM router (including zero-key Ollama & LM Studio), Cost Ledger with hard USD caps, SQLite WAL + FTS5 + vector Global Library (`node:sqlite`), local PDF bounding-box parser (`pdfjs-dist`), DOCX/XLSX/Markdown/image ingestion, Zotero/DOI/arXiv/PMID/BibTeX/RIS/OA importers, and Universal Document Reader.
- **Epistemic Rigor & Synthesis:** Full-manuscript NLI auditing (zero silent `'verified'` fallbacks), Tier 1–4 gating, Crossref Crossmark & OpenAlex retraction detection, Evidence Extraction Matrix, PRISMA 2020 screening, multi-model STORM Roundtable, `revisions.db`, 6 Writing Copilot actions, 7 CSL styles, `.docx`/LaTeX/Typst/Proof Bundle exports, Archival Vernier TOC, and 3 lazy-loaded visual engines (`echarts`, `reactflow`+`elkjs`, `markmap`).

### Long-Lived Durable Chats & Deep Research (`v0.4.0`)
- **500+ Turn Architecture:** Authoritative `chats.db` SQLite WAL store with rollbackable migrations, 4-layer token-budgeted context assembly, verified hierarchical compaction (raw history preserved), FTS5 + vector hybrid recall, content-addressed artifact offloading (`.artifacts/<sha256>.blob`), non-destructive edit/retry branching, crash-resumable 5-stage checkpoints, throttled SQLite streaming durability, and 520-turn soak verification.

### 12-Workstream Hardening, Trust & Ecosystem (`v0.5.0`)
- **Evaluation, Observability & Reliability (WS1–WS4):** 8-case golden eval benchmark (`npm run eval`) + GitHub Actions CI (`.github/workflows/eval.yml`), redacted `run_step_traces` + stage `rerun-from` + Diagnostics UI, generalized circuit breakers + stream-stall watchdogs + fallback chains + Zod repair, and unified `fast | balanced | max_rigor` cost/quality routing with pre-run USD estimates.
- **Discovery, MCP, Privacy & Portability (WS5–WS8):** Multi-hop Citation Graph (`library.db` v2) with PageRank/clustering/alerts & discovery audit replay, hardened stdio & Bearer-HTTP MCP server (10 tools, 2 resources) + sandboxed declarative folder plugins, One-Switch Air-Gap Mode + pre-egress PII/secret scanner + Data Inventory + atomic Wipe Project, encrypted `VACUUM INTO` full backups, `.councilpack.json` / `.council-project.zip` import-export, and Obsidian/Overleaf/Zotero sync bridges.
- **Provenance, Collaboration, Reproducibility & Scale (WS9–WS12):** Sentence-level Claim Provenance & Reviewer Mode (`claim_reviews`), threaded report comments with 1-click Accept Suggestion + Myers revision diff + CSP Share-HTML, reproducible `.council.yaml` protocols + drift diff + RO-Crate, Int8 quantized vector cache (`library.db` v3) + SQL pagination + virtualization, WCAG 2.1 AA contrast, actionable errors, and onboarding.
- **Statistical Forensics, Risk of Bias & Extensions:** Deterministic GRIM / Statcheck / percentage forensics, 4 RoB templates (Cochrane RoB 2, ROBINS-I, NOS Cohort/Case-Control), Active Learning PRISMA 2020, resumable `extraction_queue.db`, Chrome MV3 Web Clipper, and Microsoft Word Add-in.

### Interactive Subagents, Voice Dictation, Scholarly Intelligence Suite & Performance Wave (`Unreleased` on `main`)
- **Event-Sourced Subagent Orchestrator & Custom Icon/Mascot System (PR #14):** Dedicated `orchestration.db` v1, batched 4-lane outbox, `/ws/orchestration` + 19 REST endpoints, `ByokProviderAdapter`, parent→child delegation, live side-thread steering, wave stops, hot model/provider switching with editorial handoff cards, fork/rollback, inline approval cards, relocated left-sidebar `Agents` tab, 6 bespoke subagent category mascots, custom Swiss-editorial icon library (`src/components/icons/`), and virtualized `SubagentsPanel` (`LegendList`) + `SideThreadPane`.
- **Scholarly & Editorial Intelligence Suite (`projects.db` v10 — 9 of 12 Planned Features + Foundation & Hardening):**
  - Multi-chapter Projects (`projectsDb.ts`), `FeatureRuntime` L1/L2 cache, lazy 10-panel Studio Feature Registry, and off-main-thread text-match worker.
  - **F1** Novelty Grid ("Has My Idea Already Been Done?"), **F2** Disagreement Analyzer ("Why Do These Studies Disagree?"), **F3** Term Drift ("Same Word, Different Meaning"), **F4** Full-Draft Citation Audit ("Audit My Own Draft"), **F5** Zero-LLM Quote & Borrowed-Wording Guard, **F6** Cross-Chapter Argument Coherence ("Does My Argument Hold Together?"), **F7** Word Supervisor Round Trip (`council-cite:` bookmarks + response letter), **F8** Local Writing Record & AI-Use Statement, and **F12** Click-Through Meta-Analysis Forest Plots (fixed & DerSimonian-Laird random effects).
  - Bundle splitting (`vite.config.ts`), feature cache diagnostics, sensitive audio backup embargo gate (`embargoExportGate.ts`), and `twelveFeaturesSoak.test.ts`.
- **Real-Time Voice Dictation & Modular Frontend:** 4 cloud STT providers (OpenAI, xAI, OpenRouter ZDR, ElevenLabs Scribe v3), browser PCM16 `AudioWorklet` streaming over `/ws/speech` + REST fallback, Zustand stores (`src/stores/`), `@base-ui/react` primitives, canonical `themePalette.ts` with OKLCH chip contrast solver, configurable typography (`appearanceFonts.ts`), personalized Home suggestions, and 6-tab Providers workspace.
- **11-PR Performance & Concurrency Hardening Wave (PRs #16–#26):** Disk-indexed append-only `TwoTierCache` L2, coalesced SSE deltas & shared snapshots, incremental delta `saveCouncilSessionToDb` + `chat_fts_map`, pre-indexed provenance & binary-search forensics lines, batched outbox & WS `permessage-deflate`, batched embeddings, PDF Find/citation subgraph/revisions index optimizations, Escape-key propagation guards, and session-switch race guards (137 test files, 796+ passing tests).

---

## Up Next

- [ ] **F9 — Viva Practice (Voice Examiner & Contradiction Detector):** Adversarial voice-driven examiner built on STORM personas + dictation that probes weak claims and flags live answers contradicting the manuscript or library sources.
- [ ] **F10 — Interviews as Sources, with Promises Attached:** Timestamped recording ingestion, offline Whisper transcription, and passage-level promise tagging (`on_record | background | off_record | anonymous`) wired end-to-end into the existing `embargoExportGate.ts` export/backup controls.
- [ ] **F11 — Chronology & People Board:** Structured timeline and entity/actor ledger linking dates, people, organizations, and documentary sources for historians, journalists, and long-form investigators.
- [ ] **Local Offline Speech-to-Text:** Optional local Whisper.cpp / WebGPU / Ollama STT backend so voice dictation and Viva/Interview workflows run under Air-Gap mode with zero cloud egress.
- [ ] **Packaged Extension Releases:** One-command build & signed manifest packaging for the Chrome Web Clipper (MV3) and Microsoft Word Add-in.
- [ ] **Automated Playwright Visual & Print CI:** Headless browser regression checks for Vernier TOC scroll-spy, visual engines, subagent panes, and `@media print` pagination across Light, Sepia, and Dark themes.
- [ ] **Expanded Academic & Domain Connectors:** Dedicated native connectors for Semantic Scholar, ClinicalTrials.gov, patents, and regulatory filings alongside OpenAlex/arXiv/PubMed/Crossref.
- [ ] **Zero-Config Local Embeddings Fallback:** Optional bundled in-process ONNX embedding fallback when neither Ollama nor a cloud embedding key is configured.
