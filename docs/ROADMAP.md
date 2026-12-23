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

### Interactive Subagents, Voice Dictation & Modular Frontend (`Unreleased` on `main`)
- **Event-Sourced Subagent Orchestrator:** Dedicated `orchestration.db` v1, 4-lane outbox, `/ws/orchestration` + 19 REST endpoints, `ByokProviderAdapter`, parent→child delegation, live side-thread steering, wave stops, hot model/provider switching, fork/rollback, inline approval cards, virtualized `SubagentsPanel` (`LegendList`), and `SideThreadPane`.
- **Real-Time Voice Dictation:** 4 cloud STT providers (OpenAI, xAI, OpenRouter ZDR, ElevenLabs Scribe v3), browser PCM16 `AudioWorklet` streaming over `/ws/speech` + REST fallback, filler removal, custom vocabulary aliases, and LLM transcript cleanup.
- **Zustand Stores & Runtime Theme Engine:** Modular Zustand stores (`src/stores/`), `@base-ui/react` accessible primitives, canonical `themePalette.ts` with custom themes, sanitized custom CSS, OKLCH chip contrast solver, configurable typography (`appearanceFonts.ts`), and 6-tab Providers workspace.

---

## Up Next

- [ ] **Local Offline Speech-to-Text:** Optional local Whisper.cpp / WebGPU / Ollama STT backend so voice dictation works under Air-Gap mode with zero cloud egress.
- [ ] **Packaged Extension Releases:** One-command build & signed manifest packaging for the Chrome Web Clipper (MV3) and Microsoft Word Add-in.
- [ ] **Automated Playwright Visual & Print CI:** Headless browser regression checks for Vernier TOC scroll-spy, visual engines, subagent panes, and `@media print` pagination across Light, Sepia, and Dark themes.
- [ ] **Expanded Academic & Domain Connectors:** Dedicated native connectors for Semantic Scholar, ClinicalTrials.gov, patents, and regulatory filings alongside OpenAlex/arXiv/PubMed/Crossref.
- [ ] **Sandboxed Quantitative Analysis Runner:** Optional isolated Python/R script execution for reproducible meta-analysis forest plots and statistical re-computation directly from Extraction Matrices.
- [ ] **Zero-Config Local Embeddings Fallback:** Optional bundled in-process ONNX embedding fallback when neither Ollama nor a cloud embedding key is configured.
