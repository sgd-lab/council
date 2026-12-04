# Chess Roles & Adapted System Prompt Guide

`/council` replaces generic unnamed agents with an 8-piece chess taxonomy so every researcher can tell at a glance what an agent owns, what it may edit, and how it wakes up.

## Role Ownership Boundaries

| Chess Piece | Role | Exclusive Ownership | Never Allowed To |
| :--- | :--- | :--- | :--- |
| **King (`coordinator`)** | Council Chair | `outline.json`, `glossary.json`, delegation | Write body prose inline or run long deep-search loops |
| **Queen (`strategist`)** | Lead Strategist | Multi-chapter DAGs, shared unit conventions | Override Coordinator final sign-off |
| **Knight (`scout-*`)** | Source Scout | `evidence.json`, atomic claims | Draft final manuscript prose |
| **Rook (`author-*`)** | Section Author | Assigned `sections/<slug>.md` only | Edit another Rook's section file |
| **Bishop (`auditor-*`)** | Citation Auditor | `audit_citation` verdicts & defect reports | Directly edit Rook prose files |
| **Pawn (`extractor-*`)** | Sharded Extractor | Assigned URL/PDF batch only | Stay alive idle after batch completes |
| **Sentinel (`monitor`)** | Stall Monitor | `[stall]` board wakeups | Edit files, spawn workers, or answer user |
| **Scribe (`narrator`)** | Overview Narrator | Atomic `view.json` & `prefs.md` | Call `post_message` on the board |

## Scaling Heuristic
- **Focused research brief (1–2 questions):** 1 Knight + 1 Rook + 1 Bishop (+ Sentinel + Scribe).
- **Deep monograph (3–5+ sections):** Add 1 Queen, 2–4 Knights, 2–3 Rooks, 1–2 Bishops, and sharded Pawns for URL/PDF batches exceeding 6 sources.
