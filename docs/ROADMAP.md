# Council Roadmap

## Shipped (`v0.3.0`)

### Phase 0 — Epistemic Trust & Production Hardening
- Eliminated rubber-stamped `verified` audit fallbacks; chunked full-manuscript citation auditing and truncation continuation guards.
- Fixed Markdown/Tiptap round-trip edge cases, concurrent upload locks, delete-session races, and dirty-edit SSE protection.
- Loopback-first `127.0.0.1` binding, optional Bearer auth, AES-256-GCM encrypted key store, and DNS-resolved SSRF protection.

### Phase 1 — Universal Providers & Local Global Library
- 10-provider LLM router (including zero-key Ollama & LM Studio) with real-time per-call Cost Ledger & hard USD budget caps.
- Local SQLite WAL + FTS5 + vector Global Library (`node:sqlite`), local PDF bounding-box parser (`pdfjs-dist`), DOCX/XLSX/Markdown/image ingestion.
- Zotero sync (local `zotero.sqlite` + Web API v3), DOI/arXiv/PMID/BibTeX/RIS import, and Unpaywall / Europe PMC Open Access full-text retrieval.
- Interactive split-pane PDF Passage Viewer with amber bbox highlights and Universal Document Reader.

### Phase 2 — Epistemic Advantage & Publication Studio
- Tier 1–4 source classification + Block Tier-4 scholarly guard, Crossref Crossmark & OpenAlex retraction detection, and open Support/Contrast/Mention citation stance.
- Full-text per-paper RAG Evidence Extraction Matrix, custom AI columns, human-verified cell locks, and PRISMA 2020 screening.
- Multi-model STORM Peer-Review Roundtable with blind-spot scout dispatch and tracked inline diffs.
- SQLite immutable revision history (`revisions.db`) and 6 inline grounded Writing Copilot actions.
- 7 CSL citation styles + native `.docx`, LaTeX, Typst, `.ris`, `.csl.json`, and SHA-256 offline Proof Bundle exports.

### Muscle-Memory Studio UX & Brand Identity
- Browser-grade tabbed studio (`WorkspaceTabBar` with pinning, context menu, middle-click close, `Alt+1–9`, `Ctrl+Shift+T`), collapsible Left Navigation Rail, calm Home Launchpad, and full-page Settings.
- Inline 5-item searchable Library Scope popover inside Chat & Home, `@` file/folder mentions, universal `Ctrl+V` clipboard paste (images, PDFs, Markdown, long text), and Notion-style Report Selection → Ask AI Excerpt Card.
- Architectural **Quorum Seal** emblem aligned to `DESIGN.md` tokens across Light, Sepia, and Dark themes.

---

## Up Next (`v0.4.0` — Phase 3: Ecosystem & Open-Source Compounding)

- [ ] **Local MCP Server (`stdio` + SSE):** Expose Council's SQLite Global Library, Evidence Extraction Matrices, and Claim Auditor directly to Claude Desktop, Cursor, VS Code, and external agents via Model Context Protocol.
- [ ] **One-Switch Air-Gap Privacy Mode:** Hard runtime network policy blocking all non-loopback outbound fetches (local Ollama/LM Studio + local SQLite + local PDF/Office parsing only).
- [ ] **Interactive Multi-Hop Citation Graph Explorer:** 2–3 hop backward/forward snowballing over OpenAlex & Semantic Scholar rendered in `ReactFlow` + `ELK` with 1-click Library import.
- [ ] **Obsidian Vault Sync & Overleaf Bundle Bridge:** Bidirectional Markdown/YAML frontmatter/`[[wiki-link]]` vault sync and one-click Overleaf `.zip` bundles (`.tex`, `.bib`, SVG figures).
- [ ] **Shareable `.council.yaml` Research Protocols:** Portable YAML templates (*Cochrane Systematic Review*, *Competitive Teardown*, *Investigative Due Diligence*, *PhD Literature Survey*) runnable directly from Home or Chat.
