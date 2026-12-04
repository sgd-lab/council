# Security Policy

## Secret & API Key Boundaries
- All provider credentials (`GEMINI_API_KEY`, `BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY`, `EXA_API_KEY`, `FIRECRAWL_API_KEY`, `TINYFISH_API_KEY`) must stay strictly server-side in environment variables (or Project Kestrel's AES-256-GCM vault).
- Never commit `.env` files, API keys, or session secrets to Git.

## Workspace & Network Safeguards
- **Path Confinement:** All workspace reads/writes under `.council-workspaces/` normalize and validate resolved paths to prevent directory traversal.
- **Outbound SSRF Protection:** URL extraction requests validate `http:` / `https:` schemes and reject loopback, link-local, and RFC1918 private network addresses.
- **Safe HTML / Markdown Rendering:** Report prose and visual specs are sanitized via DOMPurify and validated against strict Zod schemas (`src/features/visuals/schemas.ts`).

## Reporting a Vulnerability
Please open a private security advisory on GitHub or contact the maintainers directly rather than posting exploit details in public issues.
