# Council MCP Server & Plugin API

Council exposes a hardened **Model Context Protocol (MCP)** JSON-RPC 2.0 server (`2024-11-05` & `2025-03-26`) over **stdio** (`npm run mcp`) and an **optional Bearer-authenticated HTTP endpoint** (`POST /api/mcp`).

All session reads use Council's authoritative SQLite WAL database (`chats.db` v8) and local document library (`library.db` v4), keeping external clients synchronized with live runs and studio edits.

---

## Quick Start

```powershell
# Stdio MCP (default: read-only, Content-Length or NDJSON framing auto-detected)
npm run mcp

# Air-gapped offline stdio MCP pointing at an explicit workspace
node --import tsx server/mcp/stdioServer.ts --air-gap --workspace .council-workspaces

# Enable council_run_research with a strict $0.50 USD ceiling
node --import tsx server/mcp/stdioServer.ts --allow-research --max-budget-usd 0.50
```

### CLI Flags & Environment Variables

| Flag | Env Variable | Default | Purpose |
|---|---|---|---|
| `--air-gap` / `--airgap` | `COUNCIL_AIR_GAP=1` | persisted `privacy.airGapEnabled` (default `false`) | Blocks all non-loopback/non-allowlisted egress; forces extractive local RAG in `council_ask_library`. CLI/env always overrides persisted `false`. |
| `--workspace <path>` | — | `.council-workspaces` | Selects workspace directory containing `chats.db` and `library.db`. |
| `--framing <mode>` | — | auto | `content-length` or `ndjson` framing mode for stdio responses. |
| `--allow-research` / `--allow-write` | `COUNCIL_MCP_ALLOW_RESEARCH=1` | `false` (`mcp.allowResearch`) | Unlocks `council_run_research`. Disabled by default (read-only posture). |
| `--max-budget-usd <usd>` | `COUNCIL_MCP_MAX_BUDGET_USD` | `0.50` (`mcp.maxBudgetUsd`) | Hard upper ceiling enforced on `council_run_research.maxBudgetUsd`. |
| `--max-rpm <n>` | `COUNCIL_MCP_MAX_RPM` | `60` | Per-client sliding-window request limit per 60 s. |
| — | `COUNCIL_MCP_RESEARCH_MAX_RPM` | `6` | Per-client limit specifically for `council_run_research`. |
| `--max-concurrency <n>` | `COUNCIL_MCP_MAX_CONCURRENCY` | `8` | Maximum simultaneous in-flight tool calls. |
| `--max-frame-bytes <bytes>` | — | `16777216` (16 MB) | Hard max stdio/HTTP frame and buffer limit (rejects oversized frames with JSON-RPC `-32000` before `Buffer.concat`). |
| — | `COUNCIL_MCP_HTTP=1` / `COUNCIL_MCP_HTTP_ENABLED=1` | `false` (`mcp.httpEnabled`) | Enables `POST /api/mcp` on the Express server. |
| — | `COUNCIL_MCP_TOKEN` / `COUNCIL_API_TOKEN` | unset | **Required** Bearer token for `POST /api/mcp`. Server fails closed (`401`) if unset — never exposed unauthenticated. |

---

## Security Model

1. **O(N) Framing & Buffer DoS Cap:** `StdioFrameDecoder` uses incremental NDJSON newline scanning (O(N) total across chunks) with O(1)-bounded header checks (`maxHeaderBytes + 4`) and enforces a strict 16 MB frame limit and 16 KB header limit **before** calling `Buffer.concat`. Oversized `Content-Length` headers or NDJSON lines are dropped cleanly with JSON-RPC `-32000` (`ERR_MCP_FRAME_TOO_LARGE`) without crashing or leaking memory.
2. **Fail-Closed Timing-Safe HTTP Auth:** `POST /api/mcp` is disabled (`403`) by default. When enabled, it requires `Authorization: Bearer <token>` matching `COUNCIL_MCP_TOKEN` or `COUNCIL_API_TOKEN` via SHA-256 + `crypto.timingSafeEqual`.
3. **Rate Limiting & Concurrency Guard:** Per-client and per-tool sliding-window limits return JSON-RPC `-32029` (HTTP `429` with `Retry-After`) when exceeded.
4. **Air-Gap & Pre-Egress PII Guard:** `stdioServer.ts` invokes `applyPersistedPrivacyOnStartup()` before executing tools. Cloud calls honor `isAirGapEnabled()`, LAN allowlists, and `applyPreEgressPiiGuard()`. When PII blocking triggers, tools return `isError: true` with `code: "ERR_PII_BLOCKED"` and `fixHint` without retrying or falling back.
5. **Read-Only Default & Mandatory Budget Cap:** `council_run_research` fails with `-32003` (`ERR_MCP_RESEARCH_DISABLED`) unless explicitly opted in, and always requires `maxBudgetUsd > 0` capped by `COUNCIL_MCP_MAX_BUDGET_USD`.

---

## Client Configurations

### Claude Desktop

Add to `%APPDATA%\Claude\claude_desktop_config.json` (Windows) or `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS):

```json
{
  "mcpServers": {
    "council": {
      "command": "node",
      "args": ["--import", "tsx", "server/mcp/stdioServer.ts"],
      "cwd": "/absolute/path/to/council",
      "env": {
        "COUNCIL_AIR_GAP": "0"
      }
    }
  }
}
```

### Cursor

Add to `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "council": {
      "command": "node",
      "args": ["--import", "tsx", "server/mcp/stdioServer.ts"],
      "cwd": "/absolute/path/to/council",
      "env": {
        "COUNCIL_AIR_GAP": "0"
      }
    },
    "council-http": {
      "url": "http://127.0.0.1:3000/api/mcp",
      "headers": {
        "Authorization": "Bearer ${COUNCIL_MCP_TOKEN}"
      }
    }
  }
}
```

### Antigravity

Add to your Antigravity MCP config (`mcp_config.json`):

```json
{
  "mcpServers": {
    "council": {
      "command": "node",
      "args": ["--import", "tsx", "server/mcp/stdioServer.ts"],
      "cwd": "/absolute/path/to/council",
      "env": {
        "COUNCIL_AIR_GAP": "0"
      }
    }
  }
}
```

*(Append `"--air-gap"` to `args` for strictly offline mode, or `"--allow-research", "--max-budget-usd", "0.50"` to opt into research launches.)*

---

## Registered Tools (10)

### 1. `council_search_library`
Hybrid BM25 + vector + reranked search over `library.db`.
```json
{
  "type": "object",
  "properties": {
    "query": { "type": "string" },
    "topK": { "type": "integer", "minimum": 1, "maximum": 30 },
    "councilId": { "type": "string" },
    "collectionId": { "type": "string" },
    "tag": { "type": "string" },
    "scopedDocIds": { "type": "array", "items": { "type": "string" } },
    "minScore": { "type": "number" },
    "rerank": { "type": "boolean" }
  },
  "required": ["query"],
  "additionalProperties": false
}
```

### 2. `council_ask_library`
Grounded Q&A over `library.db` returning `{ question, answer, groundingSummary, model, latencyMs, airGapActive, citations, excerpts, retrievedHits, packingTelemetry }`. Automatically uses local offline extractive synthesis when Air-Gap is active and applies `applyPreEgressPiiGuard` before any cloud synthesis.
```json
{
  "type": "object",
  "properties": {
    "question": { "type": "string" },
    "topK": { "type": "integer", "minimum": 1, "maximum": 30 },
    "councilId": { "type": "string" },
    "scopedDocIds": { "type": "array", "items": { "type": "string" } },
    "maxTokenBudget": { "type": "integer", "minimum": 500, "maximum": 24000 }
  },
  "required": ["question"],
  "additionalProperties": false
}
```

### 3. `council_get_document`
Fetch document metadata, pages, chunks, tables, and persistent PDF annotations.
```json
{
  "type": "object",
  "properties": {
    "docId": { "type": "string" },
    "councilId": { "type": "string" },
    "includePages": { "type": "boolean" },
    "includeChunks": { "type": "boolean" },
    "includeAnnotations": { "type": "boolean" }
  },
  "required": ["docId"],
  "additionalProperties": false
}
```

### 4. `council_list_annotations`
Export highlights/margin notes as `json`, `markdown`, or `zotero`.
```json
{
  "type": "object",
  "properties": {
    "docId": { "type": "string" },
    "format": { "type": "string", "enum": ["json", "markdown", "zotero"] }
  },
  "required": ["docId"],
  "additionalProperties": false
}
```

### 5. `council_get_matrix`
Read evidence extraction matrices and PRISMA 2020 screening counts from `chats.db`.
```json
{
  "type": "object",
  "properties": {
    "sessionId": { "type": "string" },
    "verifiedOnly": { "type": "boolean" }
  },
  "required": ["sessionId"],
  "additionalProperties": false
}
```

### 6. `council_get_report`
Return report markdown, sections, `citationSummary` counts (`supported`, `contradicted`, `unsupported`, `uncited`, `retracted`, `unaudited`), `truncated`/`truncationWarning`, and provenance metadata from `chats.db`.
```json
{
  "type": "object",
  "properties": {
    "sessionId": { "type": "string" },
    "includeMarkdown": { "type": "boolean" },
    "includeSections": { "type": "boolean" },
    "includeCitations": { "type": "boolean" }
  },
  "required": ["sessionId"],
  "additionalProperties": false
}
```

### 7. `council_verify_claim`
Single-claim verification helper returning `{ claim, verdict, granularVerdict, confidence, verificationPath, supportingPassages, contradictingPassages, evidenceIds, usedModel, checks }`.
```json
{
  "type": "object",
  "properties": {
    "claim": { "type": "string" },
    "sessionId": { "type": "string" },
    "evidence": { "type": "array", "items": { "type": "object" } },
    "blockTier4Sources": { "type": "boolean" },
    "enableLocalFastPath": { "type": "boolean" },
    "model": { "type": "string" }
  },
  "required": ["claim"],
  "additionalProperties": false
}
```

### 8. `council_verify_claims`
Batch 3-stage NLI claim and uncited-assertion verification over Markdown text.
```json
{
  "type": "object",
  "properties": {
    "markdown": { "type": "string" },
    "sessionId": { "type": "string" },
    "evidence": { "type": "array", "items": { "type": "object" } },
    "includeUncited": { "type": "boolean" },
    "blockTier4Sources": { "type": "boolean" },
    "enableLocalFastPath": { "type": "boolean" },
    "model": { "type": "string" }
  },
  "required": ["markdown"],
  "additionalProperties": false
}
```

### 9. `council_run_forensics`
Deterministic GRIM, Statcheck (`t`, `F`, `chi2`, `r`, `z` p-values), and percentage consistency checks.
```json
{
  "type": "object",
  "properties": {
    "markdown": { "type": "string" },
    "sessionId": { "type": "string" },
    "alpha": { "type": "number" },
    "grimItems": { "type": "integer", "minimum": 1 },
    "grimTolerance": { "type": "number" },
    "pValueTolerance": { "type": "number" },
    "percentageTolerance": { "type": "number" }
  },
  "additionalProperties": false
}
```

### 10. `council_run_research` *(gated write)*
Starts a research run via `startChatResearchCouncil`, enforcing the configured budget cap and returning `{ sessionId, runId, status, title, maxBudgetUsd, researchMode, model }`. Requires `--allow-research` / `COUNCIL_MCP_ALLOW_RESEARCH=1` / `mcp.allowResearch=true`.
```json
{
  "type": "object",
  "properties": {
    "prompt": { "type": "string" },
    "maxBudgetUsd": { "type": "number", "exclusiveMinimum": 0 },
    "model": { "type": "string" },
    "researchMode": { "type": "string", "enum": ["fast", "deep"] },
    "thinkingLevel": { "type": "string", "enum": ["MINIMAL", "LOW", "MEDIUM", "HIGH"] },
    "providerMode": { "type": "string", "enum": ["auto", "free_only", "paid_allowed", "local_only", "search_mesh_only"] },
    "scopedDocIds": { "type": "array", "items": { "type": "string" } },
    "chatMode": { "type": "string", "enum": ["auto", "research", "chat"] }
  },
  "required": ["prompt", "maxBudgetUsd"],
  "additionalProperties": false
}
```

---

## Resources (2)

- `council://library/documents` — read-only JSON index of all `library.db` documents.
- `council://councils/sessions` — read-only JSON list of all Council research sessions from `chats.db`.

---

## Error Codes

| Code | Meaning |
|---|---|
| `-32700` | Parse error (invalid JSON) |
| `-32600` | Invalid JSON-RPC request |
| `-32601` | Method not found |
| `-32602` | Invalid params (missing/bad fields or `maxBudgetUsd` above ceiling) |
| `-32000` | `ERR_MCP_FRAME_TOO_LARGE` — frame/buffer exceeds `maxFrameBytes` (HTTP `413`) |
| `-32003` | Forbidden: HTTP MCP disabled (`403`), missing/invalid Bearer token (`401`), or `council_run_research` disabled in read-only mode |
| `-32029` | Rate limit / concurrency cap exceeded (HTTP `429` with `Retry-After`) |

---

## Sandboxed Folder Plugins

Place declarative research skill bundles under `.council-workspaces/plugins/<slug>/skill.json` (plus optional `prompt.md`):

```json
{
  "id": "plugin-clinical-bias",
  "slug": "clinical-bias",
  "version": "1.0.0",
  "title": "Clinical Bias Audit",
  "description": "Evaluates randomization, blinding, and attrition bias across included trials.",
  "category": "verification",
  "promptFile": "prompt.md",
  "allowedTools": ["search_library", "verify_claim", "get_matrix"],
  "recommendedMode": "deep"
}
```

Security invariants:
- Strictly declarative (`skill.json` + `.md`/`.txt` prompt file) — `.strict()` schema rejects `script`, `command`, `eval`, or unknown fields.
- Path confinement via `resolveSafeChildPath` + `fs.realpathSync` rejects `..` traversal and symlinks escaping the plugin folder.
- `allowedTools` is limited to the explicit read/verification allowlist (`search_library`, `recall`, `read_artifact`, `verify_claim`, `citation_graph`, `list_annotations`, `run_forensics`, `get_matrix`, `get_report`).
- Invalid manifests surface cleanly in `GET /api/plugins` and Settings → Research Skills without crashing the server.
- Enable/disable toggles persist in `app_settings` (`plugins.enabled`, `plugins.enabledIds`).
