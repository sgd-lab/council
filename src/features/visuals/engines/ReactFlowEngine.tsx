import { sanitizeDownloadSlug, triggerBlobDownload, triggerDataUrlDownload } from '../../../council/downloadHelper';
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
import { Download, FileCode2, Maximize2, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { ReactFlowVisualSpec } from '../schemas';
import { buildPrismaFlowSpec } from '../schemas';
import type { VisualEngineProps } from '../registry';
import { computeElkGraphLayout, type PositionedReactFlowNode } from '../elkLayout';
import { resolveSwissThemeTokens, type SwissThemeTokens } from '../echartsTheme';
import { useVisualTheme } from '../visualTheme';

export { buildPrismaFlowSpec };

type RFNodeTone = 'primary' | 'accent' | 'neutral' | 'constraint' | 'outcome';

interface SwissNodeData extends Record<string, unknown> {
  label: string;
  sublabel?: string;
  metric?: string;
  detail?: string;
  lane?: string;
  tone: RFNodeTone;
  sourceIds: string[];
  direction: 'LR' | 'TB';
  onInspectEvidence?: (evId: string) => void;
}

interface RfSelectionStore {
  get: () => string | null;
  set: (next: string | null) => void;
  subscribe: (listener: () => void) => () => void;
}

function createRfSelectionStore(): RfSelectionStore {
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

const SelectedRfNodeContext = createContext<RfSelectionStore | null>(null);

function useIsRfNodeSelected(nodeId: string): boolean {
  const store = useContext(SelectedRfNodeContext);
  const subscribe = useCallback(
    (onStoreChange: () => void) => (store ? store.subscribe(onStoreChange) : () => {}),
    [store],
  );
  const getSnapshot = useCallback(
    () => (store ? store.get() === nodeId : false),
    [store, nodeId],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

type SwissFlowNode = Node<SwissNodeData, 'swiss'>;

const TONE_STYLES: Record<
  RFNodeTone,
  { card: string; title: string; sub: string; metric: string; accent: string }
> = {
  primary: {
    card: 'bg-ink border-ink text-paper shadow-sm',
    title: 'text-paper',
    sub: 'text-paper/70',
    metric: 'text-accent-bright',
    accent: 'bg-accent',
  },
  accent: {
    card: 'bg-paper border-accent/45 text-ink shadow-xs',
    title: 'text-ink',
    sub: 'text-ink-muted',
    metric: 'text-accent',
    accent: 'bg-accent',
  },
  constraint: {
    card: 'bg-paper border-signal-warn/50 text-ink shadow-xs',
    title: 'text-ink',
    sub: 'text-ink-muted',
    metric: 'text-signal-warn',
    accent: 'bg-signal-warn',
  },
  outcome: {
    card: 'bg-paper border-signal-done/45 text-ink shadow-xs',
    title: 'text-ink',
    sub: 'text-ink-muted',
    metric: 'text-signal-done',
    accent: 'bg-signal-done',
  },
  neutral: {
    card: 'bg-paper border-hairline-strong text-ink shadow-xs',
    title: 'text-ink',
    sub: 'text-ink-muted',
    metric: 'text-ink-secondary',
    accent: 'bg-ink-faint',
  },
};

const SwissCustomNode = memo(function SwissCustomNode({ id, data }: NodeProps<SwissFlowNode>) {
  const style = TONE_STYLES[data.tone] ?? TONE_STYLES.neutral;
  const isLR = data.direction === 'LR';
  const isSelectedNode = useIsRfNodeSelected(id);

  return (
    <div
      className={`relative w-[228px] rounded-xl border px-3.5 py-2.5 transition-all duration-150 ${style.card} ${
        isSelectedNode ? 'ring-2 ring-accent/35' : ''
      }`}
    >
      <Handle
        type="target"
        position={isLR ? Position.Left : Position.Top}
        className="!w-2 !h-2 !bg-ink-muted !border-paper !border"
      />

      {data.tone !== 'primary' && (
        <span
          aria-hidden="true"
          className={`absolute inset-x-3 top-0 h-[2px] rounded-b-full ${style.accent}`}
        />
      )}

      {data.lane && (
        <div
          className={`text-[9.5px] font-mono uppercase tracking-[0.07em] truncate mb-0.5 ${
            data.tone === 'primary' ? 'text-paper/55' : 'text-ink-faint'
          }`}
        >
          {data.lane}
        </div>
      )}

      <div className={`text-[12.5px] font-semibold leading-snug truncate ${style.title}`}>
        {data.label}
      </div>

      {data.sublabel && (
        <div className={`text-[11px] leading-snug truncate mt-0.5 ${style.sub}`}>
          {data.sublabel}
        </div>
      )}

      {(data.metric || data.sourceIds.length > 0) && (
        <div
          className={`mt-2 pt-1.5 border-t flex items-center justify-between gap-2 text-[10.5px] font-mono tabular-nums ${
            data.tone === 'primary' ? 'border-paper/15' : 'border-hairline'
          }`}
        >
          <span className={`font-semibold truncate ${style.metric}`}>{data.metric || ''}</span>
          {data.sourceIds.length > 0 && (
            <span className={data.tone === 'primary' ? 'text-paper/60' : 'text-ink-faint'}>
              {data.sourceIds.map((id) => `[${id.replace(/^ev-/i, '')}]`).join(' ')}
            </span>
          )}
        </div>
      )}

      <Handle
        type="source"
        position={isLR ? Position.Right : Position.Bottom}
        className="!w-2 !h-2 !bg-accent !border-paper !border"
      />
    </div>
  );
});

const NODE_TYPES = { swiss: SwissCustomNode };

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildExportSvgString(
  spec: ReactFlowVisualSpec,
  positions: Record<string, PositionedReactFlowNode>,
  theme: SwissThemeTokens,
  forPrint = false,
): string {
  const boxes = Object.values(positions);
  if (boxes.length === 0) return '';
  const pad = 32;
  const minX = Math.min(...boxes.map((b) => b.x));
  const minY = Math.min(...boxes.map((b) => b.y));
  const maxX = Math.max(...boxes.map((b) => b.x + b.width));
  const maxY = Math.max(...boxes.map((b) => b.y + b.height));
  const viewW = Math.max(320, maxX - minX + pad * 2);
  const viewH = Math.max(160, maxY - minY + pad * 2);
  const ox = pad - minX;
  const oy = pad - minY;
  const isLR = spec.direction !== 'TB';

  const edgesSvg = spec.edges
    .map((e) => {
      const s = positions[e.source];
      const t = positions[e.target];
      if (!s || !t) return '';
      const x1 = (isLR ? s.x + s.width : s.x + s.width / 2) + ox;
      const y1 = (isLR ? s.y + s.height / 2 : s.y + s.height) + oy;
      const x2 = (isLR ? t.x : t.x + t.width / 2) + ox;
      const y2 = (isLR ? t.y + t.height / 2 : t.y) + oy;
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const d = isLR
        ? `M ${x1} ${y1} L ${mx} ${y1} L ${mx} ${y2} L ${x2} ${y2}`
        : `M ${x1} ${y1} L ${x1} ${my} L ${x2} ${my} L ${x2} ${y2}`;
      const dash = e.dashed ? ' stroke-dasharray="5 4"' : '';
      const lblW = e.label ? Math.max(32, e.label.length * 6.5 + 12) : 0;
      const lbl = e.label
        ? `<rect x="${mx - lblW / 2}" y="${my - 17}" width="${lblW}" height="16" rx="4" fill="${theme.paper}" stroke="${theme.hairline}" stroke-width="0.8"/><text x="${mx}" y="${my - 6}" text-anchor="middle" font-size="10" font-family="monospace" fill="${theme.inkSecondary}">${escapeXml(e.label)}</text>`
        : '';
      return `<path d="${d}" fill="none" stroke="${theme.inkMuted}" stroke-width="1.6"${dash} marker-end="url(#rf-exp-arrow)"/>${lbl}`;
    })
    .join('');

  const nodesSvg = spec.nodes
    .map((n) => {
      const b = positions[n.id];
      if (!b) return '';
      const isPrimary = n.tone === 'primary';
      const fill = isPrimary ? theme.ink : theme.paper;
      const stroke = isPrimary
        ? theme.ink
        : n.tone === 'accent'
          ? theme.accent
          : n.tone === 'constraint'
            ? theme.ochre
            : n.tone === 'outcome'
              ? theme.forest
              : theme.hairlineStrong;
      const titleFill = isPrimary ? theme.paper : theme.ink;
      const subFill = isPrimary ? theme.paper : theme.inkMuted;
      const subOpacity = isPrimary ? ' fill-opacity="0.78"' : '';
      const metricFill = isPrimary ? theme.accentBright : theme.accent;
      const srcLabel =
        n.sourceIds && n.sourceIds.length > 0
          ? n.sourceIds.map((id) => `[${id.replace(/^ev-/i, '')}]`).join(' ')
          : '';
      const trunc = (txt: string, maxChars: number) =>
        txt.length > maxChars ? `${txt.slice(0, maxChars - 1)}…` : txt;
      return `<g transform="translate(${b.x + ox},${b.y + oy})">
        <rect width="${b.width}" height="${b.height}" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="1.35"/>
        <text x="14" y="28" font-size="12.5" font-weight="600" font-family="system-ui,-apple-system,sans-serif" fill="${titleFill}">${escapeXml(trunc(n.label, 30))}</text>
        ${n.sublabel ? `<text x="14" y="47" font-size="11" font-family="system-ui,-apple-system,sans-serif" fill="${subFill}"${subOpacity}>${escapeXml(trunc(n.sublabel, 34))}</text>` : ''}
        ${n.metric ? `<text x="14" y="${b.height - 14}" font-size="10.5" font-weight="600" font-family="monospace" fill="${metricFill}">${escapeXml(trunc(n.metric, 28))}</text>` : ''}
        ${srcLabel ? `<text x="${b.width - 12}" y="${b.height - 14}" text-anchor="end" font-size="9.5" font-family="monospace" fill="${subFill}"${subOpacity}>${escapeXml(srcLabel)}</text>` : ''}
      </g>`;
    })
    .join('');

  const sizeAttrs = forPrint
    ? `style="width:100%;height:auto;max-height:180mm;display:block" viewBox="0 0 ${viewW} ${viewH}"`
    : `width="${viewW}" height="${viewH}" viewBox="0 0 ${viewW} ${viewH}"`;

  return `<svg xmlns="http://www.w3.org/2000/svg" ${sizeAttrs}>
    <rect width="100%" height="100%" rx="8" fill="${forPrint ? '#F8FAFC' : theme.desk}"/>
    <defs><marker id="rf-exp-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="${theme.inkMuted}"/></marker></defs>
    ${edgesSvg}${nodesSvg}
  </svg>`;
}

function triggerDownload(blob: Blob, filename: string): void {
  triggerBlobDownload(blob, filename || 'diagram.svg');
}

function ReactFlowInner({ spec, onInspectEvidence }: VisualEngineProps<ReactFlowVisualSpec>) {
  const { fitView, zoomIn, zoomOut } = useReactFlow();
  const visualTheme = useVisualTheme();
  const [positions, setPositions] = useState<Record<string, PositionedReactFlowNode>>({});
  const [layoutReady, setLayoutReady] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const selectionStoreRef = useRef<RfSelectionStore | null>(null);
  if (selectionStoreRef.current === null) {
    selectionStoreRef.current = createRfSelectionStore();
  }
  useEffect(() => {
    selectionStoreRef.current?.set(selectedNodeId);
  }, [selectedNodeId]);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    setLayoutReady(false);
    let cancelled = false;

    void computeElkGraphLayout(spec)
      .then((res) => {
        if (cancelled || !mountedRef.current) return;
        setPositions(res.positions);
        setLayoutReady(true);
      })
      .catch(() => {
        if (cancelled || !mountedRef.current) return;
        setLayoutReady(true);
      });

    return () => {
      cancelled = true;
      mountedRef.current = false;
    };
  }, [spec]);

  useEffect(() => {
    if (!layoutReady) return;
    const t = window.setTimeout(() => {
      void fitView({ padding: 0.16, duration: 220 });
    }, 40);
    return () => window.clearTimeout(t);
  }, [layoutReady, fitView]);

  const rfNodes: SwissFlowNode[] = useMemo(() => {
    return spec.nodes.map((n, idx) => {
      const pos = positions[n.id];
      return {
        id: n.id,
        type: 'swiss',
        position: pos
          ? { x: pos.x, y: pos.y }
          : { x: (idx % 3) * 280, y: Math.floor(idx / 3) * 130 },
        data: {
          label: n.label,
          sublabel: n.sublabel,
          metric: n.metric,
          detail: n.detail,
          lane: n.lane,
          tone: n.tone ?? 'neutral',
          sourceIds: n.sourceIds ?? [],
          direction: spec.direction ?? 'LR',
          onInspectEvidence,
        },
        draggable: false,
      };
    });
  }, [spec.nodes, spec.direction, positions, onInspectEvidence]);

  const rfEdges: Edge[] = useMemo(() => {
    const validIds = new Set(spec.nodes.map((n) => n.id));
    return spec.edges
      .filter((e) => e.source !== e.target && validIds.has(e.source) && validIds.has(e.target))
      .map((e, idx) => {
        const isHighlighted =
          selectedNodeId !== null &&
          (e.source === selectedNodeId || e.target === selectedNodeId);
        const stroke = isHighlighted ? 'var(--c-accent)' : 'var(--c-ink-muted)';
        return {
          id: e.id ?? `e-${idx}-${e.source}-${e.target}`,
          source: e.source,
          target: e.target,
          type: 'smoothstep',
          animated: Boolean(e.animated),
          label: e.label,
          labelStyle: {
            fill: isHighlighted ? 'var(--c-accent)' : 'var(--c-ink-muted)',
            fontSize: 10,
            fontFamily: 'var(--font-mono)',
            fontWeight: 500,
          },
          labelBgStyle: {
            fill: 'var(--c-desk)',
            fillOpacity: 0.94,
          },
          labelBgPadding: [5, 3] as [number, number],
          labelBgBorderRadius: 4,
          style: {
            stroke,
            strokeWidth: isHighlighted ? 2.1 : 1.45,
            strokeDasharray: e.dashed ? '5 4' : undefined,
            opacity: selectedNodeId && !isHighlighted ? 0.35 : 0.92,
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: stroke,
            width: 15,
            height: 15,
          },
        };
      });
  }, [spec.edges, spec.nodes, selectedNodeId]);

  const selectedSpecNode = useMemo(
    () => spec.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [spec.nodes, selectedNodeId],
  );

  const handleExportSvg = useCallback(() => {
    const svgStr = buildExportSvgString(spec, positions, visualTheme);
    if (!svgStr) return;
    const slug = sanitizeDownloadSlug(spec.title, 'diagram');
    triggerDownload(new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' }), `${slug}.svg`);
  }, [spec, positions, visualTheme]);

  const handleExportPng = useCallback(() => {
    const svgStr = buildExportSvgString(spec, positions, visualTheme);
    if (!svgStr) return;
    const img = new Image();
    const svgBlob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    img.onload = () => {
      if (!img.width || !img.height) {
        URL.revokeObjectURL(url);
        return;
      }
      const scale = Math.min(2, 4096 / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0);
        canvas.toBlob((pngBlob) => {
          if (pngBlob) {
            const slug = sanitizeDownloadSlug(spec.title, 'diagram');
            triggerDownload(pngBlob, `${slug}.png`);
          }
        }, 'image/png');
      }
      URL.revokeObjectURL(url);
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  }, [spec, positions, visualTheme]);

  const canvasHeight = spec.height ?? 380;
  const printSvgHtml = useMemo(
    () => buildExportSvgString(spec, positions, resolveSwissThemeTokens('light'), true),
    [spec, positions],
  );

  return (
    <div className="bg-desk print:bg-white">
      <div className="print-hide px-4 py-2 bg-paper border-b border-hairline flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="font-mono text-ink-muted">
          ELK Auto-Layout · {spec.nodes.length} nodes · {spec.edges.length} edges
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void zoomOut({ duration: 160 })}
            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center justify-center p-1 rounded-md text-[11px]"
            aria-label="Zoom out diagram"
            title="Zoom out"
          >
            <ZoomOut className="w-3 h-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => void zoomIn({ duration: 160 })}
            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center justify-center p-1 rounded-md text-[11px]"
            aria-label="Zoom in diagram"
            title="Zoom in"
          >
            <ZoomIn className="w-3 h-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => void fitView({ padding: 0.16, duration: 220 })}
            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium"
            title="Zoom to fit graph"
          >
            <Maximize2 className="w-3 h-3" aria-hidden="true" />
            Fit
          </button>
          <button
            type="button"
            onClick={handleExportSvg}
            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium"
            title="Export vector SVG"
          >
            <FileCode2 className="w-3 h-3" aria-hidden="true" />
            SVG
          </button>
          <button
            type="button"
            onClick={handleExportPng}
            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium"
            title="Export high-resolution PNG"
          >
            <Download className="w-3 h-3" aria-hidden="true" />
            PNG
          </button>
        </div>
      </div>

      <div style={{ height: canvasHeight }} className="print-hide w-full relative">
        <SelectedRfNodeContext.Provider value={selectionStoreRef.current}>
          <ReactFlow
            nodes={rfNodes}
            edges={rfEdges}
            nodeTypes={NODE_TYPES}
            onlyRenderVisibleElements
            onNodeClick={(_evt, node) =>
              setSelectedNodeId((prev) => (prev === node.id ? null : node.id))
            }
            onPaneClick={() => setSelectedNodeId(null)}
            fitView
            fitViewOptions={{ padding: 0.16 }}
            minZoom={0.35}
            maxZoom={1.8}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable
            proOptions={{ hideAttribution: false }}
          >
            <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="var(--c-hairline-strong)" />
          </ReactFlow>
        </SelectedRfNodeContext.Provider>
      </div>

      {printSvgHtml ? (
        <div
          data-testid="reactflow-print-svg"
          className="hidden print:block p-4 bg-white"
          dangerouslySetInnerHTML={{ __html: printSvgHtml }}
        />
      ) : null}

      {selectedSpecNode && (
        <div className="print-hide px-5 py-3.5 bg-paper border-t border-hairline flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-semibold text-ink">
                {selectedSpecNode.label}
              </span>
              {selectedSpecNode.metric && (
                <span className="font-mono text-[11.5px] font-semibold text-accent tabular-nums">
                  · {selectedSpecNode.metric}
                </span>
              )}
              {selectedSpecNode.lane && (
                <span className="font-mono text-[11px] text-ink-muted">
                  · {selectedSpecNode.lane}
                </span>
              )}
            </div>
            <p className="text-[12.5px] text-ink-secondary leading-relaxed m-0">
              {selectedSpecNode.detail || selectedSpecNode.sublabel || 'Connected architecture stage.'}
            </p>
            {selectedSpecNode.sourceIds.length > 0 && onInspectEvidence && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {selectedSpecNode.sourceIds.map((evId) => (
                  <button
                    key={evId}
                    type="button"
                    onClick={() => onInspectEvidence(evId)}
                    className="font-mono text-[11px] px-2 py-0.5 rounded bg-recessed hover:bg-ink hover:text-paper text-ink-secondary transition-colors"
                  >
                    Inspect [{evId}]
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => setSelectedNodeId(null)}
            aria-label="Close node detail"
            className="text-ink-faint hover:text-ink p-1"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

export function ReactFlowEngine(props: VisualEngineProps<ReactFlowVisualSpec>) {
  return (
    <ReactFlowProvider>
      <ReactFlowInner {...props} />
    </ReactFlowProvider>
  );
}
