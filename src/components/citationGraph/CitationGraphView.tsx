import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  Background,
  BackgroundVariant,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  ExternalLink,
  GitBranch,
  Maximize2,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { BooksMethodIcon, BrainResearchIcon, TopologyStarIcon } from '../icons';
import { councilClient } from '../../council/client';
import type {
  CitationGraphCluster,
  CitationGraphEdgeRelation,
  CitationGraphNode,
  CitationGraphPayload,
  MissingKeyPaper,
  SnowballToPrismaResponse,
} from '../../council/types';
import { computeElkGraphLayout } from '../../features/visuals/elkLayout';
import type { ReactFlowVisualSpec } from '../../features/visuals/schemas';

export interface CitationGraphViewProps {
  councilId: string | null;
  onNotice?: (msg: string) => void;
  onSnowballed?: (result: SnowballToPrismaResponse) => void;
}

interface CitationFlowNodeData extends Record<string, unknown> {
  node: CitationGraphNode;
  clusterColorVar: string;
  clusterLabel: string;
  isMissing: boolean;
  sizeScale: number;
  dimmed?: boolean;
}

interface SelectionStore {
  get: () => string | null;
  set: (next: string | null) => void;
  subscribe: (listener: () => void) => () => void;
}

function createSelectionStore(): SelectionStore {
  let current: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (next: string | null) => {
      if (current === next) return;
      current = next;
      for (const fn of listeners) fn();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const SelectedCitationContext = createContext<SelectionStore | null>(null);

function useIsCitationSelected(nodeKey: string): boolean {
  const store = useContext(SelectedCitationContext);
  const subscribe = useCallback(
    (onStoreChange: () => void) => (store ? store.subscribe(onStoreChange) : () => {}),
    [store],
  );
  const getSnapshot = useCallback(
    () => (store ? store.get() === nodeKey : false),
    [store, nodeKey],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

type CitationFlowNode = Node<CitationFlowNodeData, 'citation'>;

const CLUSTER_TOKEN_VARS = [
  'var(--c-accent)',
  'var(--c-signal-done)',
  'var(--c-signal-warn)',
  'var(--c-signal-active)',
  'var(--c-accent-bright)',
  'var(--c-ink-secondary)',
] as const;

const EDGE_RELATION_META: Record<
  CitationGraphEdgeRelation,
  { label: string; color: string; dashed?: boolean }
> = {
  cites: { label: 'Cites', color: 'var(--c-accent)' },
  cited_by: { label: 'Cited By', color: 'var(--c-signal-done)' },
  related: { label: 'Related', color: 'var(--c-ink-muted)', dashed: true },
  co_cited: { label: 'Co-Cited', color: 'var(--c-signal-warn)', dashed: true },
};

const ALL_RELATIONS: CitationGraphEdgeRelation[] = ['cites', 'cited_by', 'related', 'co_cited'];

function clusterColorFor(clusterId?: number | null): string {
  const idx = typeof clusterId === 'number' && clusterId >= 0 ? clusterId : 0;
  return CLUSTER_TOKEN_VARS[idx % CLUSTER_TOKEN_VARS.length];
}

const CitationNodeCard = memo(function CitationNodeCard({ data }: NodeProps<CitationFlowNode>) {
  const { node, clusterColorVar, clusterLabel, isMissing, sizeScale, dimmed = false } = data;
  const isSelected = useIsCitationSelected(node.paperKey);
  const widthPx = Math.round(188 + sizeScale * 56);
  const borderColor = isSelected
    ? 'var(--c-accent)'
    : node.isSeminal
      ? 'var(--c-signal-warn)'
      : 'var(--c-hairline-strong)';

  return (
    <div
      style={{
        width: `${widthPx}px`,
        borderColor,
        backgroundColor: isMissing
          ? 'color-mix(in srgb, var(--c-warn-tint) 42%, var(--c-paper))'
          : 'var(--c-paper)',
      }}
      className={`relative rounded-xl border px-3 py-2 text-ink transition-[colors,opacity] duration-150 ${
        isSelected ? 'ring-2 ring-accent/40' : ''
      } ${node.isSeminal ? 'border-[1.5px]' : ''} ${dimmed ? 'opacity-25' : 'opacity-100'}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!w-2 !h-2 !bg-ink-muted !border-paper !border"
      />
      <span
        aria-hidden="true"
        style={{ backgroundColor: clusterColorVar }}
        className="absolute inset-x-3 top-0 h-[3px] rounded-b-full"
      />
      <div className="flex items-center justify-between gap-1.5 mb-0.5">
        <span
          style={{ color: clusterColorVar }}
          className="font-mono text-[9.5px] uppercase tracking-[0.06em] truncate"
        >
          {clusterLabel}
        </span>
        <div className="flex items-center gap-1 shrink-0">
          {node.isSeminal && (
            <span
              title="Seminal paper"
              className="px-1 py-0.2 rounded bg-warn-tint border border-warn-border text-signal-warn font-mono text-[9px] uppercase"
            >
              Seminal
            </span>
          )}
          {node.isSeed && (
            <span className="px-1 rounded bg-accent-tint text-accent font-mono text-[9px] uppercase">
              Seed
            </span>
          )}
          {isMissing && (
            <span className="px-1 rounded bg-recessed text-ink-secondary font-mono text-[9px] uppercase">
              Missing
            </span>
          )}
        </div>
      </div>
      <div className="text-[11.5px] font-semibold leading-snug line-clamp-2 text-ink">
        {node.title}
      </div>
      <div className="mt-1.5 pt-1 border-t border-hairline flex items-center justify-between gap-2 font-mono tabular-nums text-[10px] text-ink-muted">
        <span>{node.year ?? 'n.d.'}</span>
        <span>{(Number.isFinite(node.citationCount) ? Math.max(0, node.citationCount) : 0).toLocaleString('en-US')} cites</span>
        <span>{(Number.isFinite(node.influentialScore) ? node.influentialScore : 0).toFixed(0)}</span>
      </div>
      <Handle
        type="source"
        position={Position.Right}
        className="!w-2 !h-2 !bg-accent !border-paper !border"
      />
    </div>
  );
});

const NODE_TYPES = { citation: CitationNodeCard };

interface ActionableErrorState {
  code: string;
  message: string;
  fixLabel?: string;
  fixAction?: () => void;
}

const CitationFlowCanvas = memo(function CitationFlowCanvas({
  nodes,
  edges,
  onSelectNode,
  onHoverNode,
}: {
  nodes: CitationFlowNode[];
  edges: Edge[];
  onSelectNode: (key: string | null) => void;
  onHoverNode: (key: string | null) => void;
}) {
  const { zoomIn, zoomOut, fitView } = useReactFlow();

  return (
    <div className="relative flex-1 min-h-[340px] w-full bg-desk">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        onlyRenderVisibleElements
        fitView
        minZoom={0.2}
        maxZoom={2.2}
        onNodeClick={(_e, n) => onSelectNode(n.id)}
        onNodeMouseEnter={(_e, n) => onHoverNode(n.id)}
        onNodeMouseLeave={() => onHoverNode(null)}
        onPaneClick={() => onSelectNode(null)}
        proOptions={{ hideAttribution: true }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={22}
          size={1}
          color="var(--c-hairline-strong)"
        />
      </ReactFlow>
      <div className="absolute bottom-3 left-3 flex items-center gap-1 p-1 rounded-lg bg-paper border border-hairline shadow-xs">
        <button
          type="button"
          onClick={() => void zoomIn()}
          aria-label="Zoom in"
          className="p-1.5 rounded text-ink-muted hover:text-ink hover:bg-desk transition-colors"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void zoomOut()}
          aria-label="Zoom out"
          className="p-1.5 rounded text-ink-muted hover:text-ink hover:bg-desk transition-colors"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void fitView({ padding: 0.2 })}
          aria-label="Fit graph to view"
          className="p-1.5 rounded text-ink-muted hover:text-ink hover:bg-desk transition-colors"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
});

export const CitationGraphView = memo(function CitationGraphView({
  councilId,
  onNotice,
  onSnowballed,
}: CitationGraphViewProps) {
  const [payload, setPayload] = useState<CitationGraphPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [building, setBuilding] = useState(false);
  const [snowballBusy, setSnowballBusy] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<ActionableErrorState | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const [enabledRelations, setEnabledRelations] = useState<Set<CitationGraphEdgeRelation>>(
    () => new Set(ALL_RELATIONS),
  );
  const [missingOnly, setMissingOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [showMissingDrawer, setShowMissingDrawer] = useState(true);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const selectionStoreRef = useRef<SelectionStore | null>(null);
  if (selectionStoreRef.current === null) {
    selectionStoreRef.current = createSelectionStore();
  }
  useEffect(() => {
    selectionStoreRef.current?.set(selectedKey);
  }, [selectedKey]);
  const [layoutPositions, setLayoutPositions] = useState<Record<string, { x: number; y: number }>>({});

  const loadGraph = useCallback(async () => {
    if (!councilId) {
      setPayload(null);
      return;
    }
    setLoading(true);
    setErrorState(null);
    try {
      const data = await councilClient.getCitationGraph(councilId);
      setPayload(data);
    } catch (err) {
      setErrorState({
        code: 'GRAPH_LOAD_FAILED',
        message: err instanceof Error ? err.message : 'Unable to load citation graph.',
        fixLabel: 'Retry',
        fixAction: () => void loadGraph(),
      });
    } finally {
      setLoading(false);
    }
  }, [councilId]);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

  const handleBuildGraph = useCallback(
    async (offlineOnly: boolean) => {
      if (!councilId) return;
      setBuilding(true);
      setErrorState(null);
      setStatusBanner(null);
      try {
        const res = await councilClient.buildCitationGraph({
          councilId,
          offlineOnly,
          includeForward: true,
          includeRelated: true,
        });
        setPayload(res.graph);
        const msg = offlineOnly
          ? `Rebuilt local citation graph from cached data (${res.graph.stats.nodeCount} papers, ${res.graph.stats.clusterCount} clusters).`
          : `Expanded citation network from ${res.seedsProcessed} seeds (+${res.fetchedCount} fetched, ${res.graph.stats.nodeCount} papers).`;
        setStatusBanner(msg);
        onNotice?.(msg);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Citation graph build failed.';
        const isAirGap = /air-gap/i.test(msg);
        setErrorState({
          code: isAirGap ? 'ERR_AIR_GAP_VIOLATION' : 'GRAPH_BUILD_FAILED',
          message: msg,
          fixLabel: isAirGap ? 'Build Offline Snapshot' : 'Try Offline Build',
          fixAction: () => void handleBuildGraph(true),
        });
      } finally {
        setBuilding(false);
      }
    },
    [councilId, onNotice],
  );

  const handleSnowball = useCallback(
    async (
      direction: 'backward' | 'forward' | 'both',
      opts?: { seedKeys?: string[]; paperKeys?: string[]; label?: string },
    ) => {
      if (!councilId) return;
      const busyKey = opts?.label || direction;
      setSnowballBusy(busyKey);
      setErrorState(null);
      try {
        const res = await councilClient.snowballCitationGraph(councilId, {
          direction,
          seedKeys: opts?.seedKeys,
          paperKeys: opts?.paperKeys,
          limit: 25,
          offlineOnly: payload?.airGapEnabled,
        });
        const msg = `PRISMA queue updated: +${res.addedCount} added (${res.backwardAdded} backward, ${res.forwardAdded} forward, ${res.skippedDuplicates} duplicates skipped).`;
        setStatusBanner(msg);
        onNotice?.(msg);
        onSnowballed?.(res);
        await loadGraph();
      } catch (err) {
        setErrorState({
          code: 'SNOWBALL_FAILED',
          message: err instanceof Error ? err.message : 'Snowballing to PRISMA failed.',
          fixLabel: 'Retry',
          fixAction: () => void handleSnowball(direction, opts),
        });
      } finally {
        setSnowballBusy(null);
      }
    },
    [councilId, loadGraph, onNotice, onSnowballed, payload?.airGapEnabled],
  );

  const toggleRelation = useCallback((rel: CitationGraphEdgeRelation) => {
    setEnabledRelations((prev) => {
      const next = new Set(prev);
      if (next.has(rel)) next.delete(rel);
      else next.add(rel);
      return next;
    });
  }, []);

  const clusterById = useMemo(() => {
    const map = new Map<number, CitationGraphCluster>();
    for (const c of payload?.clusters ?? []) map.set(c.clusterId, c);
    return map;
  }, [payload?.clusters]);

  const missingKeySet = useMemo(
    () => new Set((payload?.missingKeyPapers ?? []).map((p) => p.paperKey)),
    [payload?.missingKeyPapers],
  );

  const visibleNodesRaw = useMemo(() => {
    let list = payload?.nodes ?? [];
    if (missingOnly) {
      list = list.filter((n) => missingKeySet.has(n.paperKey) || n.isSeed);
    }
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter((n) => {
        const hay = `${n.title} ${n.year ?? ''} ${n.doi ?? ''} ${(n.authors ?? []).join(' ')}`.toLowerCase();
        return hay.includes(q);
      });
    }
    return list;
  }, [payload?.nodes, missingOnly, missingKeySet, searchQuery]);

  const visibleNodeIdSet = useMemo(
    () => new Set(visibleNodesRaw.map((n) => n.paperKey)),
    [visibleNodesRaw],
  );

  // Edges used for ELK layout depend only on visible nodes — toggling edge-type visibility
  // filters must NOT re-run ELK layout or shift node positions.
  const layoutEdgesRaw = useMemo(
    () =>
      (payload?.edges ?? []).filter(
        (e) => visibleNodeIdSet.has(e.sourceKey) && visibleNodeIdSet.has(e.targetKey),
      ),
    [payload?.edges, visibleNodeIdSet],
  );

  const visibleEdgesRaw = useMemo(
    () => layoutEdgesRaw.filter((e) => enabledRelations.has(e.relation)),
    [layoutEdgesRaw, enabledRelations],
  );

  useEffect(() => {
    if (visibleNodesRaw.length === 0) {
      setLayoutPositions({});
      return;
    }
    let cancelled = false;
    const spec: ReactFlowVisualSpec = {
      kind: 'reactflow',
      title: 'Citation Graph',
      sourceIds: [],
      direction: 'LR',
      nodes: visibleNodesRaw.map((n) => ({
        id: n.paperKey,
        label: n.title.slice(0, 48),
        sublabel: String(n.year ?? ''),
        metric: String(n.citationCount),
        tone: n.isSeminal ? 'constraint' : n.isSeed ? 'primary' : 'neutral',
        sourceIds: [],
        position: { x: 0, y: 0 },
      })),
      edges: layoutEdgesRaw.map((e, idx) => ({
        id: `${e.sourceKey}-${e.targetKey}-${e.relation}-${idx}`,
        source: e.sourceKey,
        target: e.targetKey,
        dashed: e.relation === 'co_cited' || e.relation === 'related',
        animated: false,
      })),
    };
    void computeElkGraphLayout(spec)
      .then((res) => {
        if (cancelled) return;
        const next: Record<string, { x: number; y: number }> = {};
        for (const [id, pos] of Object.entries(res.positions)) {
          next[id] = { x: pos.x, y: pos.y };
        }
        setLayoutPositions(next);
      })
      .catch(() => {
        if (cancelled) return;
        setLayoutPositions({});
      });
    return () => {
      cancelled = true;
    };
  }, [visibleNodesRaw, layoutEdgesRaw]);

  const maxCitations = useMemo(
    () =>
      Math.max(
        1,
        ...visibleNodesRaw.map((n) => {
          const c = Number.isFinite(n.citationCount) ? Math.max(0, n.citationCount) : 0;
          return Math.log10(c + 1);
        }),
      ),
    [visibleNodesRaw],
  );

  const activeFocusKey = hoveredKey ?? selectedKey;

  const egoNeighborSet = useMemo(() => {
    if (!activeFocusKey) return null;
    const set = new Set<string>([activeFocusKey]);
    for (const e of visibleEdgesRaw) {
      if (e.sourceKey === activeFocusKey) set.add(e.targetKey);
      else if (e.targetKey === activeFocusKey) set.add(e.sourceKey);
    }
    return set;
  }, [activeFocusKey, visibleEdgesRaw]);

  const flowNodes = useMemo<CitationFlowNode[]>(
    () =>
      visibleNodesRaw.map((node, idx) => {
        const pos = layoutPositions[node.paperKey] ?? {
          x: (idx % 4) * 260,
          y: Math.floor(idx / 4) * 140,
        };
        const cid = typeof node.clusterId === 'number' ? node.clusterId : 0;
        const cluster = clusterById.get(cid);
        const safeCites = Number.isFinite(node.citationCount) ? Math.max(0, node.citationCount) : 0;
        const scale = Math.log10(safeCites + 1) / maxCitations;
        const dimmed = Boolean(egoNeighborSet && !egoNeighborSet.has(node.paperKey));
        return {
          id: node.paperKey,
          type: 'citation',
          position: pos,
          data: {
            node,
            clusterColorVar: clusterColorFor(cid),
            clusterLabel: cluster?.label ?? `Cluster ${cid + 1}`,
            isMissing: missingKeySet.has(node.paperKey),
            sizeScale: Math.min(1, Math.max(0, scale)),
            dimmed,
          },
        };
      }),
    [visibleNodesRaw, layoutPositions, clusterById, maxCitations, missingKeySet, egoNeighborSet],
  );

  const flowEdges = useMemo<Edge[]>(
    () =>
      visibleEdgesRaw.map((e, idx) => {
        const meta = EDGE_RELATION_META[e.relation];
        const isEgoEdge =
          !activeFocusKey || e.sourceKey === activeFocusKey || e.targetKey === activeFocusKey;
        return {
          id: `${e.sourceKey}-${e.targetKey}-${e.relation}-${idx}`,
          source: e.sourceKey,
          target: e.targetKey,
          type: 'smoothstep',
          animated: false,
          label: e.relation === 'co_cited' && e.weight > 1 ? `×${e.weight}` : undefined,
          style: {
            stroke: meta.color,
            strokeWidth:
              (e.relation === 'co_cited' ? Math.min(3, 1 + e.weight * 0.4) : 1.4) +
              (activeFocusKey && isEgoEdge ? 0.6 : 0),
            strokeDasharray: meta.dashed ? '5 4' : undefined,
            opacity: isEgoEdge ? 1 : 0.14,
            transition: 'opacity 150ms ease',
          },
          markerEnd:
            e.relation === 'cites' || e.relation === 'cited_by'
              ? { type: MarkerType.ArrowClosed, color: meta.color, width: 14, height: 14 }
              : undefined,
        };
      }),
    [visibleEdgesRaw, activeFocusKey],
  );

  const selectedNode = useMemo(
    () => (selectedKey ? (payload?.nodes ?? []).find((n) => n.paperKey === selectedKey) ?? null : null),
    [selectedKey, payload?.nodes],
  );

  const missingPapers: MissingKeyPaper[] = payload?.missingKeyPapers ?? [];

  if (!councilId) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 bg-desk">
        <div className="paper-sheet rounded-2xl p-8 max-w-md text-center space-y-2 border border-hairline">
          <TopologyStarIcon className="w-7 h-7 mx-auto text-ink-muted" />
          <h3 className="font-editorial text-[18px] font-medium text-ink">Select a research project</h3>
          <p className="text-[12.5px] text-ink-secondary">
            Open a Council research session to map citations, discover co-citation clusters, and snowball candidates directly into PRISMA 2020 screening.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div data-testid="citation-graph-view" className="flex-1 min-h-0 flex flex-col bg-desk overflow-hidden">
      <div className="shrink-0 border-b border-hairline bg-paper px-4 py-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <TopologyStarIcon className="w-4 h-4 text-accent shrink-0" />
            <h3 className="font-editorial text-[16px] font-semibold text-ink">Citation Network</h3>
            {payload && (
              <span className="font-mono tabular-nums text-[11px] text-ink-muted">
                {payload.stats.nodeCount} papers · {payload.stats.edgeCount} edges · {payload.stats.clusterCount} clusters · {payload.stats.seminalCount} seminal
              </span>
            )}
            {payload?.airGapEnabled && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-warn-tint border border-warn-border font-mono text-[10.5px] text-signal-warn">
                <ShieldAlert className="w-3 h-3" />
                Air-Gap
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={building}
              onClick={() => void handleBuildGraph(Boolean(payload?.airGapEnabled))}
              className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-medium disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${building ? 'council-spinner-step' : ''}`} />
              <span>{payload?.airGapEnabled ? 'Rebuild Offline' : 'Build / Expand'}</span>
            </button>
            <button
              type="button"
              disabled={snowballBusy !== null || !payload?.stats.nodeCount}
              onClick={() => void handleSnowball('backward')}
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium disabled:opacity-50"
            >
              <ArrowDownLeft className="w-3 h-3" />
              <span>Snowball Back</span>
            </button>
            <button
              type="button"
              disabled={snowballBusy !== null || !payload?.stats.nodeCount}
              onClick={() => void handleSnowball('forward')}
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium disabled:opacity-50"
            >
              <ArrowUpRight className="w-3 h-3" />
              <span>Snowball Forward</span>
            </button>
            <button
              type="button"
              disabled={snowballBusy !== null || !payload?.stats.nodeCount}
              onClick={() => void handleSnowball('both')}
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium disabled:opacity-50"
            >
              <GitBranch className="w-3 h-3" />
              <span>Both → PRISMA</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="group" aria-label="Filter citation edge types" className="flex flex-wrap items-center gap-1">
            {ALL_RELATIONS.map((rel) => {
              const active = enabledRelations.has(rel);
              const meta = EDGE_RELATION_META[rel];
              const count = payload?.stats.edgeCountsByRelation[rel] ?? 0;
              return (
                <button
                  key={rel}
                  type="button"
                  onClick={() => toggleRelation(rel)}
                  className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                    active
                      ? 'bg-elevated text-ink border-hairline-strong'
                      : 'bg-desk text-ink-muted border-hairline opacity-65 hover:opacity-100'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    style={{ backgroundColor: meta.color }}
                    className="w-2 h-2 rounded-full"
                  />
                  <span>{meta.label}</span>
                  <span className="font-mono tabular-nums text-[10px] text-ink-muted">{count}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setMissingOnly((v) => !v)}
              className={`ml-1 inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                missingOnly
                  ? 'bg-warn-tint border-warn-border text-signal-warn'
                  : 'bg-desk border-hairline text-ink-muted hover:text-ink'
              }`}
            >
              <BrainResearchIcon className="w-3 h-3" />
              <span>Missing Only</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <div className="relative">
              <Search className="w-3 h-3 text-ink-muted absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter papers…"
                aria-label="Filter papers in citation graph"
                data-testid="citation-graph-search"
                className="w-40 sm:w-48 pl-6 pr-6 py-1 rounded-md bg-desk border border-hairline text-[11px] text-ink placeholder:text-ink-muted focus:outline-none focus:border-accent"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear paper search"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowMissingDrawer((v) => !v)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-hairline bg-desk text-[11px] font-medium text-ink-secondary hover:text-ink"
            >
            <BooksMethodIcon className="w-3 h-3 text-signal-warn" />
            <span>Missing Key Papers</span>
            <span className="font-mono tabular-nums text-[10.5px] text-signal-warn">
              {missingPapers.length}
            </span>
            </button>
          </div>
        </div>

        {(payload?.clusters?.length ?? 0) > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {payload!.clusters.slice(0, 6).map((c) => (
              <span
                key={c.clusterId}
                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-desk border border-hairline text-[10.5px] text-ink-secondary"
              >
                <span
                  aria-hidden="true"
                  style={{ backgroundColor: clusterColorFor(c.clusterId) }}
                  className="w-2 h-2 rounded-full"
                />
                <span>{c.label}</span>
                <span className="font-mono tabular-nums text-ink-muted">{c.nodeCount}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      {statusBanner && (
        <div
          role="status"
          aria-live="polite"
          className="shrink-0 flex items-center justify-between gap-2 px-4 py-2 bg-done-tint border-b border-done-border text-[11.5px] text-signal-done"
        >
          <span>{statusBanner}</span>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            aria-label="Dismiss status message"
            className="p-0.5 hover:opacity-75"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {errorState && (
        <div
          role="alert"
          className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-error-tint border-b border-error-border text-[12px] text-signal-error"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span className="font-mono text-[10.5px] uppercase">{errorState.code}</span>
            <span className="truncate">{errorState.message}</span>
          </div>
          {errorState.fixLabel && errorState.fixAction && (
            <button
              type="button"
              onClick={errorState.fixAction}
              className="px-2.5 py-1 rounded-md bg-paper border border-error-border text-ink text-[11px] font-medium hover:bg-elevated"
            >
              {errorState.fixLabel}
            </button>
          )}
        </div>
      )}

      <div className="flex-1 min-h-0 flex overflow-hidden">
        {loading ? (
          <div className="flex-1 p-6 space-y-3 bg-desk" aria-busy="true">
            <div className="h-5 w-48 rounded bg-recessed" />
            <div className="grid grid-cols-3 gap-4 pt-2">
              <div className="h-24 rounded-xl bg-paper border border-hairline" />
              <div className="h-24 rounded-xl bg-paper border border-hairline" />
              <div className="h-24 rounded-xl bg-paper border border-hairline" />
            </div>
            <p className="font-mono text-[11px] text-ink-muted">Loading citation graph…</p>
          </div>
        ) : flowNodes.length === 0 ? (
          <div className="flex-1 flex items-center justify-center p-8 bg-desk">
            <div className="paper-sheet rounded-2xl p-8 max-w-md text-center space-y-3 border border-hairline">
              <TopologyStarIcon className="w-7 h-7 mx-auto text-ink-muted" />
              <h3 className="font-editorial text-[18px] font-medium text-ink">
                No citation graph yet
              </h3>
              <p className="text-[12.5px] text-ink-secondary">
                Build the network from this session&apos;s evidence and linked library papers to uncover co-citation clusters, seminal works, and missing key references.
              </p>
              <div className="flex items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={building}
                  onClick={() => void handleBuildGraph(Boolean(payload?.airGapEnabled))}
                  className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-[12px] font-medium disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${building ? 'council-spinner-step' : ''}`} />
                  <span>{payload?.airGapEnabled ? 'Build Offline Graph' : 'Build Citation Graph'}</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <SelectedCitationContext.Provider value={selectionStoreRef.current}>
            <ReactFlowProvider>
              <CitationFlowCanvas
                nodes={flowNodes}
                edges={flowEdges}
                onSelectNode={setSelectedKey}
                onHoverNode={setHoveredKey}
              />
            </ReactFlowProvider>
          </SelectedCitationContext.Provider>
        )}

        {(selectedNode || showMissingDrawer) && (
          <aside className="w-80 shrink-0 border-l border-hairline bg-paper overflow-y-auto p-3.5 space-y-4">
            {selectedNode && (
              <section className="rounded-xl border border-hairline-strong bg-elevated p-3 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-accent">
                    Node Inspector
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedKey(null)}
                    aria-label="Close inspector"
                    className="p-0.5 text-ink-muted hover:text-ink"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <h4 className="font-editorial text-[14.5px] font-semibold leading-snug text-ink">
                  {selectedNode.title}
                </h4>
                <div className="text-[11.5px] text-ink-secondary">
                  {selectedNode.authors.length > 0 ? selectedNode.authors.slice(0, 4).join(', ') : 'Unknown authors'}
                  {selectedNode.year ? ` (${selectedNode.year})` : ''}
                </div>
                {selectedNode.venue && (
                  <div className="text-[11px] text-ink-muted">{selectedNode.venue}</div>
                )}
                <div className="grid grid-cols-3 gap-1.5 pt-1 font-mono tabular-nums text-[10.5px]">
                  <div className="p-1.5 rounded bg-desk border border-hairline">
                    <div className="text-ink-muted">Cites</div>
                    <div className="text-ink font-semibold">
                      {(Number.isFinite(selectedNode.citationCount) ? Math.max(0, selectedNode.citationCount) : 0).toLocaleString('en-US')}
                    </div>
                  </div>
                  <div className="p-1.5 rounded bg-desk border border-hairline">
                    <div className="text-ink-muted">Score</div>
                    <div className="text-ink font-semibold">
                      {(Number.isFinite(selectedNode.influentialScore) ? selectedNode.influentialScore : 0).toFixed(1)}
                    </div>
                  </div>
                  <div className="p-1.5 rounded bg-desk border border-hairline">
                    <div className="text-ink-muted">In/Out</div>
                    <div className="text-ink font-semibold">
                      {selectedNode.inDegree ?? 0}/{selectedNode.outDegree ?? 0}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] font-mono">
                  <span className={`px-1.5 py-0.5 rounded border ${selectedNode.inLibraryDocId ? 'bg-done-tint border-done-border text-signal-done' : 'bg-desk border-hairline text-ink-muted'}`}>
                    {selectedNode.inLibraryDocId ? 'In Library' : 'Not in Library'}
                  </span>
                  <span className={`px-1.5 py-0.5 rounded border ${(selectedNode.inEvidenceIds?.length ?? 0) > 0 ? 'bg-accent-tint border-accent/30 text-accent' : 'bg-desk border-hairline text-ink-muted'}`}>
                    {(selectedNode.inEvidenceIds?.length ?? 0) > 0 ? `In Council (${selectedNode.inEvidenceIds!.length})` : 'Not in Council'}
                  </span>
                </div>
                {(() => {
                  const rawDoi = selectedNode.doi?.trim().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i, '');
                  if (!rawDoi || !/^10\.\d{4,9}\/\S+$/i.test(rawDoi)) return null;
                  const safeDoiHref = `https://doi.org/${rawDoi.split('/').map(encodeURIComponent).join('/')}`;
                  return (
                    <a
                      href={safeDoiHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-[10.5px] text-accent hover:underline break-all"
                    >
                      <span>DOI: {rawDoi}</span>
                      <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                  );
                })()}
                <div className="flex items-center gap-1.5 pt-1">
                  <button
                    type="button"
                    disabled={snowballBusy !== null}
                    onClick={() =>
                      void handleSnowball('backward', {
                        seedKeys: [selectedNode.paperKey],
                        label: `node-back-${selectedNode.paperKey}`,
                      })
                    }
                    className="flex-1 surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center justify-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-medium"
                  >
                    <ArrowDownLeft className="w-3 h-3" />
                    Back
                  </button>
                  <button
                    type="button"
                    disabled={snowballBusy !== null}
                    onClick={() =>
                      void handleSnowball('forward', {
                        seedKeys: [selectedNode.paperKey],
                        label: `node-fwd-${selectedNode.paperKey}`,
                      })
                    }
                    className="flex-1 surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center justify-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-medium"
                  >
                    <ArrowUpRight className="w-3 h-3" />
                    Forward
                  </button>
                  {missingKeySet.has(selectedNode.paperKey) && (
                    <button
                      type="button"
                      disabled={snowballBusy !== null}
                      onClick={() =>
                        void handleSnowball('backward', {
                          paperKeys: [selectedNode.paperKey],
                          label: `add-${selectedNode.paperKey}`,
                        })
                      }
                      className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-medium"
                    >
                      <Plus className="w-3 h-3" />
                      PRISMA
                    </button>
                  )}
                </div>
              </section>
            )}

            {showMissingDrawer && (
              <section className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-ink-muted">
                    Find Missing Key Papers
                  </h4>
                  <span className="font-mono tabular-nums text-[10.5px] text-signal-warn">
                    {missingPapers.length}
                  </span>
                </div>
                {missingPapers.length === 0 ? (
                  <p className="text-[11.5px] text-ink-muted p-3 rounded-xl bg-desk border border-hairline">
                    No uncollected key papers detected yet. Build or expand the graph to surface frequently co-cited references missing from your library.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {missingPapers.slice(0, 12).map((paper) => (
                      <div
                        key={paper.paperKey}
                        className="rounded-xl border border-hairline bg-desk p-2.5 space-y-1.5"
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedKey(paper.paperKey)}
                          className="text-left text-[12px] font-semibold text-ink hover:text-accent leading-snug"
                        >
                          {paper.title}
                        </button>
                        <p className="text-[10.5px] text-ink-secondary leading-relaxed">
                          {paper.rationale}
                        </p>
                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          <span className="font-mono tabular-nums text-[10px] text-ink-muted">
                            {paper.year ?? 'n.d.'} · {paper.citationCount.toLocaleString('en-US')} cites
                          </span>
                          <button
                            type="button"
                            disabled={snowballBusy !== null}
                            onClick={() =>
                              void handleSnowball('backward', {
                                paperKeys: [paper.paperKey],
                                label: `missing-${paper.paperKey}`,
                              })
                            }
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-paper border border-hairline-strong text-[10.5px] font-medium text-ink hover:border-accent hover:text-accent disabled:opacity-50"
                          >
                            <Plus className="w-2.5 h-2.5" />
                            Add to PRISMA
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}
          </aside>
        )}
      </div>
    </div>
  );
});

export default CitationGraphView;
