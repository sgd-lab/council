---
version: "DESIGN.md Pro — Council Edition 2.3"
name: "Council — Tactile Research Instrument"
description: "A kinetic, editorial-grade research studio where warm archival paper (or obsidian telemetry in dark mode), calibrated WCAG 2.1 AA ink tokens, custom Swiss-editorial icons & subagent mascots, tactile spring physics, the Archival Vernier TOC, and the Quorum Seal turn multi-agent research into an unmistakable instrument."

colors:
  light:
    canvas: "#F4F2EC"
    surface: "#FCFBF8"
    surface-subtle: "#EAE6DC"
    surface-elevated: "#FFFFFF"
    ink: "#12171D"
    ink-secondary: "#3A434F"
    ink-muted: "#545D6B"
    ink-faint: "#636C7A"
    hairline: "#DDD8CC"
    hairline-strong: "#C5BEB0"
    primary: "#12171D"
    on-primary: "#FCFBF8"
    accent: "#164E63"
    accent-bright: "#0E7490"
    accent-tint: "#E0F2F5"
    signal-active: "#B93D0B"
    signal-done: "#147437"
    signal-warn: "#9A4607"
    signal-error: "#B91C1C"
  sepia:
    canvas: "#EFE9DC"
    surface: "#F8F4EA"
    surface-subtle: "#E3DAC8"
    surface-elevated: "#FCF9F2"
    ink: "#1E1915"
    ink-secondary: "#433A32"
    ink-muted: "#5B5147"
    ink-faint: "#6E6357"
    hairline: "#D7CCB8"
    hairline-strong: "#BEB098"
    primary: "#1E1915"
    on-primary: "#F8F4EA"
    accent: "#9A3412"
    accent-bright: "#C2410C"
    accent-tint: "#F9E7DD"
    signal-active: "#9A3412"
    signal-done: "#166534"
    signal-warn: "#895205"
    signal-error: "#991B1B"
  dark:
    canvas: "#0C0E12"
    surface: "#131720"
    surface-subtle: "#1B212E"
    surface-elevated: "#202736"
    ink: "#EDEAE2"
    ink-secondary: "#BDC4D0"
    ink-muted: "#8B96A6"
    ink-faint: "#7E899B"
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

`/council` is a **Tactile Research Instrument** — built to feel like a cross between a Swiss editorial desk, a precision flight deck, and a living chess board. Every screen pairs warm surface tones, WCAG 2.1 AA contrast, crisp typographic hierarchy, a bespoke Council icon & subagent mascot library (`src/components/icons/`), accessible `@base-ui/react` primitives (`src/components/ui/`), and immediate kinetic feedback.

## Custom Icon System & Subagent Mascots (`src/components/icons/`)

- **Swiss-Editorial Icon Library:** Custom geometric stroke icons replace generic stock icons across navigation, Settings, Usage & Budget, Research Skills, Studio panels, and toolbar actions, honoring semantic `currentColor` ink/accent tokens across all 3 themes.
- **6 Bespoke Subagent Category Mascots (`SubagentMascotIcons.tsx`):** Every orchestrated subagent category receives a distinct, readable mascot emblem—`Scout`, `Critique`, `Synthesis`, `Coordinator`, `Analyst`, and `Coder`—displayed consistently across the relocated left-sidebar `Agents` tab (`Sessions | Files | Agents`), `SubagentsPanel`, and `SideThreadPane`.
- **Editorial Context Handoff Divider:** Mid-thread model and provider switches render as a crisp editorial divider featuring `SwissMetroSplitIcon`, provider brand marks, and structured handoff metadata rather than a generic inline system banner.

## Runtime Theme & Typography Engine (`src/theme/`)

- **Canonical Token Source (`src/theme/themePalette.ts`):** Owns all 3 built-in palettes (`light` Alabaster Paper, `sepia` Archival Folio, `dark` Obsidian Telemetry), custom user-created themes, semantic CSS variable emission (`buildThemeCssVariables`), and an **OKLCH chip contrast solver** guaranteeing >=5:1 contrast across hues in light and dark appearances.
- **Sanitized Custom Theme CSS (`src/theme/themeCss.ts`):** Allows custom user CSS overrides while stripping `@import`, escaped `@import`, and remote `url()`/`image-set()`/`src()` fetches.
- **Configurable Typography (`src/theme/appearanceFonts.ts`):** Defaults to `Fraunces` (editorial), `Plus Jakarta Sans` (UI chrome), and `JetBrains Mono` (tabular telemetry), with runtime user overrides for sans/serif/code/composer stacks, font sizes (interface 12–18px, prompt 12–20px, code 11–18px), font availability probing, and antialiasing.
- **Print (`@media print`):** Resets ancestor viewport clips and forces calibrated light-paper CSS variables so exported PDFs stay crisp regardless of active screen theme.

## Colors & Accent Restraint

- Never use pure `#000000` ink on pure `#FFFFFF` backgrounds.
- **Primary Action:** Solid ink (`--c-btn-ink-bg`) with crisp top-edge inner highlight (`inset 0 1px 0 rgba(255,255,255,0.14)`).
- **Accent (`Deep Petrol / Sky` & `Signal Terracotta`):** Reserved for active focus rings, citation links `[04]`, Vernier active ticks, active agent indicators, and committed selections. Never flood full backgrounds with saturated color.
- All muted, faint, and warning tokens are verified by automated WCAG 2.1 AA contrast tests (`src/design/a11yAndQol.test.ts` and `src/theme/themeCss.test.ts`).

## Motion, Choreography & Interactive Craft

Every user action responds with physically grounded springs via `motion/react` wrapped in `<MotionConfig reducedMotion="user">`:

1. **Shared-Element Tab Glide:** Switching views animates a single active indicator using `layoutId` (`spring-snappy`).
2. **Archival Vernier Table of Contents:** Nested H1–H4 outline with active tick, reading progress gauge, topic filter, word/citation counts, `IntersectionObserver` scroll-spy, and `.ink-sweep-highlight` section jumps.
3. **Living Chess Pieces, Left-Sidebar Agents & Subagent Streams:** Active pieces and subagent rows show bespoke category mascots, crisp telemetry, elapsed timers, and inline steering/stop controls inside the left-sidebar `Agents` tab, virtualized `@legendapp/list` feeds (`SubagentsPanel.tsx`), and `SideThreadPane.tsx`.
4. **Interactive Citation Popovers, Claim Provenance & Inline Manuscript Guards:** Hovering or focusing `[04]` opens a floating Evidence Preview Card; clicking opens the "Why do you believe this?" `ClaimProvenanceDrawer`. Tiptap v3 inline decorations surface Term Drift (`TermDriftExtension`), Quote & Borrowed-Wording Guard (`QuoteGuardExtension`), and Writing Record (`WritingRecordExtension`) cues without visual clutter.
5. **Board `#seq` Flash & Magnetic Mentions:** Clicking `#seq` glides to the message with a 900ms warm amber ink-sweep highlight. Typing `@` or `/` opens keyboard-navigable document/folder/model/skill popovers.
6. **Command Palette (`⌘K`) & Customizable Shortcuts:** Fuzzy jump to any view, document, session, skill, studio panel, theme, or action with `<kbd>` keycaps (`src/design/keyboard.ts`, `src/lib/keybindings.ts`), with strict Escape-key propagation guards across stacked modals, drawers, and menus.

## Do's and Don'ts

### Do
- Use semantic CSS tokens (`var(--c-*)`, `bg-desk`, `bg-paper`, `text-ink`, `border-hairline`, `text-accent`) exclusively across components, custom icons, all 10 lazy Studio feature panels, and all 3 lazy-loaded visualization engines (`echarts`, `reactflow`, `markmap`).
- Build new controls from `src/components/ui/` (`@base-ui/react` primitives), `src/components/icons/`, `OptionSelect`, and `ModelPicker`.
- Keep heavy views wrapped in `React.memo`, virtualize long feeds (`@legendapp/list` / `useVirtualRows`), and pre-index lookups with `Map`/`Set` in `useMemo`.

### Don't
- Never use purple/indigo/pink gradients, neon glows, or `animate-pulse` skeleton blobs.
- Never hardcode light-mode hex values in components or charts.
- Never disable, remove, or mock any existing `/council` API endpoint, SSE/WS stream, Tiptap editor feature, or visualization engine.
