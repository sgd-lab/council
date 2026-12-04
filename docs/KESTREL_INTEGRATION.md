# Project Kestrel Integration Contract

`/council` is designed to operate standalone today and mount cleanly into **Project Kestrel** (`sgd-lab/Kestrel`) with zero UI rewrite.

## Subsystem Integration Boundaries
- **Frontend Host:** Mounts under `frontend/src/features/council/` wrapped in Kestrel's fault-isolated `SectionBoundary.tsx`, invoked via `/council <brief>` in `ChatScreen.tsx`.
- **Theme Bridge:** Uses `[data-theme="light" | "sepia" | "dark"]` semantic tokens (`--c-desk`, `--c-paper`, `--c-ink`, `--c-hairline`, `--c-cobalt`) that align directly with Kestrel's 7-theme switcher.
- **Document Studio Export:** Compiles verified `sections/*.md` + unified `[1]` PDF and `[W1]` web citations into `ArtifactCanvasEditor.tsx` via `event: artifact_update`.
- **BYOK Vault & SSRF:** All provider keys resolve server-side from Kestrel's AES-256-GCM + HKDF-SHA256 vault, with outbound fetches gated by `url_policy.py`.
- **Resumable SSE:** Backed by Kestrel's zero-Redis `StreamHub` with monotonic `id: <event_seq>` and `Last-Event-ID` replay.
- **5-Tier K-CMS Memory:** L0 cache-stable role prompts, L1 pinned research preferences, L2 channel blackboard, L3 bi-temporal claim graph, and L4 archival of completed manuscripts.
