# Council Roadmap

## Shipped

### Core Studio & Epistemic Pipeline (`v0.3.0`)
- **Epistemic Trust & Hardening:** Full-manuscript NLI citation auditing (zero rubber-stamped `'verified'` fallbacks), Tier 1–4 gating, Crossref Crossmark & OpenAlex retraction detection, `MAX_TOKENS` continuation guards, loopback-default `127.0.0.1` binding, optional Bearer auth, AES-256-GCM key vault, and DNS-resolved SSRF protection.
- **Universal Providers & Local Global Library:** 10-provider LLM router (including zero-key Ollama & LM Studio), Cost Ledger with hard USD budget caps, SQLite WAL + FTS5 + Float32 vector Global Library (`node:sqlite`), local PDF bbox parser (`pdfjs-dist`), Zotero/DOI/arXiv/PMID/BibTeX/RIS/OA importers, and Universal Document Reader.
- **Scholarly Synthesis & Muscle-Memory UX:** Full-text Evidence Extraction Matrix, PRISMA 2020 screening, multi-model STORM Peer-Review Roundtable, SQLite revision history (`revisions.db`), 6 inline Writing Copilot actions, 7 CSL styles, tabbed studio (`WorkspaceTabBar`, `⌘K`, `Ctrl+V` paste, Report Selection → Ask AI), and 7 lazy-loaded visual engines.

### Performance, Studio Craft & Ecosystem (`Unreleased` on `main`)
- **Multi-Layer Cache & Token Efficiency:** Unified L1/L2 TTL + SWR + negative cache (`unifiedCache.ts`, `fastCache.ts`), LLM response cache, provider-native prompt prefix caching, Cascading Model Router (with `thinkingLevel` escalation), RRF + MMR Token-Budget Context Packer, provider circuit breakers, and live cache-savings telemetry.
- **Strict Edit-Report Routing & Archival Vernier TOC:** Dedicated `Edit Report` & section visual/graph routing with prompt-to-heading matching and Zod visual-spec repair; nested H1–H4 Archival Vernier TOC with live ProseMirror anchors, `IntersectionObserver` scroll-spy, reading progress gauge, topic filter, and Markdown source-mode jump.
- **Verified Exports & Print/PDF:** Unified `downloadHelper.ts` across all studio, matrix, visual, and PDF annotation exports; light-paper `@media print` PDF layout; `.councilpack` portable archives; pipe-table `.docx` parsing; conditional LaTeX `\usepackage{svg}`.
- **Phase 3 Ecosystem & Verification:** Local **MCP Server** (`npm run mcp`), **One-Switch Air-Gap Privacy Mode** (`airGapGuard.ts`), **Obsidian Vault / Overleaf Git / Zotero Two-Way Sync** (`server/sync/`), **Chrome Web Clipper** & **Microsoft Word Add-in** (`extensions/`), **Hybrid Claim Verifier**, **Statistical Forensics**, **Risk-of-Bias Appraisal**, **Active Learning PRISMA 2020**, resumable **Extraction Queue**, and **Delta SSE Buffering**.

---

## Up Next

- [ ] **Shareable `.council.yaml` Research Protocols:** Portable YAML templates (*Cochrane Systematic Review*, *Competitive Teardown*, *Investigative Due Diligence*, *PhD Literature Survey*) runnable directly from Home or Chat.
- [ ] **End-to-End Playwright Visual & Print Regression Suite:** Automated browser verification for Archival Vernier TOC scroll-spy, `Edit Report` visual generation, and `@media print` PDF pagination across all three themes.
- [ ] **Multi-Hop Citation Graph UI Polish:** Interactive 2–3 hop backward/forward snowballing filters and batch Library import actions over OpenAlex & Semantic Scholar.
- [ ] **Plugin & Extension Packaging:** One-command packaging for the Chrome Web Clipper and Microsoft Word Add-in manifests plus MCP client setup templates.
