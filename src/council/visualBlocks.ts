import { isSafeExternalUrl } from './protocol';
import {
  EDITORIAL_CHART_PALETTE,
  isSlopPlaceholder,
  normalizeSourceIds,
} from './visualPrimitives';
import { repairAndNormalizeVisualSpec } from './visualIntelligence';

export { EDITORIAL_CHART_PALETTE, isSlopPlaceholder, normalizeSourceIds };

export type CouncilChartType =
  | 'bar'
  | 'grouped_bar'
  | 'stacked_bar'
  | 'line'
  | 'area'
  | 'composed'
  | 'scatter'
  | 'radar'
  | 'donut';

export interface CouncilChartSeries {
  key: string;
  label: string;
  unit?: string;
  renderAs?: 'bar' | 'line' | 'area';
  color?: string;
}

export interface CouncilChartSpec {
  type: CouncilChartType;
  title: string;
  subtitle?: string;
  xKey: string;
  xLabel?: string;
  yLabel?: string;
  unit?: string;
  series: CouncilChartSeries[];
  data: Array<Record<string, string | number>>;
  sourceIds: string[];
  note?: string;
}

export type CouncilDiagramKind =
  | 'architecture'
  | 'flow'
  | 'pipeline'
  | 'comparison'
  | 'timeline';

export type CouncilDiagramNodeTone =
  | 'primary'
  | 'accent'
  | 'neutral'
  | 'constraint'
  | 'outcome';

export interface CouncilDiagramNode {
  id: string;
  label: string;
  sublabel?: string;
  metric?: string;
  detail?: string;
  lane?: string;
  layer?: number;
  tone?: CouncilDiagramNodeTone;
  sourceIds?: string[];
}

export interface CouncilDiagramEdge {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
}

export interface CouncilDiagramSpec {
  kind: CouncilDiagramKind;
  title: string;
  subtitle?: string;
  direction?: 'LR' | 'TB';
  nodes: CouncilDiagramNode[];
  edges: CouncilDiagramEdge[];
  sourceIds: string[];
  note?: string;
}

export interface CouncilFigureSpec {
  imageUrl: string;
  caption: string;
  alt?: string;
  sourceId?: string;
  publisher?: string;
}

export interface CouncilMermaidSpec {
  code: string;
  title?: string;
  subtitle?: string;
  diagramType: string;
  sourceIds: string[];
  note?: string;
}

const ALLOWED_CHART_TYPES = new Set<CouncilChartType>([
  'bar',
  'grouped_bar',
  'stacked_bar',
  'line',
  'area',
  'composed',
  'scatter',
  'radar',
  'donut',
]);

const ALLOWED_DIAGRAM_KINDS = new Set<CouncilDiagramKind>([
  'architecture',
  'flow',
  'pipeline',
  'comparison',
  'timeline',
]);

export function parseCouncilChartSpec(rawJson: string): {
  spec: CouncilChartSpec | null;
  error?: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return { spec: null, error: `Invalid JSON: ${err instanceof Error ? err.message : 'parse error'}` };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { spec: null, error: 'Chart spec must be an object' };
  }

  const obj = parsed as Record<string, unknown>;
  const rawType = String(obj.type ?? 'bar').trim().toLowerCase() as CouncilChartType;
  const type: CouncilChartType = ALLOWED_CHART_TYPES.has(rawType) ? rawType : 'bar';

  const title = String(obj.title ?? '').trim();
  if (!title || title.length < 4 || isSlopPlaceholder(title)) {
    return { spec: null, error: 'Chart requires a specific, non-generic title' };
  }

  const xKey = String(obj.xKey ?? 'label').trim() || 'label';

  const rawSeries = Array.isArray(obj.series) ? obj.series : [];
  const series: CouncilChartSeries[] = [];
  for (let i = 0; i < rawSeries.length && series.length < 6; i += 1) {
    const s = rawSeries[i];
    if (!s || typeof s !== 'object') continue;
    const sObj = s as Record<string, unknown>;
    const key = String(sObj.key ?? '').trim();
    const label = String(sObj.label ?? key).trim();
    if (!key || !label || isSlopPlaceholder(label)) continue;
    const renderAs =
      sObj.renderAs === 'bar' || sObj.renderAs === 'line' || sObj.renderAs === 'area'
        ? sObj.renderAs
        : undefined;
    series.push({
      key,
      label,
      unit: typeof sObj.unit === 'string' && sObj.unit.trim() ? sObj.unit.trim() : undefined,
      renderAs,
      color: EDITORIAL_CHART_PALETTE[series.length % EDITORIAL_CHART_PALETTE.length],
    });
  }

  if (series.length === 0) {
    return { spec: null, error: 'Chart requires at least one valid series' };
  }

  const rawData = Array.isArray(obj.data) ? obj.data : [];
  const data: Array<Record<string, string | number>> = [];
  let finiteValueCount = 0;

  for (const row of rawData.slice(0, 24)) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const r = row as Record<string, unknown>;
    const xValRaw = r[xKey] ?? r.label ?? r.name ?? r.x;
    if (xValRaw === undefined || xValRaw === null) continue;
    const xValStr = String(xValRaw).trim();
    if (!xValStr || isSlopPlaceholder(xValStr)) continue;

    const cleanRow: Record<string, string | number> = {
      [xKey]:
        type === 'scatter' && Number.isFinite(Number(xValRaw))
          ? Number(xValRaw)
          : xValStr,
    };

    let rowHasNumber = false;
    for (const s of series) {
      const val = r[s.key];
      const num = typeof val === 'number' ? val : Number(val);
      if (Number.isFinite(num)) {
        cleanRow[s.key] = num;
        rowHasNumber = true;
        finiteValueCount += 1;
      }
    }

    if (rowHasNumber) {
      data.push(cleanRow);
    }
  }

  if (data.length < 2 || finiteValueCount < 2) {
    return { spec: null, error: 'Chart requires at least 2 grounded data points with finite numbers' };
  }

  const sourceIds = normalizeSourceIds(obj.sourceIds ?? obj.sources);

  return {
    spec: {
      type,
      title,
      subtitle: typeof obj.subtitle === 'string' && obj.subtitle.trim() ? obj.subtitle.trim() : undefined,
      xKey,
      xLabel: typeof obj.xLabel === 'string' && obj.xLabel.trim() ? obj.xLabel.trim() : undefined,
      yLabel: typeof obj.yLabel === 'string' && obj.yLabel.trim() ? obj.yLabel.trim() : undefined,
      unit: typeof obj.unit === 'string' && obj.unit.trim() ? obj.unit.trim() : undefined,
      series,
      data,
      sourceIds,
      note: typeof obj.note === 'string' && obj.note.trim() ? obj.note.trim() : undefined,
    },
  };
}

export function parseCouncilDiagramSpec(rawJson: string): {
  spec: CouncilDiagramSpec | null;
  error?: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return { spec: null, error: `Invalid JSON: ${err instanceof Error ? err.message : 'parse error'}` };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { spec: null, error: 'Diagram spec must be an object' };
  }

  const obj = parsed as Record<string, unknown>;
  const rawKind = String(obj.kind ?? 'architecture').trim().toLowerCase() as CouncilDiagramKind;
  const kind: CouncilDiagramKind = ALLOWED_DIAGRAM_KINDS.has(rawKind) ? rawKind : 'architecture';

  const title = String(obj.title ?? '').trim();
  if (!title || title.length < 4 || isSlopPlaceholder(title)) {
    return { spec: null, error: 'Diagram requires a specific, non-generic title' };
  }

  const direction: 'LR' | 'TB' = obj.direction === 'TB' ? 'TB' : 'LR';
  const rawNodes = Array.isArray(obj.nodes) ? obj.nodes : [];
  const nodes: CouncilDiagramNode[] = [];
  const nodeIds = new Set<string>();

  for (const n of rawNodes.slice(0, 14)) {
    if (!n || typeof n !== 'object' || Array.isArray(n)) continue;
    const nObj = n as Record<string, unknown>;
    const id = String(nObj.id ?? '').trim();
    const label = String(nObj.label ?? '').trim();
    if (!id || !label || nodeIds.has(id) || isSlopPlaceholder(label)) continue;
    nodeIds.add(id);

    const rawTone = String(nObj.tone ?? 'neutral').trim().toLowerCase();
    const tone: CouncilDiagramNodeTone =
      rawTone === 'primary' ||
      rawTone === 'accent' ||
      rawTone === 'constraint' ||
      rawTone === 'outcome'
        ? rawTone
        : 'neutral';

    const layerNum = typeof nObj.layer === 'number' && Number.isInteger(nObj.layer) && nObj.layer >= 0
      ? Math.min(6, nObj.layer)
      : undefined;

    nodes.push({
      id,
      label: label.slice(0, 48),
      sublabel:
        typeof nObj.sublabel === 'string' && nObj.sublabel.trim()
          ? nObj.sublabel.trim().slice(0, 64)
          : undefined,
      metric:
        typeof nObj.metric === 'string' && nObj.metric.trim()
          ? nObj.metric.trim().slice(0, 32)
          : undefined,
      detail:
        typeof nObj.detail === 'string' && nObj.detail.trim()
          ? nObj.detail.trim().slice(0, 300)
          : undefined,
      lane:
        typeof nObj.lane === 'string' && nObj.lane.trim()
          ? nObj.lane.trim().slice(0, 36)
          : undefined,
      layer: layerNum,
      tone,
      sourceIds: normalizeSourceIds(nObj.sourceIds ?? nObj.sources),
    });
  }

  if (nodes.length < 3) {
    return { spec: null, error: 'Diagram requires at least 3 meaningful non-generic nodes' };
  }

  const rawEdges = Array.isArray(obj.edges) ? obj.edges : [];
  const edges: CouncilDiagramEdge[] = [];
  const edgeKeys = new Set<string>();

  for (const e of rawEdges.slice(0, 28)) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
    const eObj = e as Record<string, unknown>;
    const from = String(eObj.from ?? '').trim();
    const to = String(eObj.to ?? '').trim();
    if (!from || !to || from === to || !nodeIds.has(from) || !nodeIds.has(to)) continue;
    const key = `${from}->${to}`;
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);

    const rawLabel = typeof eObj.label === 'string' ? eObj.label.trim().slice(0, 34) : '';
    edges.push({
      from,
      to,
      label: rawLabel && !isSlopPlaceholder(rawLabel) ? rawLabel : undefined,
      dashed: Boolean(eObj.dashed),
    });
  }

  if (edges.length < 2) {
    return { spec: null, error: 'Diagram requires at least 2 valid directed edges connecting nodes' };
  }

  const topSources = normalizeSourceIds(obj.sourceIds ?? obj.sources);
  const nodeSources = nodes.flatMap((n) => n.sourceIds ?? []);
  const combinedSources = Array.from(new Set([...topSources, ...nodeSources]));

  return {
    spec: {
      kind,
      title,
      subtitle: typeof obj.subtitle === 'string' && obj.subtitle.trim() ? obj.subtitle.trim() : undefined,
      direction,
      nodes,
      edges,
      sourceIds: combinedSources,
      note: typeof obj.note === 'string' && obj.note.trim() ? obj.note.trim() : undefined,
    },
  };
}

export function parseCouncilFigureSpec(rawJson: string): {
  spec: CouncilFigureSpec | null;
  error?: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return { spec: null, error: `Invalid JSON: ${err instanceof Error ? err.message : 'parse error'}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { spec: null, error: 'Figure spec must be an object' };
  }
  const obj = parsed as Record<string, unknown>;
  const imageUrl = String(obj.imageUrl ?? obj.url ?? '').trim();
  const caption = String(obj.caption ?? '').trim();
  if (!imageUrl || !isSafeExternalUrl(imageUrl)) {
    return { spec: null, error: 'Figure requires a valid https imageUrl' };
  }
  if (!caption || caption.length < 6 || isSlopPlaceholder(caption)) {
    return { spec: null, error: 'Figure requires a descriptive caption' };
  }

  const rawSource = String(obj.sourceId ?? '').trim().replace(/^\[|\]$/g, '');
  const sourceId = /^ev-\d+$/i.test(rawSource) ? rawSource.toLowerCase() : undefined;

  return {
    spec: {
      imageUrl,
      caption,
      alt: typeof obj.alt === 'string' && obj.alt.trim() ? obj.alt.trim() : caption,
      sourceId,
      publisher:
        typeof obj.publisher === 'string' && obj.publisher.trim()
          ? obj.publisher.trim()
          : undefined,
    },
  };
}

const ALLOWED_MERMAID_STARTERS =
  /^(flowchart|graph|sequenceDiagram|gantt|timeline|stateDiagram-v2|stateDiagram|classDiagram|erDiagram|quadrantChart|mindmap|pie|sankey-beta)\b/;

const DANGEROUS_MERMAID_LINE =
  /(<script|<iframe|<object|javascript:|vbscript:|onerror\s*=|onload\s*=|onclick\s*=|^\s*click\s+\S+\s+(?:href|call|"|'))/i;

export function parseMermaidBlock(rawCode: string): {
  spec: CouncilMermaidSpec | null;
  error?: string;
} {
  const normalized = rawCode.replace(/\r\n/g, '\n').trim();
  if (!normalized || normalized.length < 18) {
    return { spec: null, error: 'Mermaid block is too short or empty' };
  }

  let title: string | undefined;
  let subtitle: string | undefined;
  let note: string | undefined;
  let sourceIds: string[] = [];
  const codeLines: string[] = [];

  for (const line of normalized.split('\n')) {
    const trimmed = line.trim();
    if (DANGEROUS_MERMAID_LINE.test(trimmed)) {
      continue;
    }
    // Strip arbitrary %%{init:...}%% theme overrides so our strict Swiss palette stays consistent & safe
    if (/^%%\{[\s\S]*\}%%$/.test(trimmed)) {
      continue;
    }
    const titleMatch = trimmed.match(/^%%\s*title\s*:\s*(.+)$/i);
    if (titleMatch) {
      const candidate = titleMatch[1].trim().slice(0, 120);
      if (candidate && !isSlopPlaceholder(candidate)) title = candidate;
      continue;
    }
    const subMatch = trimmed.match(/^%%\s*subtitle\s*:\s*(.+)$/i);
    if (subMatch) {
      subtitle = subMatch[1].trim().slice(0, 160);
      continue;
    }
    const noteMatch = trimmed.match(/^%%\s*note\s*:\s*(.+)$/i);
    if (noteMatch) {
      note = noteMatch[1].trim().slice(0, 220);
      continue;
    }
    const srcMatch = trimmed.match(/^%%\s*sources?\s*:\s*(.+)$/i);
    if (srcMatch) {
      const tokens = srcMatch[1].split(/[,\s]+/).filter(Boolean);
      sourceIds = normalizeSourceIds(tokens);
      continue;
    }
    codeLines.push(line);
  }

  const cleanCode = codeLines.join('\n').trim();
  const firstNonCommentLine = codeLines
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !l.startsWith('%%'));

  if (!firstNonCommentLine) {
    return { spec: null, error: 'Mermaid diagram missing header directive' };
  }

  const starterMatch = firstNonCommentLine.match(ALLOWED_MERMAID_STARTERS);
  if (!starterMatch) {
    return {
      spec: null,
      error: `Unsupported Mermaid diagram directive: "${firstNonCommentLine.slice(0, 32)}"`,
    };
  }

  const substantiveLines = codeLines
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('%%'));
  if (substantiveLines.length < 3) {
    return { spec: null, error: 'Mermaid diagram must contain at least 2 relationships or entries' };
  }

  return {
    spec: {
      code: cleanCode,
      title,
      subtitle,
      diagramType: starterMatch[1],
      sourceIds,
      note,
    },
  };
}

export interface LayoutNode {
  node: CouncilDiagramNode;
  layer: number;
  orderInLayer: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutEdge {
  edge: CouncilDiagramEdge;
  path: string;
  labelX: number;
  labelY: number;
}

export interface LayoutLayerHeader {
  layer: number;
  label: string;
  x: number;
  y: number;
  width: number;
}

export interface ComputedDiagramLayout {
  width: number;
  height: number;
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  layerHeaders: LayoutLayerHeader[];
}

/**
 * Deterministic layered DAG layout engine.
 * Guarantees non-overlapping Swiss-grid node geometry and clean cubic Bezier edge routing.
 */
export function computeDiagramLayout(spec: CouncilDiagramSpec): ComputedDiagramLayout {
  const direction = spec.direction ?? 'LR';
  const nodeWidth = direction === 'LR' ? 186 : 210;
  const nodeHeight = 80;
  const layerGap = direction === 'LR' ? 86 : 68;
  const siblingGap = direction === 'LR' ? 24 : 28;
  const padX = 28;
  const padY = 44;

  // 1. Compute topological layer per node (respecting explicit node.layer if provided)
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const n of spec.nodes) {
    inDegree.set(n.id, 0);
    outgoing.set(n.id, []);
  }
  for (const e of spec.edges) {
    outgoing.get(e.from)?.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }

  const computedLayer = new Map<string, number>();
  const hasExplicitLayers = spec.nodes.every((n) => typeof n.layer === 'number');

  if (hasExplicitLayers) {
    const distinctLayers = Array.from(
      new Set(spec.nodes.map((n) => n.layer as number)),
    ).sort((a, b) => a - b);
    const remap = new Map(distinctLayers.map((l, idx) => [l, idx]));
    for (const n of spec.nodes) {
      computedLayer.set(n.id, remap.get(n.layer as number) ?? 0);
    }
  } else {
    // Kahn's topological longest-path layering with cycle safety
    const queue: string[] = [];
    const remainingIn = new Map(inDegree);
    for (const n of spec.nodes) {
      if ((remainingIn.get(n.id) ?? 0) === 0) {
        queue.push(n.id);
        computedLayer.set(n.id, n.layer ?? 0);
      }
    }
    if (queue.length === 0 && spec.nodes.length > 0) {
      queue.push(spec.nodes[0].id);
      computedLayer.set(spec.nodes[0].id, 0);
    }

    const visited = new Set<string>();
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);
      const curLayer = computedLayer.get(current) ?? 0;
      for (const next of outgoing.get(current) ?? []) {
        const nextLayer = Math.max(computedLayer.get(next) ?? 0, curLayer + 1);
        computedLayer.set(next, Math.min(5, nextLayer));
        const deg = (remainingIn.get(next) ?? 1) - 1;
        remainingIn.set(next, deg);
        if (deg <= 0 && !visited.has(next)) {
          queue.push(next);
        }
      }
    }
    // Assign any unvisited cycle nodes cleanly
    for (const n of spec.nodes) {
      if (!computedLayer.has(n.id)) {
        computedLayer.set(n.id, n.layer ?? 1);
      }
    }
  }

  // Group nodes into ordered layers
  const layersMap = new Map<number, CouncilDiagramNode[]>();
  for (const n of spec.nodes) {
    const l = computedLayer.get(n.id) ?? 0;
    const arr = layersMap.get(l) ?? [];
    arr.push(n);
    layersMap.set(l, arr);
  }

  const sortedLayers = Array.from(layersMap.keys()).sort((a, b) => a - b);
  const maxNodesInLayer = Math.max(
    1,
    ...sortedLayers.map((l) => (layersMap.get(l) ?? []).length),
  );

  const layoutNodes: LayoutNode[] = [];
  const nodeById = new Map<string, LayoutNode>();
  const layerHeaders: LayoutLayerHeader[] = [];

  if (direction === 'LR') {
    const totalContentHeight =
      maxNodesInLayer * nodeHeight + Math.max(0, maxNodesInLayer - 1) * siblingGap;

    sortedLayers.forEach((layerIdx, colIdx) => {
      const group = layersMap.get(layerIdx) ?? [];
      const colHeight =
        group.length * nodeHeight + Math.max(0, group.length - 1) * siblingGap;
      const startY = padY + (totalContentHeight - colHeight) / 2;
      const x = padX + colIdx * (nodeWidth + layerGap);

      const laneTitle = group.find((n) => n.lane)?.lane;
      if (laneTitle) {
        layerHeaders.push({
          layer: colIdx,
          label: laneTitle,
          x,
          y: 18,
          width: nodeWidth,
        });
      }

      group.forEach((node, rowIdx) => {
        const y = startY + rowIdx * (nodeHeight + siblingGap);
        const ln: LayoutNode = {
          node,
          layer: colIdx,
          orderInLayer: rowIdx,
          x,
          y,
          width: nodeWidth,
          height: nodeHeight,
        };
        layoutNodes.push(ln);
        nodeById.set(node.id, ln);
      });
    });
  } else {
    const totalContentWidth =
      maxNodesInLayer * nodeWidth + Math.max(0, maxNodesInLayer - 1) * siblingGap;

    sortedLayers.forEach((layerIdx, rowIdx) => {
      const group = layersMap.get(layerIdx) ?? [];
      const rowWidth =
        group.length * nodeWidth + Math.max(0, group.length - 1) * siblingGap;
      const startX = padX + (totalContentWidth - rowWidth) / 2;
      const y = padY + rowIdx * (nodeHeight + layerGap);

      const laneTitle = group.find((n) => n.lane)?.lane;
      if (laneTitle) {
        layerHeaders.push({
          layer: rowIdx,
          label: laneTitle,
          x: padX,
          y: y - 12,
          width: totalContentWidth,
        });
      }

      group.forEach((node, colIdx) => {
        const x = startX + colIdx * (nodeWidth + siblingGap);
        const ln: LayoutNode = {
          node,
          layer: rowIdx,
          orderInLayer: colIdx,
          x,
          y,
          width: nodeWidth,
          height: nodeHeight,
        };
        layoutNodes.push(ln);
        nodeById.set(node.id, ln);
      });
    });
  }

  // Compute edges with smooth cubic Bezier curves
  const layoutEdges: LayoutEdge[] = [];
  for (const edge of spec.edges) {
    const src = nodeById.get(edge.from);
    const dst = nodeById.get(edge.to);
    if (!src || !dst) continue;

    if (direction === 'LR') {
      const forward = dst.x >= src.x;
      const x1 = forward ? src.x + src.width : src.x;
      const y1 = src.y + src.height / 2;
      const x2 = forward ? dst.x : dst.x + dst.width;
      const y2 = dst.y + dst.height / 2;
      const dx = Math.max(36, Math.abs(x2 - x1) * 0.45);
      const c1x = forward ? x1 + dx : x1 - dx;
      const c2x = forward ? x2 - dx : x2 + dx;
      // If same layer or feedback edge, arc smoothly
      const sameCol = src.layer === dst.layer;
      const path = sameCol
        ? `M ${src.x + src.width} ${y1} C ${src.x + src.width + 44} ${y1}, ${dst.x + dst.width + 44} ${y2}, ${dst.x + dst.width} ${y2}`
        : `M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}`;
      const labelX = sameCol ? src.x + src.width + 38 : (x1 + x2) / 2;
      const labelY = (y1 + y2) / 2 - 7;
      layoutEdges.push({ edge, path, labelX, labelY });
    } else {
      const forward = dst.y >= src.y;
      const x1 = src.x + src.width / 2;
      const y1 = forward ? src.y + src.height : src.y;
      const x2 = dst.x + dst.width / 2;
      const y2 = forward ? dst.y : dst.y + dst.height;
      const dy = Math.max(28, Math.abs(y2 - y1) * 0.45);
      const c1y = forward ? y1 + dy : y1 - dy;
      const c2y = forward ? y2 - dy : y2 + dy;
      const path = `M ${x1} ${y1} C ${x1} ${c1y}, ${x2} ${c2y}, ${x2} ${y2}`;
      layoutEdges.push({
        edge,
        path,
        labelX: (x1 + x2) / 2,
        labelY: (y1 + y2) / 2 - 6,
      });
    }
  }

  const maxRight = Math.max(
    480,
    ...layoutNodes.map((n) => n.x + n.width + padX),
  );
  const maxBottom = Math.max(
    220,
    ...layoutNodes.map((n) => n.y + n.height + padY * 0.7),
  );

  return {
    width: Math.ceil(maxRight),
    height: Math.ceil(maxBottom),
    nodes: layoutNodes,
    edges: layoutEdges,
    layerHeaders,
  };
}

/**
 * Strips any malformed or ungrounded `council-visual`, `council-chart`, `council-diagram`,
 * `council-figure`, or legacy `mermaid` fenced blocks from model-generated Markdown so broken
 * or hallucinated visuals never reach the UI.
 */
export function sanitizeVisualBlocksInMarkdown(
  markdown: string,
  validEvidenceIds: Set<string>,
  allowedImageUrls?: Set<string>,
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
      const repairedResult = repairAndNormalizeVisualSpec(trimmedBody, validEvidenceIds);
      if (!repairedResult.spec) {
        droppedBlocks += 1;
        return '';
      }
      keptVisuals += 1;
      return `\`\`\`council-visual\n${JSON.stringify(repairedResult.spec, null, 2)}\n\`\`\``;
    }

    if (blockType === 'council-chart') {
      const parsed = parseCouncilChartSpec(trimmedBody);
      if (!parsed.spec) {
        droppedBlocks += 1;
        return '';
      }
      const groundedSources = parsed.spec.sourceIds.filter((id) => validEvidenceIds.has(id));
      if (validEvidenceIds.size > 0 && groundedSources.length === 0) {
        droppedBlocks += 1;
        return '';
      }
      const finalSpec: CouncilChartSpec = {
        ...parsed.spec,
        sourceIds: groundedSources,
      };
      keptCharts += 1;
      return `\`\`\`council-chart\n${JSON.stringify(finalSpec, null, 2)}\n\`\`\``;
    }

    if (blockType === 'council-diagram') {
      const parsed = parseCouncilDiagramSpec(trimmedBody);
      if (!parsed.spec) {
        droppedBlocks += 1;
        return '';
      }
      const groundedTop = parsed.spec.sourceIds.filter((id) => validEvidenceIds.has(id));
      if (validEvidenceIds.size > 0 && groundedTop.length === 0) {
        droppedBlocks += 1;
        return '';
      }
      const finalSpec: CouncilDiagramSpec = {
        ...parsed.spec,
        sourceIds: groundedTop,
        nodes: parsed.spec.nodes.map((n) => ({
          ...n,
          sourceIds: (n.sourceIds ?? []).filter((id) => validEvidenceIds.has(id)),
        })),
      };
      keptDiagrams += 1;
      return `\`\`\`council-diagram\n${JSON.stringify(finalSpec, null, 2)}\n\`\`\``;
    }

    if (blockType === 'mermaid') {
      // Mermaid has been replaced by the multi-engine visualization subsystem (React Flow + ELK, Markmap, etc.)
      droppedBlocks += 1;
      return '';
    }

    if (blockType === 'council-figure') {
      const parsed = parseCouncilFigureSpec(trimmedBody);
      if (!parsed.spec) {
        droppedBlocks += 1;
        return '';
      }
      if (allowedImageUrls && allowedImageUrls.size > 0 && !allowedImageUrls.has(parsed.spec.imageUrl)) {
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
