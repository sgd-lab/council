# Contributing to Council

We prioritize **epistemic rigor, clean modular architecture, and verified changes** over commit volume.

## Prerequisites
- **Node.js 22+** (Node 24 recommended for native `node:sqlite`)
- Read [docs/PLATFORM_SPEC.md](docs/PLATFORM_SPEC.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), and [DESIGN.md](DESIGN.md) before making UI or pipeline changes.

## Development Workflow
1. Check existing issues (or open one) before starting large architectural work.
2. Branch off `main` using a descriptive name (`feat/...`, `fix/...`, `docs/...`).
3. Follow UI & engineering conventions:
   - Use semantic CSS tokens from `src/theme/themePalette.ts` (`bg-desk`, `bg-paper`, `text-ink`, `border-hairline`, `text-accent`)—never hardcode light-mode hex values in components or charts.
   - Use `@base-ui/react` primitives (`src/components/ui/`), `OptionSelect`, and `ModelPicker` instead of raw native `<select>` elements.
   - Never rubber-stamp failed verification/audit calls as `'verified'`—surface `'unaudited'` explicitly.
   - Keep pure logic decoupled and unit-tested with `node:test` (`*.test.ts`), and preserve existing `data-testid` hooks and keyboard shortcuts.
4. Run the verification suite locally before opening a Pull Request:
   ```bash
   npm run lint
   npm test
   npm run eval
   npm run build
   ```
5. Open a concise Pull Request summarizing what changed, why, and verification results.
