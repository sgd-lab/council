import type {
  EvidenceExtractionMatrix,
  EvidenceRecord,
  ResearchTopicBranch,
  VisualProvenance,
} from './types';
import type { ResearchMode } from './researchMode';
import {
  parseCouncilFigureSpec,
  parseVisualArtifactSpec,
  upgradeLegacyVisualBlock,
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

export interface VisualProvenanceContext {
  evidence?: EvidenceRecord[];
  matrix?: EvidenceExtractionMatrix;
}

function extractNumbersFromText(text: string): number[] {
  const matches = text.match(/-?\d{1,3}(?:,\d{3})*(?:\.\d+)?|-?\d+(?:\.\d+)?/g) ?? [];
  const nums: number[] = [];
  for (const m of matches) {
    const parsed = Number(m.replace(/,/g, ''));
    if (Number.isFinite(parsed)) nums.push(parsed);
  }
  return nums;
}

function extractPlottedNumbersFromSpec(spec: VisualArtifactSpec): number[] {
  const numbers: number[] = [];
  const pushVal = (v: unknown) => {
    if (typeof v === 'number' && Number.isFinite(v)) {
      numbers.push(v);
    } else if (Array.isArray(v)) {
      for (const item of v) pushVal(item);
    } else if (v && typeof v === 'object' && 'value' in v) {
      pushVal((v as { value?: unknown }).value);
    }
  };

  if (spec.kind === 'echarts') {
    const series = Array.isArray(spec.option.series)
      ? (spec.option.series as Array<Record<string, unknown>>)
      : spec.option.series && typeof spec.option.series === 'object'
        ? [spec.option.series as Record<string, unknown>]
        : [];
    for (const s of series) {
      if (Array.isArray(s.data)) {
        pushVal(s.data);
      }
    }
    if (numbers.length === 0 && spec.tabularData) {
      for (const row of spec.tabularData.rows) {
        for (let c = 1; c < row.length; c += 1) {
          if (typeof row[c] === 'number') numbers.push(row[c] as number);
        }
      }
    }
  } else if (spec.kind === 'plotly') {
    for (const trace of spec.data) {
      for (const axisKey of ['x', 'y', 'z', 'values']) {
        if (Array.isArray(trace[axisKey])) {
          pushVal(trace[axisKey]);
        }
      }
    }
  } else if (spec.kind === 'reactflow') {
    for (const node of spec.nodes) {
      if (node.metric) {
        numbers.push(...extractNumbersFromText(node.metric));
      }
    }
  }

  return numbers;
}

function matchesGroundedNumber(target: number, corpusNumbers: number[]): boolean {
  const absTarget = Math.abs(target);
  const tol = absTarget >= 100 ? absTarget * 0.01 : 0.05;
  return corpusNumbers.some((n) => Math.abs(n - target) <= tol);
}

/**
 * Verifies whether numeric values plotted in a visual specification are grounded
 * in cited evidence snippets, extracted facts, or extraction matrix cells (or an
 * explicit `dataRef`). Prevents unverified LLM-hallucinated chart numbers from
 * masquerading as data-bound figures.
 */
export function verifyVisualNumericProvenance(
  spec: VisualArtifactSpec,
  context?: VisualProvenanceContext,
): VisualProvenance {
  const plottedNumbers = extractPlottedNumbersFromSpec(spec);
  const totalNumericPoints = plottedNumbers.length;

  // Preserve explicit pre-verified dataRef bindings (e.g. matrix:primary_metric, prisma:screening, vault:doc-1#p3)
  if (spec.dataRef && spec.dataRef.trim()) {
    const sourceLabel =
      spec.provenance?.sourceLabel ||
      (spec.sourceIds.length > 0
        ? `${spec.dataRef.trim()} (${spec.sourceIds.slice(0, 3).join(', ')})`
        : spec.dataRef.trim());
    return {
      status: 'data_bound',
      dataRef: spec.dataRef.trim(),
      sourceLabel,
      verifiedNumericMatches: totalNumericPoints,
      totalNumericPoints,
    };
  }

  // If no numeric points exist (e.g. conceptual taxonomy / pure flow diagram without metrics)
  if (totalNumericPoints === 0) {
    if (spec.sourceIds.length > 0 && (spec.kind === 'reactflow' || spec.kind === 'markmap')) {
      const evById = new Map((context?.evidence ?? []).map((e) => [e.id, e]));
      const firstEv = evById.get(spec.sourceIds[0]);
      return {
        status: 'data_bound',
        sourceLabel: firstEv ? `${firstEv.title.slice(0, 48)} [${firstEv.id}]` : spec.sourceIds.slice(0, 3).join(', '),
        verifiedNumericMatches: 0,
        totalNumericPoints: 0,
      };
    }
    return {
      status: 'illustrative_unverified',
      verifiedNumericMatches: 0,
      totalNumericPoints: 0,
    };
  }

  const evidenceList = context?.evidence ?? [];
  const matrix = context?.matrix;
  if (evidenceList.length === 0 && !matrix) {
    return {
      status: 'illustrative_unverified',
      verifiedNumericMatches: 0,
      totalNumericPoints,
    };
  }

  const citedSet = new Set(spec.sourceIds);
  const relevantEvidence =
    citedSet.size > 0
      ? evidenceList.filter((ev) => citedSet.has(ev.id))
      : evidenceList;

  const corpusParts: string[] = [];
  for (const ev of relevantEvidence) {
    corpusParts.push(ev.title, ev.rawSnippet, ev.fullTextExcerpt ?? '', ...(ev.extractedFacts ?? []));
  }
  if (matrix) {
    for (const row of matrix.rows) {
      if (citedSet.size === 0 || citedSet.has(row.evidenceId)) {
        for (const cell of Object.values(row.cells)) {
          corpusParts.push(cell.value, cell.quote ?? '');
        }
      }
    }
  }

  const corpusNumbers = extractNumbersFromText(corpusParts.join(' '));
  let verifiedNumericMatches = 0;
  for (const num of plottedNumbers) {
    if (matchesGroundedNumber(num, corpusNumbers)) {
      verifiedNumericMatches += 1;
    }
  }

  const requiredMatches = totalNumericPoints <= 2 ? 1 : Math.ceil(totalNumericPoints * 0.5);
  const isBound = verifiedNumericMatches >= requiredMatches;

  const firstSource = relevantEvidence[0];
  const sourceLabel = isBound
    ? firstSource
      ? `${firstSource.title.slice(0, 44)} [${spec.sourceIds.slice(0, 3).join(', ')}]`
      : matrix
        ? 'Extraction Matrix'
        : spec.sourceIds.slice(0, 3).join(', ')
    : undefined;

  return {
    status: isBound ? 'data_bound' : 'illustrative_unverified',
    sourceLabel,
    verifiedNumericMatches,
    totalNumericPoints,
  };
}

export function repairAndNormalizeVisualSpec(
  rawBody: string,
  validEvidenceIds: Set<string>,
  provenanceContext?: VisualProvenanceContext,
): {
  spec: VisualArtifactSpec | null;
  repaired: boolean;
  error?: string;
} {

  const direct = parseVisualArtifactSpec(rawBody);
  if (direct.spec) {
    return enrichVisualSpec(direct.spec, validEvidenceIds, false, provenanceContext);
  }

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

  if (!obj.sourceIds && obj.sources) {
    obj.sourceIds = obj.sources;
  }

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

  if (obj.kind === 'echarts' && obj.option && typeof obj.option === 'object') {
    obj.option = stripUnsafeFunctionsFromObject(obj.option as Record<string, unknown>);
  }

  const verified = parseVisualArtifactSpec(obj);
  if (!verified.spec) {
    return { spec: null, repaired: false, error: verified.error };
  }

  return enrichVisualSpec(verified.spec, validEvidenceIds, true, provenanceContext);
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
  provenanceContext?: VisualProvenanceContext,
): { spec: VisualArtifactSpec | null; repaired: boolean; error?: string } {
  const isPureMathEngine =
    spec.kind === 'mafs' || spec.kind === 'function_plot' || spec.kind === 'r3f';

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
    const nextSpec: VisualArtifactSpec = {
      ...spec,
      sourceIds: groundedTop,
      nodes: spec.nodes.map((n) => ({
        ...n,
        sourceIds:
          validEvidenceIds.size > 0
            ? n.sourceIds.filter((id) => validEvidenceIds.has(id))
            : n.sourceIds,
      })),
    };
    const provenance = verifyVisualNumericProvenance(nextSpec, provenanceContext);
    return {
      spec: { ...nextSpec, provenance },
      repaired,
    };
  }

  if (spec.kind === 'echarts') {
    const autoTable = spec.tabularData ?? extractEChartsTabularData(spec.option) ?? undefined;
    const baseEnriched: EChartsVisualSpec = {
      ...spec,
      sourceIds: groundedTop,
      ...(autoTable ? { tabularData: autoTable } : {}),
    };
    const provenance = verifyVisualNumericProvenance(baseEnriched, provenanceContext);
    const enriched: EChartsVisualSpec = {
      ...baseEnriched,
      provenance,
    };
    return { spec: enriched, repaired };
  }

  const baseSpec: VisualArtifactSpec = {
    ...spec,
    sourceIds: groundedTop,
  };
  const provenance = verifyVisualNumericProvenance(baseSpec, provenanceContext);
  return {
    spec: {
      ...baseSpec,
      provenance,
    },
    repaired,
  };
}

export function sanitizeVisualBlocksInMarkdown(
  markdown: string,
  validEvidenceIds: Set<string>,
  allowedImageUrls?: Set<string>,
  provenanceContext?: VisualProvenanceContext,
): {
  markdown: string;
  keptVisuals: number;
  keptCharts: number;
  keptDiagrams: number;
  keptFigures: number;
  droppedBlocks: number;
} {
  const blockRegex =
    /```(council-visual|council-chart|council-diagram|council-figure|mermaid)\s*\n([\s\S]*?)```/g;
  let keptVisuals = 0;
  let keptCharts = 0;
  let keptDiagrams = 0;
  let keptFigures = 0;
  let droppedBlocks = 0;

  const cleaned = markdown.replace(blockRegex, (_match, blockType: string, rawBody: string) => {
    const trimmedBody = rawBody.trim();

    if (blockType === 'council-visual') {
      const repairedResult = repairAndNormalizeVisualSpec(
        trimmedBody,
        validEvidenceIds,
        provenanceContext,
      );
      if (!repairedResult.spec) {
        droppedBlocks += 1;
        return '';
      }
      keptVisuals += 1;
      return `\`\`\`council-visual\n${JSON.stringify(repairedResult.spec, null, 2)}\n\`\`\``;
    }

    if (blockType === 'council-chart' || blockType === 'council-diagram') {
      const upgraded = upgradeLegacyVisualBlock(blockType, trimmedBody);
      if (!upgraded) {
        droppedBlocks += 1;
        return '';
      }
      const enriched = enrichVisualSpec(upgraded, validEvidenceIds, true, provenanceContext);
      if (!enriched.spec) {
        droppedBlocks += 1;
        return '';
      }
      if (blockType === 'council-chart') keptCharts += 1;
      else keptDiagrams += 1;
      return `\`\`\`council-visual\n${JSON.stringify(enriched.spec, null, 2)}\n\`\`\``;
    }

    if (blockType === 'mermaid') {
      droppedBlocks += 1;
      return '';
    }

    if (blockType === 'council-figure') {
      const parsed = parseCouncilFigureSpec(trimmedBody);
      if (!parsed.spec) {
        droppedBlocks += 1;
        return '';
      }
      if (
        allowedImageUrls &&
        allowedImageUrls.size > 0 &&
        !allowedImageUrls.has(parsed.spec.imageUrl)
      ) {
        droppedBlocks += 1;
        return '';
      }
      const validSourceId =
        parsed.spec.sourceId && validEvidenceIds.has(parsed.spec.sourceId)
          ? parsed.spec.sourceId
          : undefined;
      keptFigures += 1;
      return `\`\`\`council-figure\n${JSON.stringify({ ...parsed.spec, sourceId: validSourceId }, null, 2)}\n\`\`\``;
    }

    return _match;
  });

  return {
    markdown: cleaned.replace(/\n{3,}/g, '\n\n').trim(),
    keptVisuals,
    keptCharts,
    keptDiagrams,
    keptFigures,
    droppedBlocks,
  };
}
