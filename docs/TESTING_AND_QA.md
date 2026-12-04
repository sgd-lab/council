# Testing & Visual Quality Assurance Guide

## Automated Verification
Run typechecking, unit tests, and the production Vite bundle before opening any Pull Request:

```bash
npm run lint
npm run build
```

Core pure-logic unit tests live alongside their modules under `src/council/*.test.ts` and `src/features/visuals/visuals.test.ts` covering:
- Addressing & wakeup routing (`protocol.test.ts`)
- Orchestration graph invariants (`orchestrationGraph.test.ts`)
- Citation & markdown bridge parsing (`markdownBridge.test.ts`, `scholarlyExport.test.ts`)
- Visual spec Zod validation & safe math parsing (`visuals.test.ts`, `visualBlocks.test.ts`)

## 3-Round Visual QA Protocol (`SHIP / FIX`)
For UI changes, inspect all 5 views (`Report`, `Vault`, `Overview`, `Board`, `Sources`) across all 3 themes (`light`, `sepia`, `dark`) and both desktop (`1440×900`) and narrow split-pane widths:
1. **Round 1:** Implement token/motion updates first, then component layout refinements.
2. **Round 2:** Audit zero regressions, contrast (`≥ 12px` floor), zero overlaps/clipping, and zero console errors. Emit `SHIP` or `FIX [components]`.
3. **Round 3 (Hard Cap):** Patch only flagged items (tokens/motion first) and re-verify before merging.
