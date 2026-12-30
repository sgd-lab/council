import { memo, useEffect, useMemo, useState } from 'react';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { AlertTriangle, Navigation } from 'lucide-react';
import {
  ARGUMENT_EDGE_RELATION_META,
  ARGUMENT_NODE_KINDS,
  ARGUMENT_NODE_KIND_META,
  MODALITY_META,
  type ArgumentEdge,
  type ArgumentNode,
  type ArgumentNodeKind,
  type CoherenceIssue,
} from '../../council/coherenceTypes';

interface CoherenceFlowGraphProps {
  nodes: ArgumentNode[];
  edges: ArgumentEdge[];
  issues: CoherenceIssue[];
  selectedNodeId: string | null;
  onJumpToNode: (node: ArgumentNode) => void;
}

interface ArgumentFlowNodeData extends Record<string, unknown> {
  argNode: ArgumentNode;
  isOrphan: boolean;
  isInflated: boolean;
  isUnsupported: boolean;
  isSelected: boolean;
  onJump: (node: ArgumentNode) => void;
}

type ArgumentFlowRfNode = Node<ArgumentFlowNodeData, 'argumentNode'>;

interface ElkGraphChild {
  id: string;
  width: number;
  height: number;
  x?: number;
  y?: number;
  layoutOptions?: Record<string, string>;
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

const NODE_WIDTH = 252;
const NODE_HEIGHT = 112;
const COLUMN_GAP = 96;
const ROW_GAP = 32;

let cachedElk: ElkInstance | null = null;
let elkWorkerFailed = false;

async function getElkInstance(): Promise<ElkInstance | null> {
  if (elkWorkerFailed || typeof window === 'undefined' || typeof Worker === 'undefined') {
    return null;
  }
  if (cachedElk) return cachedElk;
  try {
    const [{ default: elkApiDefault, ...elkApiRest }, { default: workerUrl }] = await Promise.all([
      import('elkjs/lib/elk-api.js'),
      import('elkjs/lib/elk-worker.min.js?url'),
    ]);
    const ELK = (elkApiDefault ?? elkApiRest) as unknown as new (opts: {
      workerFactory: () => Worker;
    }) => ElkInstance;
    cachedElk = new ELK({
      workerFactory: () => new Worker(workerUrl, { type: 'classic' }),
    });
    return cachedElk;
  } catch {
    elkWorkerFailed = true;
    return null;
  }
}

/**
 * Guaranteed deterministic 4-column layered fallback (Aim -> Method -> Result -> Conclusion)
 * that orders nodes vertically by chapter order and connected neighbor barycenter.
 */
function computeColumnLayeredPositions(
  nodes: ArgumentNode[],
  edges: ArgumentEdge[],
): Record<string, { x: number; y: number }> {
  const byKind: Record<ArgumentNodeKind, ArgumentNode[]> = {
    aim: [],
    method: [],
    result: [],
    conclusion: [],
  };
  for (const n of nodes) {
    byKind[n.kind].push(n);
  }

  for (const kind of ARGUMENT_NODE_KINDS) {
    byKind[kind].sort((a, b) => a.chapterOrder - b.chapterOrder || a.charOffset - b.charOffset);
  }

  // Light barycenter pass so connected targets align vertically with their upstream sources
  const incoming = new Map<string, string[]>();
  for (const e of edges) {
    const list = incoming.get(e.toId) ?? [];
    list.push(e.fromId);
    incoming.set(e.toId, list);
  }

  const positions: Record<string, { x: number; y: number }> = {};
  const yIndexById = new Map<string, number>();

  ARGUMENT_NODE_KINDS.forEach((kind, colIdx) => {
    const colNodes = byKind[kind];
    if (colIdx > 0) {
      colNodes.sort((a, b) => {
        const aParents = (incoming.get(a.id) ?? [])
          .map((id) => yIndexById.get(id))
          .filter((v): v is number => typeof v === 'number');
        const bParents = (incoming.get(b.id) ?? [])
          .map((id) => yIndexById.get(id))
          .filter((v): v is number => typeof v === 'number');
        const aAvg =
          aParents.length > 0
            ? aParents.reduce((s, v) => s + v, 0) / aParents.length
            : Number.POSITIVE_INFINITY;
        const bAvg =
          bParents.length > 0
            ? bParents.reduce((s, v) => s + v, 0) / bParents.length
            : Number.POSITIVE_INFINITY;
        if (aAvg !== bAvg) return aAvg - bAvg;
        return a.chapterOrder - b.chapterOrder || a.charOffset - b.charOffset;
      });
    }

    colNodes.forEach((node, rowIdx) => {
      yIndexById.set(node.id, rowIdx);
      positions[node.id] = {
        x: 24 + colIdx * (NODE_WIDTH + COLUMN_GAP),
        y: 56 + rowIdx * (NODE_HEIGHT + ROW_GAP),
      };
    });
  });

  return positions;
}

async function computeElkCoherencePositions(
  nodes: ArgumentNode[],
  edges: ArgumentEdge[],
): Promise<Record<string, { x: number; y: number }>> {
  const fallback = computeColumnLayeredPositions(nodes, edges);
  if (nodes.length === 0) return fallback;

  const elk = await getElkInstance();
  if (!elk) return fallback;

  const nodeIds = new Set(nodes.map((n) => n.id));
  const partitionByKind: Record<ArgumentNodeKind, string> = {
    aim: '0',
    method: '1',
    result: '2',
    conclusion: '3',
  };

  const graph: ElkGraph = {
    id: 'coherence-root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.partitioning.activate': 'true',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.layered.spacing.nodeNodeBetweenLayers': String(COLUMN_GAP),
      'elk.spacing.nodeNode': String(ROW_GAP),
      'elk.spacing.edgeNode': '24',
      'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
      'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
      'elk.padding': '[top=48,left=24,bottom=24,right=24]',
    },
    children: nodes.map((n) => ({
      id: n.id,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      layoutOptions: {
        'elk.partitioning.partition': partitionByKind[n.kind],
      },
    })),
    edges: edges
      .filter((e) => e.fromId !== e.toId && nodeIds.has(e.fromId) && nodeIds.has(e.toId))
      .map((e) => ({
        id: e.id,
        sources: [e.fromId],
        targets: [e.toId],
      })),
  };

  try {
    let timer: number | undefined;
    const laidOut = await Promise.race([
      elk.layout(graph),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('ELK coherence layout timed out')), 3500);
      }),
    ]).finally(() => {
      if (timer !== undefined) window.clearTimeout(timer);
    });

    const positions: Record<string, { x: number; y: number }> = {};
    for (const child of laidOut.children ?? []) {
      positions[child.id] = {
        x: Math.round(child.x ?? 0),
        y: Math.round(child.y ?? 0),
      };
    }
    if (Object.keys(positions).length === nodes.length) {
      return positions;
    }
  } catch {
    // Fall back to deterministic column-aligned layout
  }

  return fallback;
}

const KIND_STRIPE_COLOR: Record<ArgumentNodeKind, string> = {
  aim: '#475569',
  method: '#2563eb',
  result: '#059669',
  conclusion: '#7c3aed',
};

const ArgumentFlowNodeComponent = memo(function ArgumentFlowNodeComponent({
  data,
}: NodeProps<ArgumentFlowRfNode>) {
  const { argNode, isOrphan, isInflated, isUnsupported, isSelected, onJump } = data;

  let frameClass = 'border-hairline bg-surface';
  if (isOrphan) {
    frameClass = 'border-dashed border-2 border-[var(--color-error,#dc2626)] bg-error-tint';
  } else if (isInflated) {
    frameClass = 'border-2 border-[var(--color-error,#dc2626)] bg-error-tint';
  } else if (isUnsupported) {
    frameClass = 'border-2 border-[var(--color-warn,#d97706)] bg-warn-tint';
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onJump(argNode)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onJump(argNode);
        }
      }}
      style={{
        width: NODE_WIDTH,
        minHeight: NODE_HEIGHT,
        borderLeftWidth: isOrphan || isInflated || isUnsupported ? undefined : 3,
        borderLeftColor:
          isOrphan || isInflated || isUnsupported ? undefined : KIND_STRIPE_COLOR[argNode.kind],
      }}
      className={`rounded-lg border px-2.5 py-2 shadow-xs transition-shadow cursor-pointer select-none flex flex-col gap-1 ${frameClass} ${
        isSelected ? 'ring-2 ring-ink/40 shadow-md' : 'hover:shadow-sm'
      }`}
    >
      {argNode.kind !== 'aim' && (
        <Handle
          type="target"
          position={Position.Left}
          className="!w-2 !h-2 !bg-ink/50 !border-surface"
        />
      )}

      <div className="flex items-center justify-between gap-1">
        <div className="flex items-center gap-1 min-w-0">
          <span className="text-[9.5px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
            {ARGUMENT_NODE_KIND_META[argNode.kind].shortLabel}
          </span>
          <span className="text-[10px] font-medium text-ink bg-desk px-1.5 py-0.5 rounded border border-hairline/70 tabular-nums shrink-0">
            Ch. {argNode.chapterOrder + 1}
          </span>
        </div>
        <span className="text-[9.5px] font-medium px-1.5 py-0.5 rounded bg-desk border border-hairline/70 text-ink-muted shrink-0">
          {MODALITY_META[argNode.modality].label}
        </span>
      </div>

      <p className="text-[11px] leading-[1.38] text-ink line-clamp-3">
        {argNode.text}
      </p>

      <div className="mt-auto pt-1 flex items-center justify-between gap-1 text-[9.5px] text-ink-muted">
        <span className="truncate">{argNode.sectionHeading}</span>
        {isOrphan && (
          <span className="shrink-0 inline-flex items-center gap-0.5 font-semibold text-[var(--color-error,#b91c1c)]">
            <AlertTriangle className="w-2.5 h-2.5" aria-hidden />
            Orphan
          </span>
        )}
        {isInflated && (
          <span className="shrink-0 inline-flex items-center gap-0.5 font-semibold text-[var(--color-error,#b91c1c)]">
            <AlertTriangle className="w-2.5 h-2.5" aria-hidden />
            Inflated
          </span>
        )}
        {!isInflated && isUnsupported && (
          <span className="shrink-0 inline-flex items-center gap-0.5 font-semibold text-[var(--color-warn,#b45309)]">
            <AlertTriangle className="w-2.5 h-2.5" aria-hidden />
            Unsupported
          </span>
        )}
      </div>

      {argNode.kind !== 'conclusion' && (
        <Handle
          type="source"
          position={Position.Right}
          className="!w-2 !h-2 !bg-ink/50 !border-surface"
        />
      )}
    </div>
  );
});

const NODE_TYPES = {
  argumentNode: ArgumentFlowNodeComponent,
};

export function CoherenceFlowGraph({
  nodes,
  edges,
  issues,
  selectedNodeId,
  onJumpToNode,
}: CoherenceFlowGraphProps) {
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>(() =>
    computeColumnLayeredPositions(nodes, edges),
  );

  useEffect(() => {
    let cancelled = false;
    setPositions(computeColumnLayeredPositions(nodes, edges));
    void computeElkCoherencePositions(nodes, edges).then((laidOut) => {
      if (!cancelled) setPositions(laidOut);
    });
    return () => {
      cancelled = true;
    };
  }, [nodes, edges]);

  const { orphanIds, inflatedIds, unsupportedIds } = useMemo(() => {
    const orphans = new Set<string>();
    const inflated = new Set<string>();
    const unsupported = new Set<string>();

    for (const issue of issues) {
      if (issue.status !== 'open') continue;
      if (issue.kind === 'orphan_aim' && issue.sourceNodeId) {
        orphans.add(issue.sourceNodeId);
      } else if (issue.kind === 'claim_inflation' && issue.targetNodeId) {
        inflated.add(issue.targetNodeId);
      } else if (issue.kind === 'unsupported_conclusion' && issue.sourceNodeId) {
        unsupported.add(issue.sourceNodeId);
      }
    }

    for (const e of edges) {
      if (e.relation === 'inflates') {
        inflated.add(e.toId);
      }
    }

    return { orphanIds: orphans, inflatedIds: inflated, unsupportedIds: unsupported };
  }, [issues, edges]);

  const rfNodes = useMemo<ArgumentFlowRfNode[]>(() => {
    return nodes.map((argNode) => {
      const pos = positions[argNode.id] ?? { x: 0, y: 0 };
      return {
        id: argNode.id,
        type: 'argumentNode',
        position: pos,
        data: {
          argNode,
          isOrphan: orphanIds.has(argNode.id),
          isInflated: inflatedIds.has(argNode.id),
          isUnsupported: unsupportedIds.has(argNode.id),
          isSelected: selectedNodeId === argNode.id,
          onJump: onJumpToNode,
        },
      };
    });
  }, [nodes, positions, orphanIds, inflatedIds, unsupportedIds, selectedNodeId, onJumpToNode]);

  const rfEdges = useMemo<Edge[]>(() => {
    return edges.map((e) => {
      const isInflation = e.relation === 'inflates';
      const isContradiction = e.relation === 'contradicts';
      const isSupport = e.relation === 'supports';

      const stroke =
        isInflation || isContradiction
          ? '#dc2626'
          : isSupport
            ? '#059669'
            : '#64748b';

      return {
        id: e.id,
        source: e.fromId,
        target: e.toId,
        type: 'smoothstep',
        animated: isInflation,
        label: ARGUMENT_EDGE_RELATION_META[e.relation].label,
        labelStyle: {
          fontSize: 10,
          fontWeight: isInflation || isContradiction ? 600 : 500,
          fill: isInflation || isContradiction ? 'var(--c-signal-error)' : 'var(--c-ink-secondary)',
        },
        labelBgStyle: {
          fill: isInflation || isContradiction ? 'var(--c-paper)' : 'var(--c-desk)',
          fillOpacity: 0.94,
        },
        labelBgPadding: [4, 2] as [number, number],
        labelBgBorderRadius: 4,
        style: {
          stroke,
          strokeWidth: isInflation || isContradiction ? 2.2 : 1.5,
          strokeDasharray: isInflation ? '6 3' : undefined,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 14,
          height: 14,
          color: stroke,
        },
      };
    });
  }, [edges]);

  if (nodes.length === 0) {
    return (
      <div className="h-full flex items-center justify-center p-8 text-center">
        <div>
          <p className="text-[13px] font-medium text-ink">No argument graph nodes yet.</p>
          <p className="text-[11.5px] text-ink-muted mt-1">
            Run coherence analysis to visualize Aim → Method → Result → Conclusion chains.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Compact legend strip */}
      <div className="px-4 py-2 border-b border-hairline bg-desk/50 flex items-center justify-between gap-3 flex-wrap text-[11px] text-ink-muted">
        <div className="flex items-center gap-3 flex-wrap">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs border border-dashed border-[var(--color-error,#dc2626)] bg-error-tint" />
            Orphan Aim
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs border-2 border-[var(--color-error,#dc2626)] bg-error-tint" />
            Claim Inflation
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs border-2 border-[var(--color-warn,#d97706)] bg-warn-tint" />
            Unsupported Conclusion
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3.5 h-0.5 bg-[#059669]" />
            Supports
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3.5 h-0.5 border-t-2 border-dashed border-[#dc2626]" />
            Inflates
          </span>
        </div>
        <span className="inline-flex items-center gap-1 text-[11px] text-ink-muted">
          <Navigation className="w-3 h-3" aria-hidden />
          Click any node to jump to chapter &amp; paragraph
        </span>
      </div>

      {/* Interactive React Flow canvas */}
      <div
        className="flex-1 min-h-[380px] bg-desk/25 relative"
        data-testid="coherence-flow-canvas"
      >
        <ReactFlow
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={NODE_TYPES}
          fitView
          fitViewOptions={{ padding: 0.16, maxZoom: 1.05 }}
          minZoom={0.25}
          maxZoom={1.6}
          nodesDraggable
          nodesConnectable={false}
          elementsSelectable
        >
          <Background gap={20} size={1} color="rgba(100,116,139,0.16)" />
          <Controls showInteractive={false} />
          <MiniMap
            pannable
            zoomable
            nodeStrokeWidth={2}
            nodeColor={(node) => {
              const d = node.data as ArgumentFlowNodeData | undefined;
              if (d?.isOrphan || d?.isInflated) return '#dc2626';
              if (d?.isUnsupported) return '#d97706';
              return '#64748b';
            }}
          />
        </ReactFlow>
      </div>
    </div>
  );
}
