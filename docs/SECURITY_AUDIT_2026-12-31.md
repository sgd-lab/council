# Council Security Audit & Hardening Report (2026-12-31)

**Scope**: End-to-end defensive security audit and bug hunt across `sgd-lab/council` (`main` @ `68c9fd2`, updated through PR #34 / `4051710` on 2027-01-01), covering CI/build pipelines, Express HTTP/WebSocket servers, LLM provider gateway & prompt boundaries, RAG/SQLite/document parsers, sync bridges, speech decoding, React/TypeScript frontend, and browser/Word extensions.

---

## 1. Remediations Shipped in This PR & Companion Patch

### Critical & High Severity Security Fixes
1. **CI Workflow Shell Injection (`EXT-BUILD-01`)** — `.github/workflows/eval.yml`
   - Moved `${{ inputs.model }}` and `${{ inputs.max_usd }}` out of inline `run:` interpolation into quoted step environment variables (`EVAL_MODEL`, `EVAL_MAX_USD`) in the job holding live provider API secrets. *(Apply locally from the companion patch since GitHub OAuth tokens without `workflow` scope cannot push `.github/workflows/*`.)*
2. **HTTP Security Headers, DNS Rebinding Guard & Error Redaction (`BE-CORE-01/02/06/14/15/18`)** — `server.ts`, `index.html`, `.gitignore`
   - Disabled `x-powered-by`, added `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, and production `Content-Security-Policy`.
   - Removed inline `onload` handler from Google Fonts `<link>` in `index.html` for strict CSP compatibility.
   - Added loopback `Host` header validation to block DNS-rebinding attacks against default localhost binds.
   - Fixed constant-time token comparison (`timingSafeTokenMatch`) via SHA-256 hashing before `crypto.timingSafeEqual` (eliminating token length timing leaks).
   - Sanitized `Content-Disposition` filenames, added `redactSecrets()` to the global `/api` error handler, and cleaned up multer temp files on upload error.
   - Hardened `.gitignore` with `*.db*`, `*.sqlite*`, `*.pem`, `*.key`.
3. **WebSocket Cross-Site Hijacking (CSWSH) & DoS Protection (`BE-ORCH-01/05/09`, `BE-EDGE-02`)** — `server/orchestration/wsServer.ts`, `server/speech/wsServer.ts`
   - Enforced `Origin` header validation on WebSocket `upgrade` requests against the request `Host` / loopback allowlist.
   - Upgraded `timingSafeTokenMatch` to SHA-256 constant-time digest comparison in both WS servers.
   - Added a per-connection `MAX_WS_SUBSCRIPTIONS = 64` cap on orchestration thread subscriptions.
4. **Untrusted Git Config RCE & LaTeX/BibTeX Sanitization (`BE-EDGE-01/08/19`)** — `server/sync/overleafGitBridge.ts`
   - Hardened `git status` and `git diff` invocations with `-c core.hooksPath=/dev/null -c core.fsmonitor=false -c diff.external= -c core.pager=cat`, `--no-ext-diff --no-textconv`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_ALLOW_PROTOCOL=''`, and a 15s timeout.
   - Sanitized BibTeX citekeys and stripped `..` path traversal segments from `\includegraphics` paths.
5. **FFmpeg Protocol Whitelist & WAV Resample DoS (`BE-EDGE-03/10`)** — `server/speech/audioDecode.ts`
   - Added `-protocol_whitelist file,pipe`, `path.resolve(filePath)` (prevents leading `-` argument injection), and a 60s timeout to `ffmpeg` decoding.
   - Bounded WAV `sampleRate` (`8000..192000`) and `numChannels` (`1..16`) before allocating resample buffers.
6. **Air-Gap Downgrade Prevention (`BE-SEC-02`)** — `server/airGapGuard.ts`, `server/privacySettings.ts`
   - Prevented runtime API calls from disabling air-gap mode when locked via CLI (`--air-gap`) or environment (`COUNCIL_AIR_GAP=1`).
7. **Embargoed / Off-Record Unencrypted Backup Scrubbing (`BE-SEC-03`)** — `server/embargoExportGate.ts`
   - Expanded `sanitizeProjectsDbSnapshotForUnencryptedBackup` to scrub `embargoed` and `do_not_publish` `interview_segments` and case-insensitive `[OFF_RECORD]` / `[OFF-RECORD]` / `[OFF RECORD]` / `[DO_NOT_PUBLISH]` / `[EMBARGOED]` markers in `library_notes`.
8. **Custom `baseUrl` SSRF & Stored API Key Exfiltration Guard (`BE-LLM-01`, `API-P1-04/05`)** — `server/llmProviderClient.ts`
   - Blocked cloud metadata endpoints (`169.254.169.254`, `169.254.170.2`, `metadata.google.internal`, etc.) and added `redirect: 'manual'` on probe/discovery fetches.
   - Refused sending stored provider API keys to caller-supplied `candidateBaseUrl` origins that differ from the configured/default provider origin unless the caller supplies an explicit key.
9. **Tier-Blocked/Retracted Evidence Filtering & Indirect Prompt Injection Boundary (`BE-LLM-02/03`)** — `server/engine/contextAssembler.ts`, `server/engine/pipeline/critiqueAndMatrixStage.ts`, `server/engine/promptPrefixCache.ts`
   - Filtered out `isRetracted || tierBlocked` evidence from context assembly and gap-fill prompts.
   - Added explicit untrusted-data security policy framing and escaped closing sentinel markers in cached prompt prefixes.
10. **Markmap SVG `<foreignObject>` XSS & Unvalidated `<a href>` Guards (`UI-EDITOR-01`, `UI-CHAT-01`)** — `src/features/visuals/schemas.ts`, `src/features/visuals/engines/MarkmapEngine.tsx`, `src/components/chat/LiveCouncilActivityDrawer.tsx`, `src/components/chat/TimelineWorkEntryRow.tsx`
    - Rejected raw HTML tags in `MarkmapVisualSpecSchema`, passed `trust: false` to KaTeX with HTML-escaped fallback, and sanitized rendered Markmap node HTML via an allowlist `DOMParser` sanitizer.
    - Guarded dynamic `<a href>` links with `isSafeExternalUrl` in chat drawers and timeline rows.
11. **Scholarly Export Injection & Proof Bundle Hardening (`FE-CORE-01/02/03/07`)** — `src/council/scholarlyExport.ts`
    - Hardened LaTeX `\href`/`\url` URI escaping (`\`, `%`, `#`, `{`, `}`), sanitized `\cite{...}` figure keys, and neutralized `\end{verbatim}` breakout sequences.
    - Escaped `<`, `>`, `&`, `\u2028`, `\u2029` in embedded JSON and added a CSP `<meta>` tag to `exportAuditProofBundleHtml`.
    - Tightened CSV formula-injection neutralization (exact numeric regex for negative numbers) here and in `server/dataInventory.ts`.
12. **Prototype Pollution & Auth Header Consistency (`FE-CORE-04/05`, `FE-LIB-02`)** — `src/council/sseDelta.ts`, `src/council/client.ts`, `src/lib/keybindings.ts`
    - Blocked `__proto__`, `constructor`, and `prototype` keys in `sseDelta.ts` (`deepClone` and `applyDeltaOp`).
    - Switched 5 raw `this.fetchImpl(...)` calls in `src/council/client.ts` to `this.authFetch(...)`.
    - Hardened `evaluateKeybindingWhen` with `Object.prototype.hasOwnProperty.call`.
13. **Cross-Session / Cross-Project Authorization & Route Hardening (`API-P1-06/07`, `API-P2-04/05`)** — `server/routes/clipperRoutes.ts`, `server/routes/wordAddinRoutes.ts`, `server/routes/noveltyRoutes.ts`, `server/routes/projectsRoutes.ts`
    - Restricted Web Clipper `url` schema to `http:`/`https:` and upgraded token comparison to SHA-256 constant-time matching.
    - Encoded DOI/arXiv IDs, validated `sourceUrl` schemes, and added `nosniff` on Word Add-in static assets.
    - Enforced session ownership on novelty contribution insertion and project membership on thesis chapter compilation.
14. **Web Clipper Extension Sender Isolation (`EXT-BUILD-02/03`)** — `extensions/web-clipper/chromeTypes.ts`, `background.ts`, `content.ts`
    - Verified `sender.id === chromeApi.runtime.id` and blocked content-script tabs (`sender.tab`) from invoking privileged `GET_CONFIG` / `SAVE_CONFIG` / `CHECK_HEALTH` handlers.

### Reliability, Data Integrity & Correctness Fixes
- **`server/providers/ByokProviderAdapter.ts`**: Replaced `this.threads.clear()` in `close()` with per-session thread tracking so closing one session never wipes other active sessions' thread state; redacted credentials/query strings from diagnostic `baseUrl` and expanded secret prefix redaction.
- **`server/structuredLogger.ts` & `server/engine/piiScanner.ts`**: Added `gsk_`, `hf_`, `r8_`, `xai-` and query-string secret redaction, `0o700`/`0o600` log file modes, and case-insensitive `Bearer` PII matching.
- **`server/costLedger.ts`**: Guarded token/cache-saving math with `Number.isFinite` so `NaN` usage cannot bypass budget caps.
- **`server/ragVault.ts` & `server/documentParser.ts`**: Enforced empty/max-size checks on `.html`/`.htm` fallback uploads, fixed bounding-box merge mutation order, and set `isEvalSupported: false` in `pdfjs.getDocument`.
- **`src/council/manuscriptPatch.ts` & `src/components/studio/useStudioDraftState.ts`**: Used callback replacements (`() => text`) in `String.prototype.replace` to prevent LaTeX `$$` / `$&` corruption.
- **`src/components/app/workspaceNavigation.ts`**: Wrapped `decodeURIComponent` in `try/catch` to prevent malformed hash crashes.
- **`src/components/chat/ComposerPromptEditorTiptap.tsx`**: Stopped paste event propagation so large pastes are not attached twice.
- **`src/theme/appearanceFonts.ts` & `src/stores/themeStore.ts`**: Hardened `quoteFontFamilyName` against CSS injection and fixed mismatched typography persistence keys (`code`, `composer`, `sizeInterface`, `sizePrompt`, `sizeCode`, `smoothing`, `separate`).
- **`src/components/meta/InteractiveForestPlot.tsx`**: Added `Number.isFinite` filtering and `Math.exp` exponent clamping (`[-20, 20]`).

---

### Follow-Up Hardening (`f017b48`, `57aa387`, PR #34, `4051710` — 2027-01-01)
- **Shared Symlink Confinement & Atomic Writes (`server/fsAtomic.ts`)**: `resolveSafeChildPath` verifies the nearest existing ancestor via `fs.realpathSync` to block symlink escapes, and `atomicWriteFileSyncWithRetry` is used across `workspaceStore.ts`, `providerKeyStore.ts`, `backupService.ts`, and `sync/obsidianVaultBridge.ts`.
- **Key Vault & Backup Hardening (`server/providerKeyStore.ts`, `server/encryptedPageStore.ts`, `server/backupService.ts`)**: Atomic `.vault_key` creation (`wx`, `0o600`), `0o600` modes on encrypted vaults/pages/temp files, and `scrypt` passphrase derivation for encrypted backups.
- **Git Init Hardening (`server/sync/overleafGitBridge.ts`)**: Extended `-c core.hooksPath=/dev/null -c core.fsmonitor=false`, `GIT_CONFIG_NOSYSTEM=1`, and `GIT_ALLOW_PROTOCOL=''` to `git init` invocations as well as `status`/`diff`.
- **Archive & Plugin Bounds (`server/zipArchive.ts`, `server/pluginRegistry.ts`)**: Enforced decompression limits (`5000` entries, `256 MiB`/entry, `512 MiB` total) and `lstatSync`/`realpathSync` symlink containment with `.strict()` manifest validation.
- **Report Concurrency Locks (`server/routes/phase2Routes.ts`)**: Wired `withSessionLock` around report-mutating handlers (resolving former backlog item #4).

---

## 2. Prioritized Follow-Up Backlog (Architectural / Breaking-Change Items)

1. **Upgrade or Replace `xlsx@0.18.5`** (`package.json`): Known prototype pollution (`CVE-2023-30533`) and ReDoS (`CVE-2024-22363`) advisories in SheetJS CE `0.18.5`. Migrate to `exceljs` or SheetJS CDN tarball (`>= 0.20.x`).
2. **Configurable Local Root Allowlist for Vault/Sync Bridges** (`server/routes/syncRoutes.ts`, `obsidianVaultBridge.ts`, `overleafGitBridge.ts`, `backupService.ts`): Introduce an operator-configured `COUNCIL_ALLOWED_SYNC_ROOTS` allowlist so remote-authenticated deployments cannot read/write arbitrary filesystem paths while preserving local desktop UX.
3. **DNS-Resolved IP Pinning in `ssrfGuard.ts`**: Pass a custom `undici` dispatcher/lookup hook that pins the validated IP address from `assertSafeFetchUrl` to eliminate DNS-rebinding TOCTOU windows on outbound fetches.
4. **UI/Composer Refactors**: Deduplicate `AppSidebarLayout` double-mount across mobile/desktop breakpoints and wire `MentionChips` / `PasteAttachments` cleanly into the chat submit payload.
