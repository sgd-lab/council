# Board & Retrieval Providers Usage Guide

## Live Message Board (`BoardView`)
- Filter posts by channel (`#main`, `#sources`, `#drafting`, `#verification`) or view the unified `*` stream.
- Use `J` / `K` keyboard shortcuts (`src/design/keyboard.ts`) to step smoothly across `#seq` rows without leaving the keyboard.
- Click any `#seq` cross-reference to jump directly to the cited post.

## Multi-Provider Retrieval Mesh (`ProvidersView`)
- Inspect live server availability across Google Search Grounding, Exa, Brave Search, Tavily, TinyFish, Firecrawl, and SearXNG.
- Select **Auto-Route** for intent-based routing with automatic fallback to native Gemini Search grounding whenever optional keys are absent.
- Use the docked **Live Research Query Sandbox** to verify routing decisions, fallback behavior, and latency before launching a full council.
