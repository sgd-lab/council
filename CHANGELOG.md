# Changelog

All notable changes to **Council** are documented in this file.

## [Unreleased] — 2026-12-17
### Added
- **Archival Vernier Interactive Table of Contents:** Added hierarchical H1–H4 outline parser (`src/council/reportToc.ts`), live ProseMirror anchor extension (`ReportHeadingExtension.ts`), and upgraded `StudioOutlineSidebar.tsx` with a Vernier active tick, reading progress gauge, topic filter, word/citation pills, `IntersectionObserver` scroll-spy, `.ink-sweep-highlight` section jumps, Markdown source-mode line jump, and mobile/Reading Mode drawer.
- **Unified Multi-Layer Cache & Cost-Savings Telemetry:** Added bounded L1/L2 TTL + SWR + negative caching (`server/engine/unifiedCache.ts`, `server/fastCache.ts`), deterministic LLM response caching (`llmResponseCache.ts`), provider-native prompt prefix caching (`promptPrefixCache.ts`), and live cache-savings tracking in `costLedger.ts`.
- **Cascading Model Routing & Token-Budget Context Packing:** Added `server/engine/cascadingRouter.ts` (with model-tier and same-model `thinkingLevel` escalation) and `server/engine/contextPacker.ts` (RRF + MMR packing with guaranteed table/rubric separator reservation).
- **SSE Delta Buffering & STORM Controls:** Added `server/engine/sseDiff.ts` event history buffering with delta replay and `stormStateMachine.ts` roundtable controls, plus idempotency keys and request abort handling for peer review.
- **Phase 3 Ecosystem & Verification:** Added local MCP stdio server (`server/mcp/`), One-Switch Air-Gap Mode (`airGapGuard.ts`), Obsidian / Overleaf / Zotero sync bridges (`server/sync/`), Chrome Web Clipper & Microsoft Word Add-in (`extensions/`), Hybrid Claim Verifier (`server/verification/`), Statistical Forensics (`statisticalForensics.ts`), Risk-of-Bias appraisal (`riskOfBias.ts`), Active Learning PRISMA 2020 screening (`activeLearningScreener.ts`), resumable Extraction Queue (`extractionQueue.ts`), and `.councilpack` portable archives (`councilPack.ts`).

### Fixed & Improved
- **Edit Report Toggle & Visual Generation Routing:** Enforced strict `Edit Report` mode routing across `chatIntentRouter.ts`, `councilEngine.ts`, and `reportUpdateHandler.ts` so report/section edits and visual/graph requests never fall back to full research; persisted `selectedChatMode` across edit/retry and workspace tab switches; added prompt-to-heading matching and automatic visual-spec repair with single strict retry.
- **Downloads, Exports & Print/PDF Pipeline:** Added `src/council/downloadHelper.ts` (`fetch` + `res.ok` + `Content-Disposition` + DOM-attached `<a>` + 30s revoke) across all studio, matrix, PDF annotation, and chart/diagram exports; overhauled `@media print` rules for light-theme multi-page PDF printing with 2-rAF trigger; added `GET`/`POST /api/councils/:id/export/councilpack` with `Cache-Control: no-store`, fixed pipe-table parsing in `docxExporter.ts`, and made LaTeX `\usepackage{svg}` conditional.
- **Backend & Frontend Stability / Leak Fixes:** Fixed HTTP-vs-SSE hydration race (`useSessionSubscription.ts`), draft session-switch race & timer leaks (`useStudioDraftState.ts`), workspace save/delete race & missing persisted settings (`workspaceStore.ts`), SSE buffer snapshot memory leak (`sseDiff.ts`), concurrent `runJob` race (`extractionQueue.ts`), `ReadStream` cleanup on disconnect (`libraryRoutes.ts`), early Clipper router mount & clean shutdown (`server.ts`), and RAG Vault `citationMap` budget leak / double RRF+MMR pass (`ragVault.ts`).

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
