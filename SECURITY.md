# Security Policy

## Local-First Trust Model
- **Loopback by Default:** Express binds to `127.0.0.1` (`HOST=127.0.0.1`) unless explicitly overridden.
- **Optional Bearer Authentication:** When `COUNCIL_API_TOKEN` is set (or `HOST` is exposed beyond loopback), all `/api/*` endpoints enforce timing-safe Bearer token verification (`crypto.timingSafeEqual`).

## Secret & API Key Boundaries
- Provider credentials (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, search keys, etc.) remain strictly server-side—either via `.env` or encrypted at rest in `.council-workspaces/provider_keys.json` using **AES-256-GCM** (`server/providerKeyStore.ts`).
- `.env*` and `.council-workspaces/` are gitignored; never commit API keys, local SQLite databases, or workspace directories.

## Network, File & Rendering Safeguards
- **DNS-Resolved SSRF Protection (`server/ssrfGuard.ts`):** All outbound URL/citation fetches resolve DNS prior to connection, validate `http:`/`https:` schemes, block loopback, link-local, RFC1918 private, and cloud metadata IPs, and inspect manual redirect hops.
- **Image Magic-Byte Validation:** Remote figure fetches verify actual binary headers before serving or embedding.
- **Workspace Path Confinement:** All workspace and Library file operations normalize and assert paths remain strictly inside `.council-workspaces/`.
- **Safe Rendering:** Tiptap manuscripts, Markdown readers, and all 7 visualization engines enforce strict URL allowlists and Zod schema validation (`src/features/visuals/schemas.ts`) with zero raw `dangerouslySetInnerHTML` injection.

## Reporting a Vulnerability
Please open a private security advisory on GitHub rather than posting exploit details in public issues.
