import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  GitBranch,
  ListTree,
  Loader2,
  Pause,
  Play,
  Plus,
  Radio,
  RotateCcw,
  Send,
  ShieldCheck,
  Table2,
  Terminal,
  Zap,
} from 'lucide-react';
import type { CouncilSession, ModelCatalogEntry } from '../council/types';
import {
  buildOrchestrationSnapshot,
  type NodeVisualTone,
  type OrchestrationEventKind,
  type OrchestrationNodeState,
  type OrchestrationPipe,
  type OrchestrationPipeKind,
} from '../council/orchestrationGraph';
import { ChessPieceIcon } from './ChessPieceIcon';
import { SiteLogo } from './SiteLogo';

export interface LiveOrchestrationGraphProps {
  session: CouncilSession;
  models?: ModelCatalogEntry[];
  onOpenPieceByName: (name: string) => void;
  onJumpToSeq: (seq: number) => void;
  onOpenSpawnModal?: () => void;
  onRunMonitorTick?: () => Promise<void>;
  onRunPieceTurn?: (name: string) => Promise<void>;
  onSwitchPieceModel?: (name: string, model: string) => Promise<void>;
  onSendDirective?: (text: string, channel: string) => Promise<void>;
  onWakeAllPieces?: () => Promise<void>;
  onRunCitationAudit?: () => Promise<void>;
  monitorBusy?: boolean;
  auditBusy?: boolean;
  wakeAllBusy?: boolean;
}

type OrchestrationViewMode = 'topology' | 'matrix' | 'timeline';

interface NodeBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
}

interface StageGeometry {
  width: number;
  height: number;
  boxes: Record<string, NodeBox>;
}

const PIPE_STYLES: Record<OrchestrationPipeKind, { stroke: string; dash?: string }> = {
  dispatch: { stroke: '#1D4ED8' },
  done: { stroke: '#15803D' },
  evidence: { stroke: '#64748B' },
  handoff: { stroke: '#B45309', dash: '5 4' },
  flag: { stroke: '#B91C1C', dash: '4 3' },
};

const EVENT_META: Record<OrchestrationEventKind, { text: string; label: string }> = {
  dispatch: { text: 'text-[#1D4ED8]', label: 'Dispatch' },
  done: { text: 'text-[#15803D]', label: 'Completed' },
  handoff: { text: 'text-[#525A6A]', label: 'Handoff' },
  flag: { text: 'text-[#B45309]', label: 'Audit flag' },
  alert: { text: 'text-[#B91C1C]', label: 'Alert' },
};

const TONE_META: Record<NodeVisualTone, { text: string; border: string; ring: string }> = {
  working: { text: 'text-[#1D4ED8]', border: 'border-[#1D4ED8]/55', ring: 'ring-[#1D4ED8]/15' },
  done: { text: 'text-[#15803D]', border: 'border-[#DDE2EA]', ring: 'ring-[#111317]/10' },
  flagged: { text: 'text-[#B45309]', border: 'border-[#D97706]/50', ring: 'ring-[#D97706]/15' },
  stalled: { text: 'text-[#B91C1C]', border: 'border-[#B91C1C]/50', ring: 'ring-[#B91C1C]/15' },
  stopped: { text: 'text-[#6C7486]', border: 'border-[#E4E7EC]', ring: 'ring-[#111317]/10' },
  queued: { text: 'text-[#6C7486]', border: 'border-[#E4E7EC]', ring: 'ring-[#111317]/10' },
};

const ROLE_DISPLAY: Record<string, string> = {
  coordinator: 'Coordinator',
  strategist: 'Strategist',
  scout: 'Research Scout',
  extractor: 'Data Extractor',
  author: 'Lead Author',
  auditor: 'Citation Auditor',
  monitor: 'Health Monitor',
  narrator: 'Silent Narrator',
};

function safeHost(rawUrl: string): string {
  if (rawUrl.startsWith('vault://')) return 'Knowledge Vault';
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '');
  } catch {
    return rawUrl;
  }
}

function buildOrthogonalBusPath(
  x0: number,
  y0: number,
  midY: number,
  x1: number,
  y1: number,
  maxRadius = 10,
): string {
  const dx = x1 - x0;
  if (Math.abs(dx) < 3) {
    return `M ${x0.toFixed(1)} ${y0.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  }

  const dy1 = midY - y0;
  const dy2 = y1 - midY;
  const r = Math.min(maxRadius, Math.abs(dx) / 2, Math.abs(dy1) / 2, Math.abs(dy2) / 2);

  if (r < 2) {
    return `M ${x0.toFixed(1)} ${y0.toFixed(1)} L ${x0.toFixed(1)} ${midY.toFixed(1)} L ${x1.toFixed(1)} ${midY.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  }

  const dirX = dx > 0 ? 1 : -1;
  const dirY1 = dy1 >= 0 ? 1 : -1;
  const dirY2 = dy2 >= 0 ? 1 : -1;

  const p1y = midY - dirY1 * r;
  const p2x = x0 + dirX * r;
  const p3x = x1 - dirX * r;
  const p4y = midY + dirY2 * r;

  return [
    `M ${x0.toFixed(1)} ${y0.toFixed(1)}`,
    `L ${x0.toFixed(1)} ${p1y.toFixed(1)}`,
    `Q ${x0.toFixed(1)} ${midY.toFixed(1)} ${p2x.toFixed(1)} ${midY.toFixed(1)}`,
    `L ${p3x.toFixed(1)} ${midY.toFixed(1)}`,
    `Q ${x1.toFixed(1)} ${midY.toFixed(1)} ${x1.toFixed(1)} ${p4y.toFixed(1)}`,
    `L ${x1.toFixed(1)} ${y1.toFixed(1)}`,
  ].join(' ');
}

function gridColsClass(count: number): string {
  if (count <= 1) return 'grid-cols-1 max-w-[360px] mx-auto';
  if (count === 2) return 'grid-cols-1 sm:grid-cols-2 max-w-[740px] mx-auto';
  if (count === 3) return 'grid-cols-1 sm:grid-cols-3 max-w-[980px] mx-auto';
  return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4';
}

export function LiveOrchestrationGraph({
  session,
  models = [],
  onOpenPieceByName,
  onJumpToSeq,
  onOpenSpawnModal,
  onRunMonitorTick,
  onRunPieceTurn,
  onSwitchPieceModel,
  onSendDirective,
  onWakeAllPieces,
  onRunCitationAudit,
  monitorBusy,
  auditBusy,
  wakeAllBusy,
}: LiveOrchestrationGraphProps) {
  const [viewMode, setViewMode] = useState<OrchestrationViewMode>('topology');
  const [replaySeq, setReplaySeq] = useState<number | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [runningPieceName, setRunningPieceName] = useState<string | null>(null);
  const [directiveText, setDirectiveText] = useState('');
  const [directiveBusy, setDirectiveBusy] = useState(false);
  const [directiveFeedback, setDirectiveFeedback] = useState<string | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const [geometry, setGeometry] = useState<StageGeometry>({
    width: 0,
    height: 0,
    boxes: {},
  });

  const snapshot = useMemo(
    () => buildOrchestrationSnapshot(session, replaySeq),
    [session, replaySeq],
  );

  const [selectedId, setSelectedId] = useState<string>(snapshot.defaultSelectedId);

  useEffect(() => {
    setReplaySeq(null);
    setIsPlaying(false);
    setDirectiveText('');
    setDirectiveFeedback(null);
  }, [session.id]);

  useEffect(() => {
    const isActuallyLive =
      session.orchestrationStage === 'planning' ||
      session.orchestrationStage === 'researching' ||
      session.orchestrationStage === 'synthesizing' ||
      session.members.some((m) => m.state === 'working');
    if (isActuallyLive) {
      setReplaySeq(null);
      setIsPlaying(false);
    }
  }, [session.orchestrationStage, session.members]);

  useEffect(() => {
    const exists = snapshot.allNodes.some((n) => n.id === selectedId);
    if (!exists && snapshot.defaultSelectedId) {
      setSelectedId(snapshot.defaultSelectedId);
    }
  }, [snapshot.allNodes, snapshot.defaultSelectedId, selectedId]);

  useEffect(() => {
    if (!isPlaying || snapshot.timeline.length === 0) return;
    const timer = window.setInterval(() => {
      setReplaySeq((prev) => {
        const idx =
          prev === null ? -1 : snapshot.timeline.findIndex((ev) => ev.seq === prev);
        const nextIdx = idx + 1;
        if (nextIdx >= snapshot.timeline.length) {
          setIsPlaying(false);
          return snapshot.timeline[snapshot.timeline.length - 1].seq;
        }
        return snapshot.timeline[nextIdx].seq;
      });
    }, 1250);
    return () => window.clearInterval(timer);
  }, [isPlaying, snapshot.timeline]);

  useEffect(() => {
    if (!snapshot.isReplayMode || !snapshot.activeEvent) return;
    const candidate =
      snapshot.activeEvent.kind === 'dispatch' && snapshot.activeEvent.targets[0]
        ? snapshot.activeEvent.targets[0]
        : snapshot.activeEvent.from;
    if (snapshot.allNodes.some((n) => n.id === candidate)) {
      setSelectedId(candidate);
    }
  }, [snapshot.isReplayMode, snapshot.activeEvent, snapshot.allNodes]);

  const measureStage = useCallback(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const stageRect = stageEl.getBoundingClientRect();
    if (stageRect.width === 0 || stageRect.height === 0) return;

    const boxes: Record<string, NodeBox> = {};
    const nodeEls = stageEl.querySelectorAll<HTMLElement>('[data-node-id]');
    nodeEls.forEach((el) => {
      const id = el.dataset.nodeId;
      if (!id) return;
      const r = el.getBoundingClientRect();
      const left = r.left - stageRect.left;
      const top = r.top - stageRect.top;
      boxes[id] = {
        left,
        top,
        right: left + r.width,
        bottom: top + r.height,
        width: r.width,
        height: r.height,
        cx: left + r.width / 2,
        cy: top + r.height / 2,
      };
    });

    setGeometry((prev) => {
      const prevKeys = Object.keys(prev.boxes);
      const nextKeys = Object.keys(boxes);
      if (
        Math.abs(prev.width - stageRect.width) < 0.5 &&
        Math.abs(prev.height - stageRect.height) < 0.5 &&
        prevKeys.length === nextKeys.length &&
        nextKeys.every(
          (k) =>
            prev.boxes[k] &&
            Math.abs(prev.boxes[k].left - boxes[k].left) < 0.5 &&
            Math.abs(prev.boxes[k].top - boxes[k].top) < 0.5 &&
            Math.abs(prev.boxes[k].width - boxes[k].width) < 0.5 &&
            Math.abs(prev.boxes[k].height - boxes[k].height) < 0.5,
        )
      ) {
        return prev;
      }
      return { width: stageRect.width, height: stageRect.height, boxes };
    });
  }, []);

  useLayoutEffect(() => {
    if (viewMode !== 'topology') return;
    measureStage();
    const stageEl = stageRef.current;
    if (!stageEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measureStage());
    ro.observe(stageEl);
    return () => ro.disconnect();
  }, [
    viewMode,
    measureStage,
    snapshot.tier1Nodes.length,
    snapshot.tier2Nodes.length,
    snapshot.coordinator?.id,
  ]);

  const selectedNode: OrchestrationNodeState | null =
    snapshot.allNodes.find((n) => n.id === selectedId) ?? snapshot.allNodes[0] ?? null;

  const focusId = hoveredId || selectedNode?.id || null;

  const handleTogglePlay = () => {
    if (snapshot.timeline.length === 0) return;
    if (isPlaying) {
      setIsPlaying(false);
      return;
    }
    const lastSeq = snapshot.timeline[snapshot.timeline.length - 1].seq;
    if (replaySeq === null || replaySeq >= lastSeq) {
      setReplaySeq(snapshot.timeline[0].seq);
    }
    setIsPlaying(true);
  };

  const handleResetLive = () => {
    setIsPlaying(false);
    setReplaySeq(null);
  };

  const handleCopyPrompt = async () => {
    if (!selectedNode?.coordinatorPrompt) return;
    try {
      await navigator.clipboard.writeText(selectedNode.coordinatorPrompt);
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleQuickRunTurn = async (pieceName: string) => {
    if (!onRunPieceTurn) return;
    setRunningPieceName(pieceName);
    try {
      await onRunPieceTurn(pieceName);
    } finally {
      setRunningPieceName(null);
    }
  };

  const handleDirectiveSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedNode || !onSendDirective) return;
    const cleaned = directiveText.trim();
    if (!cleaned) return;
    setDirectiveBusy(true);
    setDirectiveFeedback(null);
    try {
      const targetChannel = selectedNode.member.channels[0]?.replace(/^#/, '') || 'main';
      const prefixed = cleaned.startsWith(`@${selectedNode.member.name}`)
        ? cleaned
        : `@${selectedNode.member.name} ${cleaned}`;
      await onSendDirective(prefixed, targetChannel);
      setDirectiveText('');
      setDirectiveFeedback(`Dispatched to @${selectedNode.member.name} on #${targetChannel}.`);
    } catch (err) {
      setDirectiveFeedback(err instanceof Error ? err.message : 'Unable to send directive.');
    } finally {
      setDirectiveBusy(false);
    }
  };

  const renderedCircuit = useMemo(() => {
    const { boxes } = geometry;
    if (Object.keys(boxes).length === 0) {
      return {
        paths: [] as Array<{
          pipe: OrchestrationPipe;
          d: string;
          isHighlighted: boolean;
          showArrow: boolean;
        }>,
        evidenceBusY: null as number | null,
        evidenceBusCenterX: null as number | null,
      };
    }

    const coordBox = snapshot.coordinator ? boxes[snapshot.coordinator.id] : undefined;
    const tier1Boxes = snapshot.tier1Nodes
      .map((n) => boxes[n.id])
      .filter((b): b is NodeBox => Boolean(b));
    const tier2Boxes = snapshot.tier2Nodes
      .map((n) => boxes[n.id])
      .filter((b): b is NodeBox => Boolean(b));

    const minTier1Top = tier1Boxes.length > 0 ? Math.min(...tier1Boxes.map((b) => b.top)) : null;
    const maxTier1Bottom =
      tier1Boxes.length > 0 ? Math.max(...tier1Boxes.map((b) => b.bottom)) : null;
    const minTier2Top = tier2Boxes.length > 0 ? Math.min(...tier2Boxes.map((b) => b.top)) : null;
    const maxTier2Bottom =
      tier2Boxes.length > 0 ? Math.max(...tier2Boxes.map((b) => b.bottom)) : null;

    const dispatchBusY =
      coordBox && minTier1Top !== null
        ? coordBox.bottom + (minTier1Top - coordBox.bottom) * 0.36
        : null;
    const doneBusY =
      coordBox && minTier1Top !== null
        ? coordBox.bottom + (minTier1Top - coordBox.bottom) * 0.68
        : null;
    const evidenceBusY =
      maxTier1Bottom !== null && minTier2Top !== null
        ? maxTier1Bottom + (minTier2Top - maxTier1Bottom) * 0.5
        : null;

    const evidencePipes = snapshot.pipes.filter((p) => p.lane === 'tier1-to-tier2');
    const evidenceBusCenterX =
      evidencePipes.length > 0 && geometry.width > 0 ? geometry.width / 2 : null;

    const paths: Array<{
      pipe: OrchestrationPipe;
      d: string;
      isHighlighted: boolean;
      showArrow: boolean;
    }> = [];

    for (const pipe of snapshot.pipes) {
      const src = boxes[pipe.from];
      const dst = boxes[pipe.to];
      if (!src || !dst) continue;

      const isHighlighted =
        pipe.isActivePulse ||
        (focusId !== null && (pipe.from === focusId || pipe.to === focusId));

      if (pipe.lane === 'tier0-to-tier1' && dispatchBusY !== null) {
        paths.push({
          pipe,
          d: buildOrthogonalBusPath(src.cx - 18, src.bottom, dispatchBusY, dst.cx - 16, dst.top, 10),
          isHighlighted,
          showArrow: true,
        });
      } else if (pipe.lane === 'tier1-to-tier0' && doneBusY !== null) {
        paths.push({
          pipe,
          d: buildOrthogonalBusPath(src.cx + 16, src.top, doneBusY, dst.cx + 18, dst.bottom, 10),
          isHighlighted,
          showArrow: true,
        });
      } else if (pipe.lane === 'tier0-to-tier2') {
        const midY = src.bottom + (dst.top - src.bottom) * 0.5;
        paths.push({
          pipe,
          d: buildOrthogonalBusPath(src.cx, src.bottom, midY, dst.cx, dst.top, 10),
          isHighlighted,
          showArrow: true,
        });
      } else if (pipe.lane === 'tier1-to-tier2' && evidenceBusY !== null) {
        paths.push({
          pipe,
          d: buildOrthogonalBusPath(src.cx, src.bottom, evidenceBusY, dst.cx, dst.top, 10),
          isHighlighted,
          showArrow: true,
        });
      } else if (pipe.lane === 'tier2-peer') {
        const sameRow = Math.abs(src.cy - dst.cy) < 28;
        if (sameRow) {
          const goingRight = dst.cx > src.cx;
          const horizGap = goingRight ? dst.left - src.right : src.left - dst.right;
          if (horizGap > 2 && horizGap < 84) {
            const yOffset = pipe.kind === 'flag' ? 12 : -10;
            const x0 = goingRight ? src.right + 1 : src.left - 1;
            const x1 = goingRight ? dst.left - 2 : dst.right + 2;
            const y = src.cy + yOffset;
            paths.push({
              pipe,
              d: `M ${x0.toFixed(1)} ${y.toFixed(1)} L ${x1.toFixed(1)} ${y.toFixed(1)}`,
              isHighlighted,
              showArrow: true,
            });
          } else if (maxTier2Bottom !== null) {
            const railY = maxTier2Bottom + (pipe.kind === 'flag' ? 24 : 15);
            const x0 = src.cx + (goingRight ? 12 : -12);
            const x1 = dst.cx + (goingRight ? -12 : 12);
            paths.push({
              pipe,
              d: buildOrthogonalBusPath(x0, src.bottom, railY, x1, dst.bottom, 8),
              isHighlighted,
              showArrow: true,
            });
          }
        } else {
          const midY = src.bottom + (dst.top - src.bottom) * 0.5;
          paths.push({
            pipe,
            d: buildOrthogonalBusPath(src.cx, src.bottom, midY, dst.cx, dst.top, 8),
            isHighlighted,
            showArrow: true,
          });
        }
      }
    }

    return { paths, evidenceBusY, evidenceBusCenterX };
  }, [geometry, snapshot.coordinator, snapshot.tier1Nodes, snapshot.tier2Nodes, snapshot.pipes, focusId]);

  const activeStepIndex = snapshot.activeEvent
    ? snapshot.timeline.findIndex((ev) => ev.seq === snapshot.activeEvent!.seq)
    : -1;

  const vaultSourceCount = useMemo(
    () => session.evidence.filter((e) => e.provider === 'vault_rag').length,
    [session.evidence],
  );

  const renderNodeCard = (node: OrchestrationNodeState) => {
    const isCoordinator = node.tier === 0;
    const isSelected = selectedNode?.id === node.id;
    const toneMeta = TONE_META[node.tone];
    const isDimmedInReplay = snapshot.isReplayMode && !node.isDispatched;

    if (isCoordinator) {
      return (
        <button
          key={node.id}
          type="button"
          data-node-id={node.id}
          data-agent-node={node.id}
          aria-pressed={isSelected}
          onClick={() => setSelectedId(node.id)}
          onMouseEnter={() => setHoveredId(node.id)}
          onMouseLeave={() => setHoveredId((prev) => (prev === node.id ? null : prev))}
          className={`relative z-10 w-full max-w-[460px] mx-auto rounded-xl px-5 py-4 text-left transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] bg-[#111317] text-white ${
            isSelected
              ? 'ring-2 ring-[#1D4ED8] ring-offset-2 ring-offset-[#FAFBFD]'
              : 'hover:bg-[#191D24]'
          }`}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <ChessPieceIcon piece={node.member.chessPiece} className="w-4 h-4 text-white shrink-0" />
              <span className="text-[14px] font-semibold tracking-tight truncate">
                {node.member.name}
              </span>
              <span className="text-[12px] text-white/60 truncate hidden sm:inline">
                · {node.member.title}
              </span>
            </div>
            <span className="inline-flex items-center gap-1.5 text-[11.5px] font-mono text-white/85 shrink-0">
              {node.tone === 'working' && (
                <Loader2 className="w-3 h-3 animate-spin text-[#60A5FA]" aria-hidden="true" />
              )}
              {node.statusLabel}
            </span>
          </div>

          <p className="text-[12.5px] text-white/75 leading-relaxed mt-1.5 line-clamp-2">
            {node.activityLine}
          </p>

          <div className="mt-2.5 pt-2.5 border-t border-white/10 flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-white/60">
            <span className="truncate">{node.metricLabel}</span>
            <span className="truncate">{node.member.model}</span>
          </div>
        </button>
      );
    }

    return (
      <button
        key={node.id}
        type="button"
        data-node-id={node.id}
        data-agent-node={node.id}
        aria-pressed={isSelected}
        onClick={() => setSelectedId(node.id)}
        onMouseEnter={() => setHoveredId(node.id)}
        onMouseLeave={() => setHoveredId((prev) => (prev === node.id ? null : prev))}
        className={`relative z-10 w-full rounded-xl bg-white px-4 py-3.5 text-left border transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${
          isSelected
            ? 'border-[#1D4ED8] ring-2 ring-[#1D4ED8]/18'
            : `${toneMeta.border} hover:border-[#111317]/40`
        } ${isDimmedInReplay ? 'opacity-45' : 'opacity-100'}`}
      >
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <ChessPieceIcon
              piece={node.member.chessPiece}
              className="w-3.5 h-3.5 text-[#3F4654] shrink-0"
            />
            <span className="text-[13px] font-semibold text-[#111317] truncate">
              {node.member.name}
            </span>
          </div>

          <span
            className={`inline-flex items-center gap-1 text-[11px] font-mono font-medium shrink-0 ${toneMeta.text}`}
          >
            {node.tone === 'working' && (
              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
            )}
            {node.statusLabel}
          </span>
        </div>

        <p className="text-[12px] text-[#4B5563] leading-[1.45] mt-1.5 line-clamp-2 min-h-[2.9em]">
          {node.activityLine}
        </p>

        <div className="mt-2.5 pt-2 border-t border-[#F2F4F7] flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[#6C7486]">
          <span className="truncate">{node.metricLabel}</span>
          <span className="text-[#8A92A4] shrink-0 font-sans text-[11px]">
            {ROLE_DISPLAY[node.member.role] ?? node.member.role}
          </span>
        </div>
      </button>
    );
  };

  return (
    <section
      aria-labelledby="orchestration-graph-heading"
      className="paper-sheet rounded-2xl overflow-hidden"
    >
      {/* Unified Command Header + View Mode Switcher */}
      <div className="px-5 py-3.5 border-b border-[#EEF0F3] flex flex-wrap items-center justify-between gap-3 bg-white">
        <div className="min-w-0 flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
          <h2
            id="orchestration-graph-heading"
            className="text-[14.5px] font-semibold text-[#111317] tracking-tight"
          >
            Council Orchestration
          </h2>
          <span aria-hidden="true" className="text-[#D0D5DD]">
            ·
          </span>
          <span
            className={`inline-flex items-center gap-1.5 text-[12px] font-mono tabular-nums ${
              snapshot.isPipelineLive
                ? 'text-[#1D4ED8]'
                : snapshot.isReplayMode
                  ? 'text-[#111317]'
                  : 'text-[#15803D]'
            }`}
          >
            {snapshot.isPipelineLive && (
              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
            )}
            {snapshot.isPipelineLive
              ? `Executing live · ${snapshot.activeCount || 1} active`
              : snapshot.isReplayMode
                ? `Replay · Step ${activeStepIndex + 1} of ${snapshot.timeline.length}`
                : `${snapshot.doneCount} completed · ${snapshot.timeline.length} transmissions`}
          </span>
        </div>

        <div className="flex items-center gap-1 p-0.5 bg-[#F2F4F7] rounded-xl shrink-0" role="tablist" aria-label="Orchestration display mode">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'topology'}
            onClick={() => setViewMode('topology')}
            data-testid="orch-mode-topology"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium rounded-lg transition-colors whitespace-nowrap ${
              viewMode === 'topology'
                ? 'bg-white text-[#111317] shadow-xs'
                : 'text-[#525A6A] hover:text-[#111317]'
            }`}
          >
            <GitBranch className="w-3.5 h-3.5" aria-hidden="true" />
            Topology
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'matrix'}
            onClick={() => setViewMode('matrix')}
            data-testid="orch-mode-matrix"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium rounded-lg transition-colors whitespace-nowrap ${
              viewMode === 'matrix'
                ? 'bg-white text-[#111317] shadow-xs'
                : 'text-[#525A6A] hover:text-[#111317]'
            }`}
          >
            <Table2 className="w-3.5 h-3.5" aria-hidden="true" />
            Roster Matrix
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'timeline'}
            onClick={() => setViewMode('timeline')}
            data-testid="orch-mode-timeline"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium rounded-lg transition-colors whitespace-nowrap ${
              viewMode === 'timeline'
                ? 'bg-white text-[#111317] shadow-xs'
                : 'text-[#525A6A] hover:text-[#111317]'
            }`}
          >
            <ListTree className="w-3.5 h-3.5" aria-hidden="true" />
            Trace ({snapshot.timeline.length})
          </button>
        </div>
      </div>

      {/* Quick Action Command Strip (Real Live Orchestration Operations) */}
      <div className="px-5 py-2 border-b border-[#EEF0F3] bg-[#FAFBFD] flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {snapshot.timeline.length > 0 && (
            <>
              <button
                type="button"
                onClick={handleTogglePlay}
                data-testid="orchestration-replay-btn"
                className="btn-subtle inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-lg whitespace-nowrap"
              >
                {isPlaying ? (
                  <>
                    <Pause className="w-3.5 h-3.5 text-[#111317]" aria-hidden="true" />
                    Pause Replay
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5 text-[#1D4ED8]" aria-hidden="true" />
                    {snapshot.isReplayMode ? 'Resume Replay' : 'Replay Flow'}
                  </>
                )}
              </button>

              {snapshot.isReplayMode && (
                <button
                  type="button"
                  onClick={handleResetLive}
                  data-testid="orchestration-live-btn"
                  className="btn-subtle inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium rounded-lg whitespace-nowrap"
                >
                  <RotateCcw className="w-3 h-3 text-[#6C7486]" aria-hidden="true" />
                  Live State
                </button>
              )}
            </>
          )}

          {onWakeAllPieces && (
            <button
              type="button"
              onClick={() => void onWakeAllPieces()}
              disabled={wakeAllBusy}
              data-testid="orch-wake-all-btn"
              className="btn-subtle inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-lg whitespace-nowrap disabled:opacity-50"
            >
              {wakeAllBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1D4ED8]" aria-hidden="true" />
              ) : (
                <Zap className="w-3.5 h-3.5 text-[#1D4ED8]" aria-hidden="true" />
              )}
              {wakeAllBusy ? 'Waking…' : 'Wake All'}
            </button>
          )}

          {onRunCitationAudit && (
            <button
              type="button"
              onClick={() => void onRunCitationAudit()}
              disabled={auditBusy}
              data-testid="orch-audit-btn"
              className="btn-subtle inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-lg whitespace-nowrap disabled:opacity-50"
            >
              {auditBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#15803D]" aria-hidden="true" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5 text-[#15803D]" aria-hidden="true" />
              )}
              {auditBusy ? 'Auditing…' : 'Run Citation Audit'}
            </button>
          )}

          {onRunMonitorTick && (
            <button
              type="button"
              onClick={() => void onRunMonitorTick()}
              disabled={monitorBusy}
              className="btn-subtle px-3 py-1.5 text-[12px] font-medium rounded-lg whitespace-nowrap disabled:opacity-50"
            >
              {monitorBusy ? 'Checking…' : 'Check Stall'}
            </button>
          )}
        </div>

        {onOpenSpawnModal && (
          <button
            type="button"
            onClick={onOpenSpawnModal}
            className="btn-ink inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[12px] font-medium rounded-lg whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            Spawn Specialist
          </button>
        )}
      </div>

      {/* Interactive Signal Scrubber Ribbon (Visible when Timeline has transmissions) */}
      {snapshot.timeline.length > 0 && (
        <div
          className="px-6 py-3 bg-white border-b border-[#EEF0F3] space-y-2"
          data-testid="orchestration-signal-ribbon"
        >
          <div className="flex items-center gap-2.5 overflow-x-auto pb-0.5">
            <span className="text-[11.5px] font-medium text-[#6C7486] shrink-0">Step</span>
            <div className="flex items-center gap-1">
              {snapshot.timeline.map((ev) => {
                const isActive = snapshot.activeEvent?.seq === ev.seq;
                const isPast =
                  !snapshot.isReplayMode ||
                  (snapshot.asOfSeq !== null && ev.seq <= snapshot.asOfSeq);
                return (
                  <button
                    key={ev.id}
                    type="button"
                    data-step-seq={ev.seq}
                    onClick={() => {
                      setIsPlaying(false);
                      setReplaySeq(ev.seq);
                    }}
                    title={`#${ev.seq} · ${ev.from} → ${ev.to}: ${ev.actionSummary}`}
                    className={`px-2 py-0.5 rounded-md text-[11.5px] font-mono tabular-nums transition-colors shrink-0 ${
                      isActive
                        ? 'bg-[#111317] text-white font-semibold'
                        : isPast
                          ? 'bg-[#F5F6F8] text-[#343A46] hover:bg-[#E4E7EC]'
                          : 'bg-transparent text-[#98A0B2] hover:bg-[#F5F6F8]'
                    }`}
                  >
                    #{ev.seq}
                  </button>
                );
              })}
            </div>
          </div>

          {snapshot.activeEvent && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                <Radio
                  className={`w-3.5 h-3.5 shrink-0 ${EVENT_META[snapshot.activeEvent.kind].text}`}
                  aria-hidden="true"
                />
                <span className="font-mono tabular-nums text-[#6C7486]">
                  #{snapshot.activeEvent.seq}
                </span>
                <span className="font-mono font-semibold text-[#111317]">
                  {snapshot.activeEvent.from}
                </span>
                <ArrowRight className="w-3 h-3 text-[#8A92A4] shrink-0" aria-hidden="true" />
                <span className="font-mono font-semibold text-[#111317]">
                  {snapshot.activeEvent.to}
                </span>
                <span className={`font-medium ${EVENT_META[snapshot.activeEvent.kind].text}`}>
                  · {EVENT_META[snapshot.activeEvent.kind].label}
                </span>
                <span className="text-[#525A6A] truncate max-w-xl">
                  — {snapshot.activeEvent.excerpt}
                </span>
              </div>

              <button
                type="button"
                onClick={() => onJumpToSeq(snapshot.activeEvent!.seq)}
                className="inline-flex items-center gap-1 font-mono text-[11.5px] text-[#1D4ED8] hover:underline shrink-0"
              >
                Board #{snapshot.activeEvent.seq}
                <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* VIEW 1: ARCHITECTURAL TOPOLOGY CANVAS */}
      {viewMode === 'topology' && (
        <div className="bg-[#FAFBFD] border-b border-[#EEF0F3] px-5 sm:px-8 pt-6 pb-8">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-5 text-[11.5px] text-[#6C7486]">
            <span>
              01. Coordinator Command · 02. Parallel Research Scouts · 03. Synthesis &amp; Audit
            </span>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px]">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3.5 h-[2px] bg-[#1D4ED8] inline-block" />
                Dispatch
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3.5 h-[2px] bg-[#15803D] inline-block" />
                Done
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3.5 h-[2px] bg-[#64748B] inline-block" />
                Evidence
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3.5 h-[2px] border-t-2 border-dashed border-[#B91C1C] inline-block" />
                Audit flag
              </span>
            </div>
          </div>

          <div ref={stageRef} className="relative" data-testid="orchestration-canvas">
            {geometry.width > 0 && geometry.height > 0 && (
              <svg
                width={geometry.width}
                height={geometry.height + 34}
                viewBox={`0 0 ${geometry.width} ${geometry.height + 34}`}
                className="absolute inset-0 pointer-events-none overflow-visible"
                aria-hidden="true"
              >
                <defs>
                  {(['dispatch', 'done', 'evidence', 'handoff', 'flag'] as OrchestrationPipeKind[]).map(
                    (kind) => (
                      <marker
                        key={kind}
                        id={`bus-arrow-${kind}`}
                        viewBox="0 0 10 10"
                        refX="8.5"
                        refY="5"
                        markerWidth="5.5"
                        markerHeight="5.5"
                        orient="auto-start-reverse"
                      >
                        <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill={PIPE_STYLES[kind].stroke} />
                      </marker>
                    ),
                  )}
                </defs>

                {renderedCircuit.paths.map(({ pipe, d, isHighlighted, showArrow }) => {
                  const style = PIPE_STYLES[pipe.kind];
                  const opacity = focusId
                    ? isHighlighted
                      ? 0.96
                      : 0.2
                    : pipe.isActivePulse
                      ? 0.96
                      : 0.55;
                  const strokeWidth = isHighlighted ? 2 : 1.35;

                  return (
                    <g
                      key={pipe.id}
                      data-edge-kind={pipe.kind}
                      data-edge-from={pipe.from}
                      data-edge-to={pipe.to}
                      opacity={opacity}
                      style={{ transition: 'opacity 180ms ease' }}
                    >
                      <path
                        d={d}
                        fill="none"
                        stroke={style.stroke}
                        strokeWidth={strokeWidth}
                        strokeDasharray={style.dash}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        markerEnd={showArrow ? `url(#bus-arrow-${pipe.kind})` : undefined}
                      />
                      {(pipe.isActivePulse || (focusId !== null && isHighlighted)) && (
                        <circle r={pipe.isActivePulse ? 3.5 : 2.5} fill={style.stroke}>
                          <animateMotion
                            dur={pipe.kind === 'evidence' ? '2.4s' : '1.7s'}
                            repeatCount="indefinite"
                            path={d}
                          />
                        </circle>
                      )}
                    </g>
                  );
                })}

                {renderedCircuit.evidenceBusY !== null &&
                  renderedCircuit.evidenceBusCenterX !== null &&
                  snapshot.evidenceCount > 0 && (
                    <g
                      transform={`translate(${renderedCircuit.evidenceBusCenterX.toFixed(1)}, ${renderedCircuit.evidenceBusY.toFixed(1)})`}
                    >
                      <rect
                        x={-78}
                        y={-11}
                        width={156}
                        height={22}
                        rx={6}
                        fill="#FFFFFF"
                        stroke="#D0D5DD"
                        strokeWidth={1}
                      />
                      <text
                        x={0}
                        y={4}
                        textAnchor="middle"
                        fontSize={10}
                        fontFamily="var(--font-mono)"
                        fontWeight={600}
                        fill="#343A46"
                      >
                        {snapshot.evidenceCount} sources
                        {vaultSourceCount > 0 ? ` (${vaultSourceCount} Vault)` : ' merged'}
                      </text>
                    </g>
                  )}
              </svg>
            )}

            <div className="space-y-14">
              {snapshot.coordinator && (
                <div className="flex flex-col items-center">
                  {renderNodeCard(snapshot.coordinator)}
                </div>
              )}

              {snapshot.tier1Nodes.length > 0 && (
                <div className={`grid gap-4 sm:gap-6 ${gridColsClass(snapshot.tier1Nodes.length)}`}>
                  {snapshot.tier1Nodes.map(renderNodeCard)}
                </div>
              )}

              {snapshot.tier2Nodes.length > 0 && (
                <div
                  className={`grid gap-4 sm:gap-8 pb-4 ${gridColsClass(snapshot.tier2Nodes.length)}`}
                >
                  {snapshot.tier2Nodes.map(renderNodeCard)}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* VIEW 2: HIGH-DENSITY SPECIALIST ROSTER MATRIX */}
      {viewMode === 'matrix' && (
        <div className="bg-white border-b border-[#EEF0F3] overflow-x-auto" data-testid="orch-matrix-view">
          <table className="w-full text-left border-collapse text-[12px]">
            <thead>
              <tr className="border-b border-[#EEF0F3] bg-[#FAFBFD] text-[#6C7486]">
                <th className="pl-5 pr-3 py-2.5 font-medium">Piece &amp; Role</th>
                <th className="px-3 py-2.5 font-medium">State</th>
                <th className="px-3 py-2.5 font-medium">Model</th>
                <th className="px-3 py-2.5 font-medium text-right">Output</th>
                <th className="pl-3 pr-5 py-2.5 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF0F3]">
              {snapshot.allNodes.map((node) => {
                const isSelected = selectedNode?.id === node.id;
                const isRunningThis = runningPieceName === node.member.name;
                return (
                  <tr
                    key={node.id}
                    onClick={() => setSelectedId(node.id)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? 'bg-[#F5F7FB]' : 'hover:bg-[#FAFBFD]'
                    }`}
                  >
                    <td className="pl-5 pr-3 py-2.5 min-w-[180px] max-w-[235px]">
                      <div className="flex items-center gap-1.5">
                        <ChessPieceIcon
                          piece={node.member.chessPiece}
                          className="w-3.5 h-3.5 text-[#525A6A] shrink-0"
                        />
                        <span className="font-semibold text-[#111317] truncate">
                          {node.member.name}
                        </span>
                        <span className="text-[11px] text-[#6C7486] shrink-0">
                          · {ROLE_DISPLAY[node.member.role] ?? node.member.role}
                        </span>
                      </div>
                      <div className="text-[11px] text-[#6C7486] truncate mt-0.5">
                        {node.activityLine}
                      </div>
                    </td>
                    <td className={`px-3 py-2.5 font-mono text-[11.5px] whitespace-nowrap ${TONE_META[node.tone].text}`}>
                      {node.statusLabel}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-[#525A6A] whitespace-nowrap">
                      {onSwitchPieceModel && models.length > 0 && node.tier < 3 ? (
                        <select
                          aria-label={`Model for ${node.member.name}`}
                          value={node.member.model}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => void onSwitchPieceModel(node.member.name, e.target.value)}
                          className="max-w-[155px] bg-[#FAFBFD] border border-[#E4E7EC] rounded-lg px-2 py-1 text-[11px] text-[#111317] focus:outline-none focus:border-[#111317]/40"
                        >
                          {models.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.shortLabel}
                            </option>
                          ))}
                          {!models.some((m) => m.id === node.member.model) && (
                            <option value={node.member.model}>{node.member.model}</option>
                          )}
                        </select>
                      ) : (
                        <span className="text-[#6C7486]">{node.member.model}</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className="text-[#111317] text-[11.5px]">{node.metricLabel}</div>
                      <div className="text-[10.5px] text-[#8A92A4]">{node.member.turnCount} turns</div>
                    </td>
                    <td
                      className="pl-3 pr-5 py-2.5 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-2">
                        {onRunPieceTurn && node.tier < 3 && node.member.name !== 'coordinator' && (
                          <button
                            type="button"
                            disabled={isRunningThis || node.tone === 'working'}
                            onClick={() => void handleQuickRunTurn(node.member.name)}
                            className="btn-subtle px-2.5 py-1 text-[11px] font-medium rounded-lg disabled:opacity-45"
                          >
                            {isRunningThis ? 'Running…' : 'Run'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenPieceByName(node.member.name)}
                          className="text-[11.5px] font-medium text-[#1D4ED8] hover:underline"
                        >
                          Log
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* VIEW 3: EXECUTION TRACE TIMELINE */}
      {viewMode === 'timeline' && (
        <div className="bg-white border-b border-[#EEF0F3] max-h-[380px] overflow-y-auto divide-y divide-[#EEF0F3]" data-testid="orch-timeline-view">
          {snapshot.timeline.length === 0 ? (
            <div className="py-12 text-center text-[13px] text-[#6C7486]">
              No orchestration transmissions recorded yet.
            </div>
          ) : (
            snapshot.timeline.map((ev) => {
              const isActive = snapshot.activeEvent?.seq === ev.seq;
              return (
                <div
                  key={ev.id}
                  onClick={() => {
                    setIsPlaying(false);
                    setReplaySeq(ev.seq);
                  }}
                  className={`px-6 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 cursor-pointer transition-colors ${
                    isActive ? 'bg-[#F5F7FB]' : 'hover:bg-[#FAFBFD]'
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 text-[12px] font-mono tabular-nums">
                      <span className="text-[#8A92A4]">#{ev.seq}</span>
                      <span className="font-semibold text-[#111317]">{ev.from}</span>
                      <ArrowRight className="w-3 h-3 text-[#8A92A4]" aria-hidden="true" />
                      <span className="font-semibold text-[#111317]">{ev.to}</span>
                      <span className={EVENT_META[ev.kind].text}>· {EVENT_META[ev.kind].label}</span>
                      <span className="text-[#8A92A4]">· #{ev.channel}</span>
                    </div>
                    <p className="text-[12.5px] text-[#343A46] leading-snug">{ev.excerpt}</p>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onJumpToSeq(ev.seq);
                    }}
                    className="inline-flex items-center gap-1 font-mono text-[11.5px] text-[#1D4ED8] hover:underline shrink-0"
                  >
                    Board #{ev.seq}
                    <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Observers Strip */}
      {snapshot.observers.length > 0 && (
        <div className="px-6 py-2.5 bg-white border-b border-[#EEF0F3] flex flex-wrap items-center justify-between gap-3 text-[12px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[#6C7486] font-medium">Observers:</span>
            {snapshot.observers.map((obs) => {
              const active = selectedNode?.id === obs.id;
              return (
                <button
                  key={obs.id}
                  type="button"
                  data-agent-node={obs.id}
                  onClick={() => setSelectedId(obs.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11.5px] font-mono transition-colors ${
                    active
                      ? 'bg-[#111317] text-white border-[#111317]'
                      : 'bg-[#FAFBFD] text-[#525A6A] border-[#E4E7EC] hover:border-[#111317]/35 hover:text-[#111317]'
                  }`}
                >
                  <ChessPieceIcon piece={obs.member.chessPiece} className="w-3 h-3" />
                  <span>{obs.member.name}</span>
                  <span className={active ? 'text-white/65' : 'text-[#8A92A4]'}>
                    · {obs.metricLabel}
                  </span>
                </button>
              );
            })}
          </div>

          <span className="font-mono tabular-nums text-[11.5px] text-[#6C7486]">
            {snapshot.evidenceCount} indexed evidence
            {vaultSourceCount > 0 ? ` · ${vaultSourceCount} from Vault` : ''}
          </span>
        </div>
      )}

      {/* Docked Live Agent Inspector + Direct Piece Steering */}
      {selectedNode && (
        <div
          className="bg-white p-6 space-y-5"
          data-testid="agent-inspector-panel"
          data-inspected-agent={selectedNode.id}
        >
          {/* Identity + Live Controls */}
          <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[#EEF0F3]">
            <div className="flex items-start gap-3 min-w-0">
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                  selectedNode.tier === 0
                    ? 'bg-[#111317] text-white'
                    : 'bg-[#F5F6F8] text-[#111317] border border-[#E4E7EC]'
                }`}
              >
                <ChessPieceIcon piece={selectedNode.member.chessPiece} className="w-4.5 h-4.5" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <h3 className="text-[15.5px] font-semibold text-[#111317]">
                    {selectedNode.member.name}
                  </h3>
                  <span className="text-[12.5px] text-[#6C7486]">
                    · {selectedNode.member.title}
                  </span>
                  <span className={`font-mono text-[11.5px] font-medium ${TONE_META[selectedNode.tone].text}`}>
                    · {selectedNode.statusLabel}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] font-mono tabular-nums text-[#6C7486] mt-1">
                  <span>{selectedNode.member.model}</span>
                  <span>·</span>
                  <span>{selectedNode.metricLabel}</span>
                  <span>·</span>
                  <span>{selectedNode.member.channels.join(', ') || '#main'}</span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {onRunPieceTurn && selectedNode.tier < 3 && selectedNode.member.name !== 'coordinator' && (
                <button
                  type="button"
                  disabled={runningPieceName === selectedNode.member.name || selectedNode.tone === 'working'}
                  onClick={() => void handleQuickRunTurn(selectedNode.member.name)}
                  className="btn-subtle inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-lg disabled:opacity-50"
                >
                  {runningPieceName === selectedNode.member.name ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="w-3.5 h-3.5 text-[#1D4ED8]" aria-hidden="true" />
                  )}
                  Run Turn
                </button>
              )}
              {selectedNode.latestBoardPost && (
                <button
                  type="button"
                  onClick={() => onJumpToSeq(selectedNode.latestBoardPost!.seq)}
                  className="btn-subtle inline-flex items-center gap-1 px-3 py-1.5 text-[12px] font-medium rounded-lg"
                >
                  Board #{selectedNode.latestBoardPost.seq}
                  <ArrowUpRight className="w-3.5 h-3.5 text-[#6C7486]" aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={() => onOpenPieceByName(selectedNode.member.name)}
                className="btn-ink inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-lg"
              >
                <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
                Full Transcript
              </button>
            </div>
          </div>

          {/* Direct Piece Steering Input (Dispatches @piece immediately on its channel) */}
          {onSendDirective && selectedNode.tier < 3 && (
            <form onSubmit={(e) => void handleDirectiveSubmit(e)} className="space-y-1.5">
              <div className="flex flex-col sm:flex-row gap-2">
                <label htmlFor="piece-directive-input" className="sr-only">
                  Send direct instruction to {selectedNode.member.name}
                </label>
                <input
                  id="piece-directive-input"
                  type="text"
                  value={directiveText}
                  onChange={(e) => setDirectiveText(e.target.value)}
                  placeholder={`Direct instruction for @${selectedNode.member.name} (e.g. Cross-check Vault FERC figures and verify queue delays)…`}
                  className="flex-1 bg-[#FAFBFD] focus:bg-white border border-[#E4E7EC] focus:border-[#111317]/40 rounded-xl px-3.5 py-2 text-[12.5px] text-[#111317] placeholder:text-[#8A92A4] focus:outline-none transition-colors"
                />
                <button
                  type="submit"
                  disabled={directiveBusy || !directiveText.trim()}
                  className="btn-subtle inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-[12px] font-medium rounded-xl whitespace-nowrap disabled:opacity-45"
                >
                  {directiveBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Send className="w-3.5 h-3.5 text-[#111317]" aria-hidden="true" />
                  )}
                  Steer Piece
                </button>
              </div>
              {directiveFeedback && (
                <div className="text-[11.5px] text-[#15803D]">{directiveFeedback}</div>
              )}
            </form>
          )}

          {/* 2-Column Clean Inspection Split */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left 6 cols: Verbatim Brief + Latest Board Post */}
            <div className="lg:col-span-6 space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-[#111317]">
                    {selectedNode.promptLabel}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyPrompt()}
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#525A6A] hover:text-[#111317] transition-colors"
                  >
                    {copiedPrompt ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#15803D]" aria-hidden="true" />
                        <span className="text-[#15803D]">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>
                <div className="rounded-xl bg-[#FAFBFD] border border-[#E4E7EC] p-4 text-[13px] text-[#1F242F] leading-relaxed whitespace-pre-wrap max-h-52 overflow-y-auto">
                  {selectedNode.coordinatorPrompt}
                </div>
              </div>

              {selectedNode.latestBoardPost && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-semibold text-[#111317]">Latest Board Transmission</span>
                    <button
                      type="button"
                      onClick={() => onJumpToSeq(selectedNode.latestBoardPost!.seq)}
                      className="font-mono text-[11.5px] text-[#1D4ED8] hover:underline"
                    >
                      #{selectedNode.latestBoardPost.seq}
                    </button>
                  </div>
                  <p className="text-[12.5px] text-[#343A46] leading-relaxed bg-[#FAFBFD] border border-[#EEF0F3] rounded-xl px-3.5 py-2.5">
                    {selectedNode.latestBoardPost.text}
                  </p>
                </div>
              )}
            </div>

            {/* Right 6 cols: Execution Trace + Grounded Sources (Web & Vault) */}
            <div className="lg:col-span-6 space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-[#111317]">Execution Trace</span>
                  <span className="text-[11.5px] font-mono tabular-nums text-[#6C7486]">
                    {selectedNode.member.turnCount} turn{selectedNode.member.turnCount === 1 ? '' : 's'}
                  </span>
                </div>

                {selectedNode.recentTurns.length === 0 ? (
                  <div className="rounded-xl border border-[#EEF0F3] bg-[#FAFBFD] px-3.5 py-3 text-[12.5px] text-[#6C7486]">
                    {selectedNode.activityLine}
                  </div>
                ) : (
                  <ul className="rounded-xl border border-[#E4E7EC] divide-y divide-[#EEF0F3] max-h-36 overflow-y-auto bg-white">
                    {selectedNode.recentTurns
                      .slice(-4)
                      .reverse()
                      .map((turn) => (
                        <li key={turn.id} className="px-3.5 py-2 text-[12px] space-y-0.5">
                          <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                            <span
                              className={
                                turn.role === 'tool'
                                  ? 'text-[#1D4ED8] font-semibold'
                                  : 'text-[#525A6A] font-medium'
                              }
                            >
                              {turn.toolName ? `tool:${turn.toolName}` : turn.role}
                            </span>
                            <span className="text-[#8A92A4] tabular-nums">
                              {new Date(turn.timestamp).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                              })}
                            </span>
                          </div>
                          <p className="text-[#343A46] leading-snug line-clamp-2">{turn.text}</p>
                        </li>
                      ))}
                  </ul>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-[#111317]">
                    {selectedNode.tier === 0 || selectedNode.member.role === 'author'
                      ? 'Council Evidence Corpus'
                      : `Sources Indexed by ${selectedNode.member.name}`}
                  </span>
                  <span className="text-[11.5px] font-mono tabular-nums text-[#6C7486]">
                    {selectedNode.sources.length} source{selectedNode.sources.length === 1 ? '' : 's'}
                  </span>
                </div>

                {selectedNode.sources.length === 0 ? (
                  <div className="rounded-xl border border-[#EEF0F3] bg-[#FAFBFD] px-3.5 py-3 text-[12.5px] text-[#6C7486]">
                    No direct sources indexed by this piece yet.
                  </div>
                ) : (
                  <ul className="rounded-xl border border-[#E4E7EC] divide-y divide-[#EEF0F3] max-h-44 overflow-y-auto bg-white">
                    {selectedNode.sources.slice(0, 8).map((ev) => {
                      const isVault = ev.provider === 'vault_rag';
                      return (
                        <li
                          key={ev.id}
                          className="px-3.5 py-2 flex items-center justify-between gap-3 text-[12px] hover:bg-[#FAFBFD]"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {isVault ? (
                              <BookOpen className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" aria-hidden="true" />
                            ) : (
                              <SiteLogo url={ev.url} label={ev.title} size="sm" />
                            )}
                            <span className="font-mono text-[11px] text-[#6C7486] shrink-0">
                              [{ev.id}]
                            </span>
                            <span className="text-[#111317] font-medium truncate">{ev.title}</span>
                          </div>
                          {isVault ? (
                            <span className="font-mono text-[11px] text-[#1D4ED8] shrink-0">
                              Vault p.{ev.vaultPageNumber ?? 1}
                            </span>
                          ) : (
                            <a
                              href={ev.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-mono text-[11px] text-[#6C7486] hover:text-[#1D4ED8] shrink-0"
                            >
                              {safeHost(ev.url)}
                              <ExternalLink className="w-3 h-3" aria-hidden="true" />
                            </a>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
