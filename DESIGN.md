---
version: "DESIGN.md Pro — Council Edition 2.1"
name: "Council — Tactile Research Instrument"
description: "A kinetic, editorial-grade research studio where warm archival paper (or obsidian telemetry in dark mode), deep slate-navy ink, tactile spring physics, the Archival Vernier TOC, and the architectural Quorum Seal turn multi-agent research into an unmistakable, joyful instrument — zero early-2026 neon slop, zero late-2026 sterile wireframe slop."

colors:
  light:
    canvas: "#F4F2EC"
    surface: "#FCFBF8"
    surface-subtle: "#EAE6DC"
    surface-elevated: "#FFFFFF"
    ink: "#12171D"
    ink-secondary: "#3A434F"
    ink-muted: "#626C7A"
    ink-faint: "#8E96A3"
    hairline: "#DDD8CC"
    hairline-strong: "#C5BEB0"
    primary: "#12171D"
    on-primary: "#FCFBF8"
    accent: "#164E63"
    accent-bright: "#0E7490"
    accent-tint: "#E0F2F5"
    signal-active: "#C2410C"
    signal-done: "#15803D"
    signal-warn: "#B45309"
    signal-error: "#B91C1C"
  sepia:
    canvas: "#EFE9DC"
    surface: "#F8F4EA"
    surface-subtle: "#E3DAC8"
    surface-elevated: "#FCF9F2"
    ink: "#1E1915"
    ink-secondary: "#433A32"
    ink-muted: "#6C6156"
    ink-faint: "#968A7D"
    hairline: "#D7CCB8"
    hairline-strong: "#BEB098"
    primary: "#1E1915"
    on-primary: "#F8F4EA"
    accent: "#9A3412"
    accent-bright: "#C2410C"
    accent-tint: "#F9E7DD"
    signal-active: "#9A3412"
    signal-done: "#166534"
    signal-warn: "#A16207"
    signal-error: "#991B1B"
  dark:
    canvas: "#0C0E12"
    surface: "#131720"
    surface-subtle: "#1B212E"
    surface-elevated: "#202736"
    ink: "#EDEAE2"
    ink-secondary: "#BDC4D0"
    ink-muted: "#848F9F"
    ink-faint: "#576171"
    hairline: "#232A38"
    hairline-strong: "#353F52"
    primary: "#EDEAE2"
    on-primary: "#0C0E12"
    accent: "#38BDF8"
    accent-bright: "#7DD3FC"
    accent-tint: "#13293A"
    signal-active: "#FB923C"
    signal-done: "#4ADE80"
    signal-warn: "#FBBF24"
    signal-error: "#F87171"

typography:
  display-editorial:
    fontFamily: "Fraunces, Georgia, serif"
    fontSize: 32px
    fontWeight: 500
    lineHeight: 1.12
    letterSpacing: "-0.03em"
  heading-section:
    fontFamily: "Fraunces, Georgia, serif"
    fontSize: 22px
    fontWeight: 500
    lineHeight: 1.22
    letterSpacing: "-0.022em"
  heading-ui:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: 15px
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "-0.012em"
  body-ui:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: 13.5px
    fontWeight: 400
    lineHeight: 1.55
    letterSpacing: "0"
  body-manuscript:
    fontFamily: "Fraunces, Georgia, serif"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.72
    letterSpacing: "0"
  telemetry-mono:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: 11.5px
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "0.01em"
    fontVariantNumeric: "tabular-nums"

motion:
  spring-snappy: { type: "spring", stiffness: 520, damping: 34, mass: 0.8 }
  spring-tactile: { type: "spring", stiffness: 380, damping: 28, mass: 0.9 }
  spring-drawer: { type: "spring", stiffness: 320, damping: 32, mass: 1.0 }
  ease-editorial: [0.16, 1, 0.3, 1]
  stagger-fast: 0.032
  press-scale: 0.982
---

## Overview

`/council` is a **Tactile Research Instrument** — built to feel like a cross between a Swiss editorial desk, a precision flight deck, and a living chess board. Every screen has physical weight, warm surface tone, crisp typographic contrast, and immediate kinetic feedback.

It explicitly rejects **both** waves of 2026 AI UI slop:
1. **Early-2026 Neon Slop**: Purple/indigo gradients, glowing glassmorphism, floating orbs, `animate-pulse` everywhere, pill-badge confetti.
2. **Late-2026 Sterile Wireframe Slop**: Lifeless `#FFFFFF` on `#FAFAFA` boxes, flat static tabs with zero transition physics, lifeless empty states, generic shadcn tables with zero personality, zero delight, and zero visual rhythm.

## Colors

### Surface & Ink Philosophy
- Never use pure `#000000` ink on pure `#FFFFFF` backgrounds.
- **Light (`Alabaster Paper`)** pairs warm linen desk (`#F4F2EC`) with crisp paper sheets (`#FCFBF8`) and deep slate-navy ink (`#12171D`).
- **Sepia (`Archival Folio`)** shifts to warm bookstock (`#EFE9DC` / `#F8F4EA`) with burnt-umber ink (`#1E1915`) and terracotta accents (`#9A3412`).
- **Dark (`Obsidian Telemetry`)** uses calibrated obsidian (`#0C0E12`) and layered graphite panels (`#131720` / `#1B212E`) with warm bone ink (`#EDEAE2`) — never blue-black neon slop.
- **Print (`@media print`)** resets ancestor viewport clips and forces calibrated light-paper CSS variables so exported PDFs are crisp regardless of active screen theme.

### Accent Restraint
- **Primary Action**: Solid ink (`--c-btn-ink-bg`) with crisp top-edge inner highlight (`inset 0 1px 0 rgba(255,255,255,0.14)`).
- **Accent (`Deep Petrol / Sky` & `Signal Terracotta`)**: Reserved strictly for active focus rings, citation links `[04]`, Vernier active ticks, active agent pulses, and committed selection indicators. Never flood full backgrounds with saturated color.

## Typography

- **Editorial Voice (`Fraunces`)**: Report titles, view headers, manuscript prose, and reviewer thesis quotes. Uses `font-optical-sizing: auto` and `font-variation-settings: "SOFT" 25, "WONK" 0`.
- **Instrument Chrome (`Plus Jakarta Sans`)**: Navigation, buttons, labels, metadata, and dense tables.
- **Telemetry Voice (`JetBrains Mono`)**: Board `#seq` numbers, `@piece` handles, `#channel` slugs, citation ordinals `[04]`, TOC section counts, latency `ms`, rate pools, and keyboard hints (`⌘K`, `1`–`7`). Always enforce `tabular-nums`.

## Motion, Choreography & Interactive Craft

Every user action must have an immediate, physically grounded response using `motion/react` (strictly honoring `prefers-reduced-motion`):

1. **Shared-Element Tab Glide**: Switching views animates a single solid pill/underline using `layoutId` (`spring-snappy`).
2. **Archival Vernier Table of Contents**: Nested H1–H4 outline with a Vernier active tick, reading progress gauge, topic filter, word/citation pills, `IntersectionObserver` scroll-spy, and `.ink-sweep-highlight` section jumps.
3. **Living Chess Pieces**: Active pieces display a concentric radar ring and live mono ticker; hovering reveals a quick-action micro-bar (`Inspect`, `Wake`).
4. **Interactive Citation Popovers**: Hovering or focusing `[04]` opens a spring-animated floating Evidence Preview Card instead of forcing a blind jump.
5. **Board `#seq` Flash & Magnetic Mentions**: Clicking `#seq` glides to the message and plays a 900ms warm amber ink-sweep highlight without remounting the DOM node. Typing `@` opens a keyboard-navigable piece mention popover.
6. **Command Palette (`⌘K`)**: Instant fuzzy jump to any view, chess piece, channel, theme, or action with visible `<kbd>` shortcut keycaps.
7. **Animated Telemetry Counters**: Live numbers roll smoothly with spring physics (`tabular-nums`).

## Do's and Don'ts

### Do
- Use semantic CSS tokens (`var(--c-*)`) exclusively across components and all 7 visualization engines.
- Pair `Fraunces` editorial headings with `Plus Jakarta Sans` controls and `JetBrains Mono` telemetry.
- Keep heavy components wrapped in `React.memo` and pre-index lookups with `Map`/`Set` in `useMemo`.

### Don't
- Never use purple/indigo/pink gradients, neon glows, or `animate-pulse` skeleton blobs.
- Never ship flat, static tabs or hardcode light-mode hexes in components or charts.
- Never disable, remove, or mock any existing `/council` API endpoint, SSE stream, TipTap editor feature, or visualization engine.
