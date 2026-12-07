import React, { useEffect, useMemo, useRef } from 'react';
import Plotly, { type PlotlyConfig } from 'plotly.js-dist-min';
import type { VisualEngineProps } from '../registry';
import type { PlotlyVisualSpec } from '../schemas';
import { useVisualTheme } from '../visualTheme';

export const PlotlyEngine: React.FC<VisualEngineProps<PlotlyVisualSpec>> = ({ spec }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const tokens = useVisualTheme();
  const height = spec.height ?? (spec.plotType === 'surface' || spec.plotType === 'scatter3d' ? 420 : 360);

  const mergedLayout = useMemo<Record<string, unknown>>(() => {
    const userLayout = spec.layout ?? {};
    const is3D = spec.plotType === 'surface' || spec.plotType === 'scatter3d';

    const baseLayout: Record<string, unknown> = {
      autosize: true,
      height,
      paper_bgcolor: 'rgba(0,0,0,0)',
      plot_bgcolor: tokens.desk,
      colorway: tokens.series,
      font: {
        family: tokens.fontSans,
        size: 11.5,
        color: tokens.inkSecondary,
      },
      margin: is3D
        ? { l: 16, r: 16, t: 18, b: 16 }
        : { l: 54, r: 24, t: 24, b: 48 },
      hoverlabel: {
        bgcolor: tokens.paper,
        bordercolor: tokens.hairlineStrong,
        font: {
          family: tokens.fontSans,
          size: 11.5,
          color: tokens.ink,
        },
      },
      xaxis: {
        gridcolor: tokens.hairline,
        linecolor: tokens.hairlineStrong,
        zerolinecolor: tokens.hairlineStrong,
        tickfont: { color: tokens.inkMuted },
        ...(typeof userLayout.xaxis === 'object' && userLayout.xaxis !== null
          ? (userLayout.xaxis as Record<string, unknown>)
          : {}),
      },
      yaxis: {
        gridcolor: tokens.hairline,
        linecolor: tokens.hairlineStrong,
        zerolinecolor: tokens.hairlineStrong,
        tickfont: { color: tokens.inkMuted },
        ...(typeof userLayout.yaxis === 'object' && userLayout.yaxis !== null
          ? (userLayout.yaxis as Record<string, unknown>)
          : {}),
      },
      ...userLayout,
    };

    if (is3D) {
      const existingScene =
        typeof userLayout.scene === 'object' && userLayout.scene !== null
          ? (userLayout.scene as Record<string, unknown>)
          : {};
      baseLayout.scene = {
        bgcolor: tokens.desk,
        xaxis: {
          gridcolor: tokens.hairline,
          backgroundcolor: tokens.desk,
          color: tokens.inkSecondary,
          showbackground: true,
        },
        yaxis: {
          gridcolor: tokens.hairline,
          backgroundcolor: tokens.desk,
          color: tokens.inkSecondary,
          showbackground: true,
        },
        zaxis: {
          gridcolor: tokens.hairline,
          backgroundcolor: tokens.desk,
          color: tokens.inkSecondary,
          showbackground: true,
        },
        ...existingScene,
      };
    }

    delete baseLayout.title;

    return baseLayout;
  }, [spec.layout, spec.plotType, height, tokens]);

  const config = useMemo<PlotlyConfig>(
    () => ({
      responsive: true,
      displaylogo: false,
      displayModeBar: 'hover',
      modeBarButtonsToRemove: ['sendDataToCloud', 'lasso2d', 'select2d'],
    }),
    [],
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let cancelled = false;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;

    void Plotly.react(el, spec.data, mergedLayout, config).catch(() => {
    });

    const observer = new ResizeObserver(() => {
      if (cancelled) return;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (!cancelled && el.isConnected) {
          Plotly.Plots?.resize(el);
        }
      }, 120);
    });
    observer.observe(el);

    return () => {
      cancelled = true;
      if (resizeTimer) clearTimeout(resizeTimer);
      observer.disconnect();
      Plotly.purge(el);
    };
  }, [spec.data, mergedLayout, config]);

  return (
    <div className="w-full bg-paper px-2 py-2">
      <div ref={containerRef} className="w-full" style={{ height }} />
    </div>
  );
};
