# Changelog

All notable changes to `/council` are documented in this file.

## [0.2.0] — 2026-12-05
### Added
- 3-theme Kestrel-compatible Swiss CSS token architecture (`light`, `sepia`, `dark`) in `src/index.css`.
- Declarative motion configuration (`src/design/motion.json` + `src/design/motion.ts`) with named curves (`arrive`, `exit`, `snap`, `squash`).
- Keyboard-first `⌘K` Command Palette (`src/components/CommandPalette.tsx`).
- Comprehensive project documentation (`README.md`, `CONTRIBUTING.md`, `SECURITY.md`, and `docs/*`).

## [0.1.0] — 2026-12-04
### Added
- Initial `/council` multi-agent research and writing orchestration workspace (Express + Vite 8 + React 19 + Tiptap v3).
- 5 unified workspace views (`Report`, `Vault`, `Overview`, `Board`, `Sources`), Chess Roster, and Knowledge Vault.
- Lazy-loaded 7-engine open-source visualization registry (`@xyflow/react` + `elkjs`, `markmap`, `echarts`, `mafs`, `function-plot`, `plotly.js-dist-min`, `@react-three/fiber`).
