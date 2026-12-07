# Changelog

All notable changes to **Council** are documented in this file.

## [0.3.0] — 2026-12-07
### Added
- **Universal 10-Provider LLM Router & Cost Ledger:** Gemini, OpenAI, Anthropic (`/v1/messages`), OpenRouter, zero-key local Ollama & LM Studio, SubQ, Coarena, CrowLLM, and custom OpenAI-compatible endpoints with per-call token/USD tracking and hard budget caps.
- **Local SQLite Global Library & Universal Reader:** Node `node:sqlite` WAL + FTS5 + Float32 vector index, local PDF bounding-box parsing (`pdfjs-dist`), DOCX/XLSX/Markdown/image ingestion, Zotero sync (`zotero.sqlite` + Web API v3), DOI/arXiv/PMID/BibTeX/RIS/Unpaywall/Europe PMC importers, amber bbox PDF reader, full formatted Markdown reader (`Formatted | Raw | Chunks` + Find + select-to-ask), and native image preview.
- **Epistemic Rigor & Full-Manuscript NLI Auditor:** Tier 1–4 source classification + Block Tier-4 guard, Crossref Crossmark & OpenAlex retraction detection, Support/Contrast/Mention citation stance, chunked 100% manuscript claim auditing, and `MAX_TOKENS` continuation guards.
- **Scholarly Synthesis & Publication Exports:** Full-text Evidence Extraction Matrix + PRISMA 2020 screening + human-verified cell locks; closed-loop multi-model STORM Peer-Review Roundtable; SQLite immutable revision history (`revisions.db`); 6 inline Writing Copilot actions; 7 CSL styles + native `.docx`, LaTeX, Typst, `.ris`, `.csl.json`, and SHA-256 offline Proof Bundle exports.
- **Muscle-Memory Studio UX & Brand Identity:** Browser-grade tabbed workspace (pinning, context menu, `Alt+1–9`, `Ctrl+Shift+T`), collapsible Left Navigation Rail, full-parity Home Launchpad, inline 5-item searchable Library Scope popover, `@` mentions, universal `Ctrl+V` paste (screenshots, PDFs, Markdown, long text), Notion-style Report Selection → Ask AI Excerpt Card, `⌘K` Everything Search, `?` shortcuts modal, floating Undo toasts, zero native `<select>` controls, and the **Quorum Seal** brand mark.
- **Security Hardening:** Loopback-default `127.0.0.1` binding + optional timing-safe Bearer auth, AES-256-GCM encrypted `provider_keys.json`, and DNS-resolved SSRF + redirect-hop protection.

## [0.2.0] — 2026-12-05
### Added
- 3-theme Swiss CSS token architecture (`light`, `sepia`, `dark`) in `src/index.css`.
- Declarative motion configuration (`src/design/motion.json` + `src/design/motion.ts`).
- Keyboard-first `⌘K` Command Palette (`src/components/CommandPalette.tsx`).

## [0.1.0] — 2026-12-04
### Added
- Initial multi-agent research and writing orchestration workspace (Express + Vite 8 + React 19 + Tiptap v3).
- Lazy-loaded 7-engine open-source visualization registry.
