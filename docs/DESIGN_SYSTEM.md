# Swiss Research Lab Design System

`/council` follows a **Swiss Research Instrument** visual philosophy designed for long reading and auditing sessions without visual fatigue.

## Core Principles
1. **Single-Elevation Hairline Grid:** Flat architectural panes separated by `1px solid var(--c-hairline)` borders rather than nested cards-within-cards or heavy drop shadows.
2. **2+1 Typography Scale:**
   - Editorial titles & manuscript prose: `Fraunces` (serif) / `Plus Jakarta Sans` (UI sans).
   - Sequence IDs (`#seq`), timestamps, citations, and metrics: `JetBrains Mono` with `font-variant-numeric: tabular-nums`.
3. **Zero-Pill Metadata:** Keep status telemetry and metadata clean and unboxed, separated by `·` or `/`.
4. **Non-Color Redundant State Grammar:** Every agent state uses both a static geometric glyph and a monospace text label—never pulsing dots or color alone:
   - `◆ working` · `○ waiting` · `‖ stopped` · `△! stalled` · `× retired`

## Kestrel 3-Theme Token Matrix (`src/index.css`)
- **`light` (default):** `#F5F6F8` desk · `#FFFFFF` paper · `#111317` ink · `#1D4ED8` cobalt
- **`sepia`:** `#F2EFE7` desk · `#FAF8F3` paper · `#1C1917` ink · `#1D4ED8` cobalt
- **`dark`:** `#0B0F17` desk · `#101622` paper · `#E6ECF5` ink · `#3B82F6` cobalt

Always use semantic Tailwind classes (`bg-desk`, `bg-paper`, `bg-recessed`, `text-ink`, `text-ink-muted`, `border-hairline`) rather than hardcoded hex values.
