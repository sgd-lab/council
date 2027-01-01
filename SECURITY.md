# Security Policy

## Local-First Trust Model
- **Loopback by Default:** Express binds to `127.0.0.1` (`HOST=127.0.0.1`) unless explicitly overridden.
- **Timing-Safe Bearer Authentication:** Whenever `COUNCIL_API_TOKEN` is set or `HOST` is bound beyond loopback (with an ephemeral 32-byte token generated automatically if unset), all `/api/*`, SSE (`/api/councils/:id/stream`), and WebSocket (`/ws/orchestration`, `/ws/speech`) connections enforce `crypto.timingSafeEqual` verification.
- **Fail-Closed HTTP MCP:** `POST /api/mcp` is disabled (`403`) by default; when enabled, it requires a valid `COUNCIL_MCP_TOKEN` or `COUNCIL_API_TOKEN` via SHA-256 + `crypto.timingSafeEqual` and fails closed (`401`) if unconfigured.

## Privacy, Air-Gap & PII Safeguards
- **One-Switch Air-Gap Mode (`server/airGapGuard.ts`, `server/privacySettings.ts`):** Persisted runtime lock (also activatable via `--air-gap` / `COUNCIL_AIR_GAP=1`) that blocks all outbound HTTP fetches outside loopback and an explicit RFC1918/ULA local allowlist.
- **Pre-Egress PII & Secret Scanner (`server/engine/piiScanner.ts`):** Inspects cloud LLM and embedding egress (`off | warn | redact | block`), skips local Ollama/LM Studio, preserves `[ev-N]`/`[cit-N]` tokens, and logs counts-only audit rows in `pii_audit_events` (`chats.db` v4) without storing raw PII or prompt prose.
- **Data Transparency & Wipe (`server/dataInventory.ts`):** Exports complete local data inventories (JSON/CSV) and provides atomic verified **Wipe Project** across workspace databases.

## Secret & Data-at-Rest Boundaries
- Provider credentials (10 LLM providers, 7 optional search providers, ElevenLabs speech) remain strictly server-side—via `.env` or encrypted at rest in `.council-workspaces/provider_keys.json` using **AES-256-GCM** (`server/providerKeyStore.ts`), with `.vault_key` created exclusively (`wx`, `0o600`) and vault writes persisted atomically (`0o600`).
- Full `VACUUM INTO` backups (`server/backupService.ts`) support optional **AES-256-GCM** passphrase encryption (`scrypt` key derivation) and enforce mandatory pre-restore safety snapshots; cached pages support encrypted storage (`server/encryptedPageStore.ts`, `0o600` file modes).
- Logs pass through secret-redacting `StructuredLogger` (`server/structuredLogger.ts`); step traces disable prompt capture by default (`debug.captureRedactedPrompts=false`, recording `promptSha256`).
- `.env*` and `.council-workspaces/` are gitignored; never commit API keys, local SQLite databases, or workspace directories.

## Network, Plugin, Archive & Rendering Safeguards
- **DNS-Resolved SSRF Protection (`server/ssrfGuard.ts`, `server/speech/urlGuard.ts`):** Outbound URL, citation, media, and speech fetches resolve DNS before connecting, restrict schemes to `http:`/`https:`, block loopback/link-local/RFC1918/cloud-metadata IPs, and inspect manual redirect hops.
- **Image Magic-Byte Validation & Export Hygiene:** Remote image/favicon proxies verify binary magic bytes; export routes emit `Cache-Control: no-store`; the Web Clipper router mounts with explicit payload limits and `X-Council-Token` checks.
- **Hardened MCP & Sandboxed Folder Plugins (`server/mcp/`, `server/pluginRegistry.ts`):** `StdioFrameDecoder` enforces a 16 MB frame cap before buffering, applies sliding-window rate/concurrency limits, and keeps `council_run_research` disabled unless opted in with a hard USD budget ceiling. Folder plugins are strictly declarative (`.strict()` Zod schema rejecting script/eval fields), symlink-confined via `fs.realpathSync`, and restricted to an explicit read/verify tool allowlist.
- **Zip-Slip, Zip-Bomb & Symlink Confinement (`server/fsAtomic.ts`, `server/zipArchive.ts`, `server/workspaceStore.ts`):** Shared `resolveSafeChildPath` resolves `fs.realpathSync` to reject symlink escapes and path traversal across workspaces, backups, and sync bridges; `server/zipArchive.ts` enforces extraction caps (`5000` entries, `256 MiB` per entry, `512 MiB` total).
- **Safe Rendering & Theme CSS Sanitization (`src/theme/themeCss.ts`, `src/features/visuals/schemas.ts`):** Tiptap manuscripts, Share-HTML exports (CSP-hardened), Markdown readers, custom theme CSS (blocking `@import` and remote `url()`/`image-set()` fetches), and all 3 lazy-loaded visual engines (`echarts`, `reactflow`, `markmap`) enforce strict URL allowlists and Zod validation with zero raw `dangerouslySetInnerHTML` injection.

## Reporting a Vulnerability
Please open a private security advisory on GitHub rather than posting exploit details in public issues.
