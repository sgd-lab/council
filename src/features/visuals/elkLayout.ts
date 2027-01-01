import type { ReactFlowVisualSpec } from './schemas';

export interface PositionedReactFlowNode {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ElkLayoutResult {
  positions: Record<string, PositionedReactFlowNode>;
  usedWorker: boolean;
}

interface ElkGraphChild {
  id: string;
  width: number;
  height: number;
  x?: number;
  y?: number;
}

interface ElkGraphEdge {
  id: string;
  sources: string[];
  targets: string[];
}

interface ElkGraph {
  id: string;
  layoutOptions: Record<string, string>;
  children: ElkGraphChild[];
  edges: ElkGraphEdge[];
}

interface ElkInstance {
  layout(graph: ElkGraph): Promise<ElkGraph>;
}

const NODE_WIDTH = 228;
const NODE_HEIGHT = 96;

let cachedElkInstance: ElkInstance | null = null;
let workerUnavailable = false;

async function getElkWorkerInstance(): Promise<ElkInstance | null> {
  if (workerUnavailable || typeof window === 'undefined' || typeof Worker === 'undefined') {
    return null;
  }
  if (cachedElkInstance) return cachedElkInstance;

  try {
    const [{ default: elkApiDefault, ...elkApiRest }, { default: workerUrl }] = await Promise.all([
      import('elkjs/lib/elk-api.js'),
      import('elkjs/lib/elk-worker.min.js?url'),
    ]);
    const ELK = (elkApiDefault ?? elkApiRest) as unknown as new (opts: {
      workerFactory: () => Worker;
    }) => ElkInstance;

    cachedElkInstance = new ELK({
      workerFactory: () => new Worker(workerUrl, { type: 'classic' }),
    });
    return cachedElkInstance;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

export function computeFallbackLayeredLayout(spec: ReactFlowVisualSpec): ElkLayoutResult {
  const direction = spec.direction ?? 'LR';
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();

  for (const node of spec.nodes) {
    inDegree.set(node.id, 0);
    outgoing.set(node.id, []);
  }
  for (const edge of spec.edges) {
    if (!inDegree.has(edge.source) || !inDegree.has(edge.target) || edge.source === edge.target) {
      continue;
    }
    outgoing.get(edge.source)?.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  }

  const layerMap = new Map<string, number>();
  const queue: string[] = [];
  for (const node of spec.nodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) {
      queue.push(node.id);
      layerMap.set(node.id, 0);
    }
  }
  if (queue.length === 0 && spec.nodes.length > 0) {
    queue.push(spec.nodes[0].id);
    layerMap.set(spec.nodes[0].id, 0);
  }

  const visited = new Set<string>();
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const curLayer = layerMap.get(cur) ?? 0;
    for (const next of outgoing.get(cur) ?? []) {
      const nextLayer = Math.max(layerMap.get(next) ?? 0, curLayer + 1);
      layerMap.set(next, Math.min(8, nextLayer));
      const rem = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, rem);
      if (rem <= 0 && !visited.has(next)) queue.push(next);
    }
  }
  for (const node of spec.nodes) {
    if (!layerMap.has(node.id)) layerMap.set(node.id, 1);
  }

  const groups = new Map<number, string[]>();
  for (const node of spec.nodes) {
    const layer = layerMap.get(node.id) ?? 0;
    const list = groups.get(layer) ?? [];
    list.push(node.id);
    groups.set(layer, list);
  }

  const sortedLayers = Array.from(groups.keys()).sort((a, b) => a - b);
  const gapMain = direction === 'LR' ? 96 : 74;
  const gapCross = direction === 'LR' ? 36 : 44;

  const positions: Record<string, PositionedReactFlowNode> = {};
  sortedLayers.forEach((layer, layerIdx) => {
    const ids = groups.get(layer) ?? [];
    ids.forEach((id, idx) => {
      const x =
        direction === 'LR'
          ? layerIdx * (NODE_WIDTH + gapMain)
          : idx * (NODE_WIDTH + gapCross);
      const y =
        direction === 'LR'
          ? idx * (NODE_HEIGHT + gapCross)
          : layerIdx * (NODE_HEIGHT + gapMain);
      positions[id] = { id, x, y, width: NODE_WIDTH, height: NODE_HEIGHT };
    });
  });

  return { positions, usedWorker: false };
}

export async function computeElkGraphLayout(spec: ReactFlowVisualSpec): Promise<ElkLayoutResult> {
  const elk = await getElkWorkerInstance();
  if (!elk) {
    return computeFallbackLayeredLayout(spec);
  }

  const direction = spec.direction === 'TB' ? 'DOWN' : 'RIGHT';
  const nodeIds = new Set(spec.nodes.map((n) => n.id));

  const graph: ElkGraph = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': direction,
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.layered.spacing.nodeNodeBetweenLayers': direction === 'RIGHT' ? '148' : '92',
      'elk.spacing.nodeNode': '42',
      'elk.spacing.edgeNode': '26',
      'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
      'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
      'elk.padding': '[top=24,left=24,bottom=24,right=24]',
    },
    children: spec.nodes.map((n) => ({
      id: n.id,
      width: NODE_WIDTH,
      height: n.metric || n.sublabel ? NODE_HEIGHT : 76,
    })),
    edges: spec.edges
      .filter((e) => e.source !== e.target && nodeIds.has(e.source) && nodeIds.has(e.target))
      .map((e, idx) => ({
        id: e.id ?? `e-${idx}`,
        sources: [e.source],
        targets: [e.target],
      })),
  };

  try {
    let timeoutId: number | undefined;
    const laidOut = await Promise.race([
      elk.layout(graph),
      new Promise<never>((_, reject) => {
        timeoutId = window.setTimeout(() => reject(new Error('ELK layout worker timed out')), 4500);
      }),
    ]).finally(() => {
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    });

    const positions: Record<string, PositionedReactFlowNode> = {};
    let hasInvalidCoord = false;
    for (const child of laidOut.children ?? []) {
      const rawX = child.x ?? 0;
      const rawY = child.y ?? 0;
      if (
        !Number.isFinite(rawX) ||
        !Number.isFinite(rawY) ||
        (child.width !== undefined && !Number.isFinite(child.width)) ||
        (child.height !== undefined && !Number.isFinite(child.height))
      ) {
        hasInvalidCoord = true;
        break;
      }
      positions[child.id] = {
        id: child.id,
        x: Math.round(rawX),
        y: Math.round(rawY),
        width: child.width,
        height: child.height,
      };
    }
    if (hasInvalidCoord) {
      throw new Error('ELK layout returned non-finite coordinates');
    }

    if (Object.keys(positions).length === spec.nodes.length) {
      return { positions, usedWorker: true };
    }
  } catch {
  }

  return computeFallbackLayeredLayout(spec);
}
