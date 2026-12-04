# Declarative Motion Choreography (`src/design/motion.json`)

Generic one-size-fits-all CSS transitions make multi-agent interfaces feel mechanical. `/council` centralizes every easing curve, spring, and stagger constant inside `src/design/motion.json` and exposes typed helpers in `src/design/motion.ts`.

## Named Curves
- **`arrive`** (`[0.16, 1, 0.3, 1]`, `180ms`): Drawers docking, Command Palette entering, and panel swaps.
- **`exit`** (`[0.4, 0, 1, 1]`, `120ms`): Dismissing modals, notices, and overlays.
- **`snap`** (`[0.34, 1.56, 0.64, 1]`, `220ms`): Subtle overshoot reserved for high-signal confirmations (tab underline, `#seq` jump focus, claim verified `✓`).
- **`squash`** (volume-preserving `scaleX` / `scaleY`, `240ms`): Tactile micro-settle when chess pieces transition state.

## Accessibility & Determinism
- Wrap root views in `<MotionConfig reducedMotion="user">` and honor `@media (prefers-reduced-motion: reduce)`.
- Use deterministic index-based stagger (`staggerDelay(index)`, capped at `130ms`)—never `Math.random()` in render paths.
