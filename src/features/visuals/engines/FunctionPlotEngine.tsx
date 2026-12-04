import React, { useEffect, useRef, useState } from 'react';
import functionPlot, { type FunctionPlotDatum, type FunctionPlotOptions } from 'function-plot';
import { RotateCcw } from 'lucide-react';
import type { VisualEngineProps } from '../registry';
import type { FunctionPlotVisualSpec } from '../schemas';

const SWISS_PALETTE = ['#111317', '#1D4ED8', '#0F766E', '#B45309', '#6D28D9', '#BE123C'];

export const FunctionPlotEngine: React.FC<VisualEngineProps<FunctionPlotVisualSpec>> = ({
  spec,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [resetNonce, setResetNonce] = useState(0);
  const [renderError, setRenderError] = useState<string | null>(null);

  const height = spec.height ?? 340;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let rafId: number | null = null;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;

    const draw = () => {
      const width = Math.max(300, Math.floor(el.getBoundingClientRect().width || 620));
      try {
        el.innerHTML = '';
        const mappedData: FunctionPlotDatum[] = spec.data.map((item, idx) => {
          const color = item.color || SWISS_PALETTE[idx % SWISS_PALETTE.length];
          const datum: FunctionPlotDatum = {
            fnType: item.fnType,
            color,
            closed: item.closed,
          };

          if (item.fnType === 'parametric') {
            datum.x = item.x;
            datum.y = item.y;
            datum.graphType = 'polyline';
          } else if (item.fnType === 'polar') {
            datum.r = item.r ?? item.fn;
            datum.graphType = 'polyline';
          } else if (item.fnType === 'implicit') {
            datum.fn = item.fn;
            datum.graphType = 'interval';
          } else {
            datum.fn = item.fn;
            datum.graphType = 'polyline';
          }

          if (item.derivative) {
            datum.derivative = {
              fn: item.derivative.fn,
              updateOnMouseMove: item.derivative.updateOnMouseMove,
            };
          }
          return datum;
        });

        const options: FunctionPlotOptions = {
          target: el,
          width,
          height,
          grid: spec.grid,
          xAxis: {
            domain: [spec.xDomain[0], spec.xDomain[1]],
            label: spec.xLabel,
          },
          yAxis: {
            domain: [spec.yDomain[0], spec.yDomain[1]],
            label: spec.yLabel,
          },
          data: mappedData,
          annotations: spec.annotations.map((ann) => ({
            x: ann.x,
            y: ann.y,
            text: ann.text,
          })),
        };

        functionPlot(options);
        setRenderError(null);
      } catch (err) {
        setRenderError(err instanceof Error ? err.message : 'Unable to plot mathematical curve');
      }
    };

    rafId = requestAnimationFrame(draw);

    const observer = new ResizeObserver(() => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(draw, 140);
    });
    observer.observe(el);

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (resizeTimer) clearTimeout(resizeTimer);
      observer.disconnect();
      el.innerHTML = '';
    };
  }, [spec, height, resetNonce]);

  return (
    <div className="flex flex-col bg-white">
      {/* Legend & Reset Zoom strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#ECEFF3] bg-[#FAFBFD] px-4 py-2">
        <div className="flex flex-wrap items-center gap-3">
          {spec.data.map((item, idx) => {
            const color = item.color || SWISS_PALETTE[idx % SWISS_PALETTE.length];
            const formula =
              item.label ||
              (item.fnType === 'parametric'
                ? `x(t)=${item.x ?? '?'}, y(t)=${item.y ?? '?'}`
                : item.fnType === 'polar'
                  ? `r(θ) = ${item.r ?? item.fn ?? '?'}`
                  : item.fnType === 'implicit'
                    ? `${item.fn ?? '?'} = 0`
                    : `f(x) = ${item.fn ?? '?'}`);
            return (
              <span
                key={`fp-legend-${idx}`}
                className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#3F4654]"
              >
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
                {formula}
              </span>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setResetNonce((n) => n + 1)}
          className="inline-flex items-center gap-1 rounded-md border border-[#E4E7EC] bg-white px-2 py-1 text-[11px] font-medium text-[#3F4654] transition-colors hover:border-[#CBD5E1] hover:text-[#111317]"
        >
          <RotateCcw className="h-3 w-3" />
          Reset Zoom
        </button>
      </div>

      {renderError ? (
        <div className="px-4 py-8 text-center text-xs text-[#991B1B]">
          Calculus plot error: {renderError}
        </div>
      ) : (
        <div
          ref={containerRef}
          className="w-full overflow-hidden bg-[#FAFBFD] px-2 py-2 [&_svg]:block [&_svg]:max-w-full [&_text]:fill-[#475467] [&_text]:text-[11px] [&_.grid_.tick_line]:stroke-[#E4E7EC] [&_.domain]:stroke-[#94A3B8]"
          style={{ minHeight: height + 16 }}
        />
      )}
    </div>
  );
};
