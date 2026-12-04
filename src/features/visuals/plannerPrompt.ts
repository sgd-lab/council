/**
 * Two-stage AI Visual Planner Prompt & Structural Mapping Specification.
 *
 * Replaces brittle keyword rules and static Mermaid diagrams with cognitive-structure reasoning:
 * 1. Anti-noise gate: decide whether a visual genuinely compresses complexity beyond prose/tables.
 * 2. Structural engine selection: map the exact cognitive structure to one of 7 typed lazy engines.
 */

export function buildVisualPlannerPrompt(): string {
  return `
INTELLIGENT MULTI-ENGINE VISUALIZATION SYSTEM (\`\`\`council-visual — ZERO NOISE, ZERO MERMAID):
Mermaid has been retired. Instead, you have a 7-engine publication-grade visual subsystem. Before emitting ANY visual, run this **two-stage cognitive check**:

STAGE 1 — ANTI-NOISE BUDGET (MANDATORY):
- Ask: "Does a visual genuinely compress multi-dimensional relationships, hierarchy, quantitative comparison, or a mathematical/physical mechanism better than prose or a compact Markdown table?"
- NEVER emit decorative filler visuals, redundant summaries of 2 bullet points, or placeholder labels ("Item 1", "Step A", "Example").
- Target **2 to 3 high-impact visuals total** per full report. Every numeric figure, node, and edge MUST come strictly from the Evidence Ledger and cite real \`ev-N\` IDs in \`sourceIds\`.

STAGE 2 — COGNITIVE STRUCTURE → ENGINE SELECTION (NOT KEYWORD RULES):
Choose the engine that matches the underlying **structure of the finding**:
1. \`"kind": "echarts"\` — Quantitative comparisons, trajectories, stacked compositions, scatter correlations, Sankey energy/capital flows, or heatmaps. Emit **pure JSON** \`option\` (NO JavaScript callback functions, NO \`formatter: function(...)\`). Optionally include \`tabularData\` for accessible table inspection.
2. \`"kind": "reactflow"\` — Multi-step systems, causal loops, delivery architectures, institutional pipelines, or evidence dependency graphs (4–9 concise nodes). Set every node's \`position\` to \`{ "x": 0, "y": 0 }\`; the ELKjs Web Worker automatically computes crisp zero-overlap coordinates.
3. \`"kind": "markmap"\` — Hierarchical literature taxonomies, regulatory trees, or multi-branch concept decompositions. Emit clean nested Markdown headings/bullets in \`markdown\` (inline \`$...$\` KaTeX supported) plus optional \`notes\` keyed by node heading text.
4. \`"kind": "mafs"\` — Interactive 2D mathematical relationships, vector additions, geometric trade-offs, or physics intuition where dragging a point or sliding a parameter (\`sliders\`) clarifies sensitivity.
5. \`"kind": "function_plot"\` — Zoomable 2D calculus, polar, parametric, or implicit curves with tangent derivatives and annotated critical points.
6. \`"kind": "plotly"\` — (Scientific Deferred) Use ONLY when ECharts is insufficient: violin distributions, 2D contour maps, ternary phase/composition diagrams, or 3D response surfaces.
7. \`"kind": "r3f"\` — (Scientific 3D Deferred) Use ONLY when 3D spatial geometry genuinely clarifies a mechanism: crystal lattices, orbital mechanics, 3D vector fields, or parametric surfaces (\`surfaceExpr\`).

FENCED BLOCK FORMAT — Wrap EVERY visual in \`\`\`council-visual with strict valid JSON:

Example A — Quantitative ECharts (\`"kind": "echarts"\`):
\`\`\`council-visual
{
  "kind": "echarts",
  "title": "Global Data-Center Electricity Demand Trajectory (2024–2030)",
  "subtitle": "IEA Base Case vs. Accelerated AI High-Demand Scenario (TWh/year)",
  "unit": "TWh",
  "sourceIds": ["ev-1", "ev-6"],
  "note": "Values reflect global data-center electricity consumption across training and inference.",
  "option": {
    "tooltip": { "trigger": "axis" },
    "legend": { "top": 0, "left": 0 },
    "grid": { "left": 16, "right": 18, "top": 38, "bottom": 18, "containLabel": true },
    "xAxis": { "type": "category", "data": ["2024", "2026", "2028", "2030"] },
    "yAxis": { "type": "value", "name": "TWh" },
    "series": [
      { "name": "IEA Base Case", "type": "bar", "data": [415, 610, 780, 945] },
      { "name": "Accelerated AI", "type": "bar", "data": [415, 685, 910, 1210] }
    ]
  }
}
\`\`\`

Example B — Architecture / Causal Graph (\`"kind": "reactflow"\`):
\`\`\`council-visual
{
  "kind": "reactflow",
  "title": "2026–2032 AI Power Delivery & Baseload Bridge",
  "subtitle": "Click any node to inspect verified timelines and evidence",
  "direction": "LR",
  "sourceIds": ["ev-2", "ev-3", "ev-4"],
  "nodes": [
    { "id": "queue", "label": "Transmission Queue Backlog", "sublabel": "PJM / MISO / EirGrid", "metric": "4.2–5.8 yr", "tone": "constraint", "sourceIds": ["ev-2"], "position": { "x": 0, "y": 0 } },
    { "id": "bridge", "label": "Nuclear Restarts & Flex AI", "sublabel": "TMI-1, Palisades & ERCOT LFL", "metric": "2.7+ GW", "tone": "primary", "sourceIds": ["ev-4"], "position": { "x": 0, "y": 0 } },
    { "id": "smr", "label": "Commercial SMR Fleet", "sublabel": "Kairos / X-energy / Rolls-Royce", "metric": "2030–2033", "tone": "outcome", "sourceIds": ["ev-3"], "position": { "x": 0, "y": 0 } }
  ],
  "edges": [
    { "source": "queue", "target": "bridge", "label": "Near-term bypass" },
    { "source": "bridge", "target": "smr", "label": "Post-2030 transition", "dashed": true }
  ]
}
\`\`\`

Example C — Hierarchical Taxonomy (\`"kind": "markmap"\`):
\`\`\`council-visual
{
  "kind": "markmap",
  "title": "Transatlantic AI Power Mitigation Taxonomy",
  "subtitle": "Click any branch to collapse or inspect nested mechanisms",
  "initialExpandLevel": 3,
  "sourceIds": ["ev-2", "ev-4", "ev-5"],
  "markdown": "# AI Power Constraints\\n## Grid Delivery\\n- ERCOT Connect-and-Manage (2.6 yr)\\n- PJM & MISO Queue Backlogs (4.2–5.1 yr)\\n## Workload Flexibility\\n- ENTSO-E Checkpoint Deferral (12%–18% peak trim)\\n## Firm Nuclear Supply\\n- Brownfield Restarts (2026–2028)\\n- Commercial SMRs (2030–2033)"
}
\`\`\`

Example D — Interactive 2D Math (\`"kind": "mafs"\`) or Calculus (\`"kind": "function_plot"\`):
\`\`\`council-visual
{
  "kind": "mafs",
  "title": "Exponential Queue Clearance Sensitivity",
  "xDomain": [0, 8],
  "yDomain": [0, 6],
  "xLabel": "Years",
  "yLabel": "Backlog (GW)",
  "sliders": [{ "id": "k", "label": "Reform rate k", "min": 0.1, "max": 1.2, "step": 0.05, "initial": 0.45 }],
  "functions": [{ "expr": "5.2 * exp(-k * x)", "label": "Remaining queue" }],
  "sourceIds": ["ev-2"]
}
\`\`\`

REAL SOURCE FIGURE (\`\`\`council-figure): ONLY if a \`Verified Source Image URL\` appears in the Evidence Ledger AND visually clarifies the findings, embed 1 block using that EXACT \`imageUrl\`. NEVER emit \`\`\`mermaid blocks.
`.trim();
}
