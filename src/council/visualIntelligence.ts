import type { EvidenceRecord, ResearchTopicBranch } from './types';
import type { ResearchMode } from './researchMode';
import {
  parseVisualArtifactSpec,
  VISUAL_KINDS,
  type EChartsVisualSpec,
  type VisualArtifactSpec,
  type VisualKind,
} from '../features/visuals/schemas';
import { normalizeSourceIds } from './visualPrimitives';

export interface VisualBlueprint {
  engine: VisualKind;
  chartSubtype?: string;
  purpose: string;
  suggestedTitle: string;
  recommendedSourceIds: string[];
  rationale: string;
}

const QUANT_METRIC_REGEX =
  /\b\d+(?:[.,]\d+)?\s*(?:%|TWh|GWh|MWh|GW|MW|kW|kWh|years?|yrs?|months?|billion|million|trillion|B\b|M\b|ms\b|s\b|USD|\$|€|£|kg|tons?|mt|nm|TOPS|FLOPS|GB|TB|rpm)/gi;
const YEAR_SERIES_REGEX = /\b20(?:1\d|2\d|3\d)\b/g;
const PROCESS_CAUSAL_REGEX =
  /\b(pipeline|architecture|bottleneck|queue|licensing|workflow|transition|pathway|mechanism|supply chain|grid|protocol|lifecycle|deployment|interconnection|stage|phase|bridge|causal)\b/i;
const TAXONOMY_REGEX =
  /\b(taxonomy|framework|comparison|across|landscape|categories|pillars|approaches|vendors|regions|strategies|mechanisms|regimes|ecosystem)\b/i;
const MATH_SENSITIVITY_REGEX =
  /\b(exponential|logarithmic|scaling law|sensitivity|elasticity|curve|derivative|equation|formula|decay|growth rate|threshold|optimization|pareto)\b/i;

function scoreEvidenceQuantDensity(ev: EvidenceRecord): {
  quantHits: number;
  distinctYears: number;
  hasProcessSignal: boolean;
} {
  const corpus = [ev.title, ev.rawSnippet, ev.fullTextExcerpt ?? '', ...ev.extractedFacts].join(' ');
  const quantMatches = corpus.match(QUANT_METRIC_REGEX) ?? [];
  const years = new Set(corpus.match(YEAR_SERIES_REGEX) ?? []);
  return {
    quantHits: quantMatches.length,
    distinctYears: years.size,
    hasProcessSignal: PROCESS_CAUSAL_REGEX.test(corpus),
  };
}

/**
 * Deterministically inspects retrieved evidence & research branches to recommend the
 * highest-value visual engine(s) and exact grounded source IDs before report synthesis.
 */
export function recommendVisualBlueprints(params: {
  prompt: string;
  branches: ResearchTopicBranch[];
  evidence: EvidenceRecord[];
  mode: ResearchMode;
}): VisualBlueprint[] {
  const { prompt, branches, evidence, mode } = params;
  const maxBlueprints = mode === 'fast' ? 2 : 3;
  if (evidence.length === 0) return [];

  const scored = evidence.map((ev) => ({
    ev,
    ...scoreEvidenceQuantDensity(ev),
  }));

  const quantRich = scored
    .filter((s) => s.quantHits >= 2)
    .sort((a, b) => b.quantHits - a.quantHits);
  const yearRich = scored
    .filter((s) => s.distinctYears >= 2 && s.quantHits >= 1)
    .sort((a, b) => b.distinctYears + b.quantHits - (a.distinctYears + a.quantHits));
  const processRich = scored.filter((s) => s.hasProcessSignal);

  const blueprints: VisualBlueprint[] = [];

  // 1. Primary Quantitative ECharts Visual (if evidence carries real multi-point numbers)
  if (quantRich.length >= 2) {
    const isTimeSeries = yearRich.length >= 2;
    const chosen = (isTimeSeries ? yearRich : quantRich).slice(0, 5);
    blueprints.push({
      engine: 'echarts',
      chartSubtype: isTimeSeries ? 'multi-series grouped bar or line trajectory' : 'horizontal comparative bar chart',
      purpose: isTimeSeries
        ? 'Plot verified multi-year trajectory or scenario comparison using exact figures from the ledger'
        : 'Compare observed quantitative benchmarks across regions, vendors, or technologies',
      suggestedTitle: isTimeSeries
        ? 'Observed & Projected Quantitative Trajectory'
        : 'Cross-Entity Quantitative Benchmark Comparison',
      recommendedSourceIds: chosen.map((c) => c.ev.id),
      rationale: `${quantRich.length} indexed sources contain verified quantitative figures (${isTimeSeries ? 'multi-year series detected' : 'cross-sectional metrics detected'}).`,
    });
  }

  // 2. Interactive Architecture / Causal System Graph (React Flow + ELKjs)
  if (
    blueprints.length < maxBlueprints &&
    (processRich.length >= 2 || PROCESS_CAUSAL_REGEX.test(prompt))
  ) {
    const chosen = (processRich.length > 0 ? processRich : scored).slice(0, 5);
    blueprints.push({
      engine: 'reactflow',
      chartSubtype: 'LR layered architecture / causal dependency graph (5–8 nodes)',
      purpose:
        'Map the causal constraints, interim mitigations, decision gates, and target outcomes with per-node metrics and evidence IDs',
      suggestedTitle: 'System Architecture, Bottlenecks & Delivery Pathway',
      recommendedSourceIds: chosen.map((c) => c.ev.id),
      rationale: 'Causal mechanisms, bottlenecks, or multi-stage pathways are central to the retrieved evidence.',
    });
  }

  // 3. Hierarchical Concept Map / Comparative Taxonomy (Markmap) OR Secondary ECharts / Math
  if (blueprints.length < maxBlueprints) {
    if (MATH_SENSITIVITY_REGEX.test(prompt) && mode === 'deep') {
      blueprints.push({
        engine: 'mafs',
        chartSubtype: 'interactive 2D parameterized sensitivity curve with slider',
        purpose: 'Let the reader manipulate key rate/elasticity parameters grounded in retrieved ranges',
        suggestedTitle: 'Interactive Parameter Sensitivity Model',
        recommendedSourceIds: evidence.slice(0, 3).map((e) => e.id),
        rationale: 'Prompt involves mathematical scaling or sensitivity dynamics.',
      });
    } else if (branches.length >= 2 || TAXONOMY_REGEX.test(prompt)) {
      const topIds = evidence.slice(0, 6).map((e) => e.id);
      blueprints.push({
        engine: 'markmap',
        chartSubtype: 'collapsible multi-branch concept taxonomy with inline metrics',
        purpose:
          'Synthesize all research tracks into an expandable hierarchical taxonomy with concise quantitative leaf nodes',
        suggestedTitle: 'Structured Research Taxonomy & Decision Landscape',
        recommendedSourceIds: topIds,
        rationale: `${branches.length} distinct research tracks benefit from a collapsible structural overview.`,
      });
    }
  }

  return blueprints.slice(0, maxBlueprints);
}

export function formatVisualBlueprintsForPrompt(blueprints: VisualBlueprint[]): string {
  if (blueprints.length === 0) return '';
  const lines = blueprints.map(
    (bp, idx) =>
      `${idx + 1}. Engine \`"${bp.engine}"\` (${bp.chartSubtype ?? bp.engine}) — ${bp.purpose}. Ground primarily in [${bp.recommendedSourceIds.join(', ')}].`,
  );
  return `RECOMMENDED DATA-DRIVEN VISUAL BLUEPRINTS (derived from your retrieved Evidence Ledger — follow these engine choices so every figure fits the exact data shape):\n${lines.join('\n')}`;
}

/**
 * Extracts tabular data from both vertical (xAxis category) and horizontal (yAxis category) ECharts options.
 */
export function extractEChartsTabularData(
  option: Record<string, unknown>,
): { columns: string[]; rows: Array<Array<string | number>> } | null {
  const getCategoryAxis = (axis: unknown): { data: string[]; name?: string } | null => {
    const raw = Array.isArray(axis) ? axis[0] : axis;
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    if (!Array.isArray(obj.data) || obj.data.length === 0) return null;
    return {
      data: obj.data.map((v) =>
        typeof v === 'object' && v !== null && 'value' in v
          ? String((v as { value?: unknown }).value ?? '')
          : String(v),
      ),
      name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : undefined,
    };
  };

  const catAxis = getCategoryAxis(option.xAxis) ?? getCategoryAxis(option.yAxis);
  const seriesList = Array.isArray(option.series)
    ? (option.series as Array<Record<string, unknown>>)
    : option.series && typeof option.series === 'object'
      ? [option.series as Record<string, unknown>]
      : [];

  if (!catAxis || seriesList.length === 0) return null;

  const usableSeries = seriesList.filter((s) => Array.isArray(s.data));
  if (usableSeries.length === 0) return null;

  const columns = [
    catAxis.name || 'Category',
    ...usableSeries.map((s, idx) => String(s.name ?? `Series ${idx + 1}`)),
  ].slice(0, 10);

  const limitedSeries = usableSeries.slice(0, columns.length - 1);
  const rows = catAxis.data.slice(0, 40).map((cat, rowIdx) => [
    cat,
    ...limitedSeries.map((s) => {
      const val = (s.data as unknown[])[rowIdx];
      if (typeof val === 'number' || typeof val === 'string') return val;
      if (val && typeof val === 'object' && 'value' in val) {
        const inner = (val as { value?: unknown }).value;
        if (typeof inner === 'number' || typeof inner === 'string') return inner;
      }
      return '—';
    }),
  ]);

  if (rows.length === 0) return null;
  return { columns, rows };
}

/**
 * Repairs common LLM JSON/schema glitches and enriches valid visuals (auto-populating
 * tabularData for ECharts, rescuing node-level sourceIds for React Flow, stripping dangling edges)
 * BEFORE the markdown sanitizer decides whether to drop a block.
 */
export function repairAndNormalizeVisualSpec(
  rawBody: string,
  validEvidenceIds: Set<string>,
): {
  spec: VisualArtifactSpec | null;
  repaired: boolean;
  error?: string;
} {
  // Fast path: already parses cleanly
  const direct = parseVisualArtifactSpec(rawBody);
  if (direct.spec) {
    return enrichVisualSpec(direct.spec, validEvidenceIds, false);
  }

  // Repair path: strip stray fences, trailing commas, smart quotes, normalize aliases
  const stripped = rawBody
    .replace(/^```(?:json|council-visual)?\s*\n?/i, '')
    .replace(/\n?```\s*$/i, '')
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/,\s*([}\]])/g, '$1')
    .trim();

  let parsedObj: unknown;
  try {
    parsedObj = JSON.parse(stripped);
  } catch (err) {
    return {
      spec: null,
      repaired: false,
      error: `Invalid JSON: ${err instanceof Error ? err.message : 'parse error'}`,
    };
  }

  if (!parsedObj || typeof parsedObj !== 'object' || Array.isArray(parsedObj)) {
    return { spec: null, repaired: false, error: 'Visual spec must be a JSON object' };
  }

  const obj: Record<string, unknown> = { ...(parsedObj as Record<string, unknown>) };

  // Normalize alias engine/type -> kind
  if (!obj.kind) {
    const alias = String(obj.engine ?? obj.type ?? '').toLowerCase().trim();
    if (VISUAL_KINDS.includes(alias as VisualKind)) {
      obj.kind = alias;
    } else if (alias === 'chart' || alias === 'bar' || alias === 'line' || alias === 'sankey') {
      obj.kind = 'echarts';
    } else if (alias === 'flow' || alias === 'flowchart' || alias === 'diagram' || alias === 'architecture') {
      obj.kind = 'reactflow';
    } else if (alias === 'mindmap' || alias === 'taxonomy' || alias === 'tree') {
      obj.kind = 'markmap';
    }
  }

  // Normalize sources -> sourceIds
  if (!obj.sourceIds && obj.sources) {
    obj.sourceIds = obj.sources;
  }

  // Normalize React Flow nodes/edges quirks
  if (obj.kind === 'reactflow') {
    if (Array.isArray(obj.nodes)) {
      const seen = new Set<string>();
      const cleanedNodes: Record<string, unknown>[] = [];
      for (const n of obj.nodes) {
        if (!n || typeof n !== 'object') continue;
        const node = { ...(n as Record<string, unknown>) };
        const id = String(node.id ?? '').trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        if (!node.position || typeof node.position !== 'object') {
          node.position = { x: 0, y: 0 };
        }
        if (!node.sourceIds && node.sources) {
          node.sourceIds = node.sources;
        }
        cleanedNodes.push(node);
      }
      obj.nodes = cleanedNodes;

      if (Array.isArray(obj.edges)) {
        obj.edges = obj.edges
          .map((e) => {
            if (!e || typeof e !== 'object') return null;
            const edge = { ...(e as Record<string, unknown>) };
            if (!edge.source && edge.from) edge.source = edge.from;
            if (!edge.target && edge.to) edge.target = edge.to;
            const s = String(edge.source ?? '').trim();
            const t = String(edge.target ?? '').trim();
            if (!s || !t || s === t || !seen.has(s) || !seen.has(t)) return null;
            return { ...edge, source: s, target: t };
          })
          .filter(Boolean);
      }
    }
  }

  // Normalize ECharts option quirks (strip function strings if any slipped in)
  if (obj.kind === 'echarts' && obj.option && typeof obj.option === 'object') {
    obj.option = stripUnsafeFunctionsFromObject(obj.option as Record<string, unknown>);
  }

  const verified = parseVisualArtifactSpec(obj);
  if (!verified.spec) {
    return { spec: null, repaired: false, error: verified.error };
  }

  return enrichVisualSpec(verified.spec, validEvidenceIds, true);
}

function stripUnsafeFunctionsFromObject(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(stripUnsafeFunctionsFromObject);
  if (!val || typeof val !== 'object') return val;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (
      typeof v === 'string' &&
      /(^\s*function\s*\(|=>\s*\{|<\s*script|javascript:)/i.test(v)
    ) {
      continue;
    }
    out[k] = stripUnsafeFunctionsFromObject(v);
  }
  return out;
}

function enrichVisualSpec(
  spec: VisualArtifactSpec,
  validEvidenceIds: Set<string>,
  repaired: boolean,
): { spec: VisualArtifactSpec | null; repaired: boolean; error?: string } {
  const isPureMathEngine =
    spec.kind === 'mafs' || spec.kind === 'function_plot' || spec.kind === 'r3f';

  // Rescue top-level sourceIds from React Flow child nodes if omitted
  let candidateSources = [...spec.sourceIds];
  if (spec.kind === 'reactflow') {
    for (const n of spec.nodes) {
      candidateSources.push(...n.sourceIds);
    }
  }
  candidateSources = normalizeSourceIds(candidateSources);

  const groundedTop =
    validEvidenceIds.size > 0
      ? candidateSources.filter((id) => validEvidenceIds.has(id))
      : candidateSources;

  if (validEvidenceIds.size > 0 && groundedTop.length === 0 && !isPureMathEngine) {
    return {
      spec: null,
      repaired,
      error: 'Visual block has no grounded evidence IDs from the Evidence Ledger',
    };
  }

  if (spec.kind === 'reactflow') {
    return {
      spec: {
        ...spec,
        sourceIds: groundedTop,
        nodes: spec.nodes.map((n) => ({
          ...n,
          sourceIds:
            validEvidenceIds.size > 0
              ? n.sourceIds.filter((id) => validEvidenceIds.has(id))
              : n.sourceIds,
        })),
      },
      repaired,
    };
  }

  if (spec.kind === 'echarts') {
    const autoTable = spec.tabularData ?? extractEChartsTabularData(spec.option) ?? undefined;
    const enriched: EChartsVisualSpec = {
      ...spec,
      sourceIds: groundedTop,
      ...(autoTable ? { tabularData: autoTable } : {}),
    };
    return { spec: enriched, repaired };
  }

  return {
    spec: {
      ...spec,
      sourceIds: groundedTop,
    },
    repaired,
  };
}
