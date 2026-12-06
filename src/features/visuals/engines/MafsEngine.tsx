import React, { useCallback, useMemo, useState } from 'react';
import 'mafs/core.css';
import {
  Coordinates,
  Line,
  Mafs,
  Plot,
  Point,
  Text,
  Vector,
  useMovablePoint,
} from 'mafs';
import { RotateCcw } from 'lucide-react';
import type { VisualEngineProps } from '../registry';
import type { MafsVisualSpec } from '../schemas';
import { compileMathExpression } from '../safeMath';

const SWISS_PALETTE = ['#1D4ED8', '#0F766E', '#B45309', '#6D28D9', '#111317', '#BE123C'];

interface DraggableVectorProps {
  index: number;
  tail: [number, number];
  initialTip: [number, number];
  color: string;
  label?: string;
  resetNonce: number;
  onMove: (key: string, coords: [number, number]) => void;
}

const DraggableVector: React.FC<DraggableVectorProps> = ({
  index,
  tail,
  initialTip,
  color,
  label,
  onMove,
}) => {
  const movable = useMovablePoint(initialTip, {
    color,
  });

  React.useEffect(() => {
    onMove(`vec-${index}`, [movable.x, movable.y]);
  }, [index, movable.x, movable.y, onMove]);

  return (
    <>
      <Vector tail={tail} tip={[movable.x, movable.y]} color={color} />
      {movable.element}
      {label ? (
        <Text x={movable.x} y={movable.y} attach="ne" attachDistance={14} size={13} color={color}>
          {label}
        </Text>
      ) : null}
    </>
  );
};

interface DraggablePointProps {
  index: number;
  initial: [number, number];
  color: string;
  label?: string;
  onMove: (key: string, coords: [number, number]) => void;
}

const DraggablePoint: React.FC<DraggablePointProps> = ({
  index,
  initial,
  color,
  label,
  onMove,
}) => {
  const movable = useMovablePoint(initial, { color });

  React.useEffect(() => {
    onMove(`pt-${index}`, [movable.x, movable.y]);
  }, [index, movable.x, movable.y, onMove]);

  return (
    <>
      {movable.element}
      {label ? (
        <Text x={movable.x} y={movable.y} attach="ne" attachDistance={14} size={13} color={color}>
          {label}
        </Text>
      ) : null}
    </>
  );
};

export const MafsEngine: React.FC<VisualEngineProps<MafsVisualSpec>> = ({ spec }) => {
  const [resetNonce, setResetNonce] = useState(0);
  const [sliderValues, setSliderValues] = useState<Record<string, number>>(() => {
    const initial: Record<string, number> = {};
    for (const s of spec.sliders) {
      initial[s.id.toLowerCase()] = s.initial;
    }
    return initial;
  });
  const [liveCoords, setLiveCoords] = useState<Record<string, [number, number]>>({});

  const handleMove = useCallback((key: string, coords: [number, number]) => {
    setLiveCoords((prev) => {
      const existing = prev[key];
      if (existing && Math.abs(existing[0] - coords[0]) < 1e-4 && Math.abs(existing[1] - coords[1]) < 1e-4) {
        return prev;
      }
      return { ...prev, [key]: coords };
    });
  }, []);

  const handleReset = useCallback(() => {
    const next: Record<string, number> = {};
    for (const s of spec.sliders) {
      next[s.id.toLowerCase()] = s.initial;
    }
    setSliderValues(next);
    setLiveCoords({});
    setResetNonce((n) => n + 1);
  }, [spec.sliders]);

  const compiledFunctions = useMemo(
    () =>
      spec.functions.map((fnSpec, idx) => ({
        ...fnSpec,
        color: fnSpec.color || SWISS_PALETTE[idx % SWISS_PALETTE.length],
        compiled: compileMathExpression(fnSpec.expr),
      })),
    [spec.functions],
  );

  const height = spec.height ?? 340;
  const hasInteractiveHandles =
    spec.vectors.some((v) => v.draggable) || spec.points.some((p) => p.draggable);

  return (
    <div className="flex flex-col bg-paper">
      {/* Toolbar & live legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-desk px-4 py-2">
        <div className="flex flex-wrap items-center gap-3">
          {compiledFunctions.map((fn, idx) => (
            <span
              key={`legend-fn-${idx}`}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-secondary"
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: fn.color }}
              />
              <span className="font-mono text-[11px]">{fn.label || `y = ${fn.expr}`}</span>
            </span>
          ))}
          {spec.vectors.map((v, idx) => {
            const color = v.color || SWISS_PALETTE[(idx + compiledFunctions.length) % SWISS_PALETTE.length];
            const coords = liveCoords[`vec-${idx}`] ?? v.tip;
            return (
              <span
                key={`legend-vec-${idx}`}
                className="inline-flex items-center gap-1.5 font-mono text-[11px] text-ink-secondary tabular-nums"
              >
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
                {v.label || `v${idx + 1}`}: ({coords[0].toFixed(2)}, {coords[1].toFixed(2)})
              </span>
            );
          })}
          {spec.points
            .map((p, idx) => ({ p, idx }))
            .filter(({ p }) => p.draggable)
            .map(({ p, idx }) => {
              const color = p.color || SWISS_PALETTE[(idx + 2) % SWISS_PALETTE.length];
              const coords = liveCoords[`pt-${idx}`] ?? [p.x, p.y];
              return (
                <span
                  key={`legend-pt-${idx}`}
                  className="inline-flex items-center gap-1.5 font-mono text-[11px] text-ink-secondary tabular-nums"
                >
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
                  {p.label || `P${idx + 1}`}: ({coords[0].toFixed(2)}, {coords[1].toFixed(2)})
                </span>
              );
            })}
        </div>

        {(spec.sliders.length > 0 || hasInteractiveHandles) ? (
          <button
            type="button"
            onClick={handleReset}
            className="btn-subtle inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium"
          >
            <RotateCcw className="h-3 w-3" />
            Reset
          </button>
        ) : null}
      </div>

      {/* Interactive Mafs Plane — reactive CSS token theme */}
      <div
        className="relative w-full overflow-hidden"
        style={
          {
            '--mafs-bg': 'var(--c-desk)',
            '--mafs-fg': 'var(--c-ink)',
            '--mafs-line-color': 'var(--c-hairline)',
            '--mafs-origin-color': 'var(--c-hairline-strong)',
            '--mafs-axis-color': 'var(--c-ink-muted)',
            fontFamily: 'var(--font-sans)',
          } as React.CSSProperties
        }
      >
        <Mafs
          key={resetNonce}
          viewBox={{ x: spec.xDomain, y: spec.yDomain }}
          height={height}
          pan
          zoom={{ min: 0.35, max: 4 }}
        >
          <Coordinates.Cartesian subdivisions={2} />

          {spec.segments.map((seg, idx) => (
            <Line.Segment
              key={`seg-${idx}`}
              point1={seg.from}
              point2={seg.to}
              color={seg.color || 'var(--c-ink-muted)'}
              style={seg.dashed ? 'dashed' : 'solid'}
            />
          ))}

          {compiledFunctions.map((fn, idx) => {
            if (!fn.compiled) return null;
            const evaluator = fn.compiled;
            return (
              <Plot.OfX
                key={`fn-${idx}`}
                y={(x) => evaluator({ ...sliderValues, x })}
                color={fn.color}
                style={fn.dashed ? 'dashed' : 'solid'}
                weight={2.5}
              />
            );
          })}

          {spec.vectors.map((vec, idx) => {
            const color =
              vec.color || SWISS_PALETTE[(idx + compiledFunctions.length) % SWISS_PALETTE.length];
            if (vec.draggable) {
              return (
                <DraggableVector
                  key={`vec-drag-${idx}-${resetNonce}`}
                  index={idx}
                  tail={vec.tail}
                  initialTip={vec.tip}
                  color={color}
                  label={vec.label}
                  resetNonce={resetNonce}
                  onMove={handleMove}
                />
              );
            }
            return (
              <React.Fragment key={`vec-static-${idx}`}>
                <Vector tail={vec.tail} tip={vec.tip} color={color} />
                {vec.label ? (
                  <Text x={vec.tip[0]} y={vec.tip[1]} attach="ne" attachDistance={12} size={13} color={color}>
                    {vec.label}
                  </Text>
                ) : null}
              </React.Fragment>
            );
          })}

          {spec.points.map((pt, idx) => {
            const color = pt.color || SWISS_PALETTE[(idx + 2) % SWISS_PALETTE.length];
            if (pt.draggable) {
              return (
                <DraggablePoint
                  key={`pt-drag-${idx}-${resetNonce}`}
                  index={idx}
                  initial={[pt.x, pt.y]}
                  color={color}
                  label={pt.label}
                  onMove={handleMove}
                />
              );
            }
            return (
              <React.Fragment key={`pt-static-${idx}`}>
                <Point x={pt.x} y={pt.y} color={color} />
                {pt.label ? (
                  <Text x={pt.x} y={pt.y} attach="ne" attachDistance={12} size={13} color={color}>
                    {pt.label}
                  </Text>
                ) : null}
              </React.Fragment>
            );
          })}
        </Mafs>

        {spec.xLabel ? (
          <span className="pointer-events-none absolute bottom-2 right-3 rounded bg-paper/85 px-1.5 py-0.5 text-[10px] font-medium text-ink-muted">
            {spec.xLabel}
          </span>
        ) : null}
        {spec.yLabel ? (
          <span className="pointer-events-none absolute left-3 top-2 rounded bg-paper/85 px-1.5 py-0.5 text-[10px] font-medium text-ink-muted">
            {spec.yLabel}
          </span>
        ) : null}
      </div>

      {/* Parameter Sliders */}
      {spec.sliders.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 border-t border-hairline bg-desk px-4 py-3 sm:grid-cols-2">
          {spec.sliders.map((slider) => {
            const key = slider.id.toLowerCase();
            const val = sliderValues[key] ?? slider.initial;
            return (
              <label key={slider.id} className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-ink-secondary">
                    {slider.label}{' '}
                    <span className="font-mono text-ink-muted">({slider.id})</span>
                  </span>
                  <span className="font-mono font-semibold text-ink tabular-nums">
                    {val.toFixed(slider.step < 1 ? 2 : 0)}
                    {slider.unit ? ` ${slider.unit}` : ''}
                  </span>
                </div>
                <input
                  type="range"
                  min={slider.min}
                  max={slider.max}
                  step={slider.step}
                  value={val}
                  onChange={(e) => {
                    const nextVal = Number(e.target.value);
                    setSliderValues((prev) => ({ ...prev, [key]: nextVal }));
                  }}
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-hairline accent-accent"
                />
              </label>
            );
          })}
        </div>
      ) : null}
    </div>
  );
};
