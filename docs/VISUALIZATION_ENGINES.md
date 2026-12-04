# Multi-Engine Visualization Guide (`src/features/visuals/`)

`/council` replaces static Mermaid flowcharts with a lightweight, 100% open-source, lazy-loaded 7-engine visualization registry so complex research findings render as interactive, publication-grade figures without bloating initial page load.

## Engine Selection Matrix

| Cognitive Structure | Engine | Loading Strategy | Best Research Use Cases |
| :--- | :--- | :--- | :--- |
| System / Causal / Process Graph | `@xyflow/react` + `elkjs` (Worker) | Lazy chunk | Architectures, causal loops, evidence dependency graphs |
| Hierarchy / Taxonomy | `markmap-lib` + `markmap-view` | Lazy chunk | Literature trees, thesis outlines, concept hierarchies |
| Quantitative Charts & Flows | `echarts` (tree-shaken `core`) | Lazy chunk | Time series, Sankey, Chord, Matrix, benchmark comparisons |
| Interactive 2D Math & Physics | `mafs` + `function-plot` | Lazy chunk | Vectors, calculus derivatives, polar/implicit curves |
| Scientific Statistical / 3D Plots | `plotly.js-dist-min` | Strictly deferred | Violins, 2D contours, ternary plots, 3D surfaces |
| Interactive 3D Spatial Models | `three` + `@react-three/fiber` + `drei` | Strictly deferred | 3D physics, electromagnetic waves, molecular structures |

## Anti-Noise Budget
- Never emit a visual when crisp prose or a compact table communicates the point faster.
- Every figure must render inside `<VisualErrorBoundary>` with a declarative conclusion title and grounded source caption.
