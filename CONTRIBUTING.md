# Contributing to Council

Thank you for helping improve **Council**. We prioritize **epistemic rigor, high-signal craft, and well-tested changes** over commit volume.

## Prerequisites
- **Node.js 22+** (Node 24 recommended for built-in `node:sqlite`)
- Review [DESIGN.md](DESIGN.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before making UI or pipeline changes.

## Development Workflow
1. Check existing **Issues** (or open a new one) before starting large architectural work.
2. Branch off `main` using a descriptive name (`feat/...`, `fix/...`, `docs/...`).
3. Follow UI & engineering conventions:
   - Use semantic CSS tokens (`bg-desk`, `bg-paper`, `text-ink`, `border-hairline`, `text-accent`)—never hardcode light-mode hex values in components or charts.
   - Use `CustomSelect` instead of raw native `<select>` elements.
   - Never rubber-stamp failed verification/audit calls as `'verified'`—surface `'unaudited'` explicitly.
   - Preserve existing `data-testid` hooks and keyboard shortcuts.
4. Run the full verification suite locally before opening a Pull Request:
   ```bash
   npm run lint
   npm test
   npm run build
   ```
5. Open a clear Pull Request summarizing what changed, why, and the test results.
