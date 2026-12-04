import React, { useEffect, useMemo, useRef } from 'react';
import Plotly, { type PlotlyConfig } from 'plotly.js-dist-min';
import type { VisualEngineProps } from '../registry';
import type { PlotlyVisualSpec } from '../schemas';

const SWISS_PLOTLY_COLORWAY = [
  '#111317',
  '#1D4ED8',
  '#0F766E',
  '#B45309',
  '#6D28D9',
  '#BE123C',
];

export const PlotlyEngine: React.FC<VisualEngineProps<PlotlyVisualSpec>> = ({ spec }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const height = spec.height ?? (spec.plotType === 'surface' || spec.plotType === 'scatter3d' ? 420 : 360);

  const mergedLayout = useMemo<Record<string, unknown>>(() => {
    const userLayout = spec.layout ?? {};
    const is3D = spec.plotType === 'surface' || spec.plotType === 'scatter3d';

    const baseLayout: Record<string, unknown> = {
      autosize: true,
      height,
      paper_bgcolor: '#FFFFFF',
      plot_bgcolor: '#FAFBFD',
      colorway: SWISS_PLOTLY_COLORWAY,
      font: {
        family: '"Inter", system-ui, -apple-system, sans-serif',
        size: 11.5,
        color: '#3F4654',
      },
      margin: is3D
        ? { l: 16, r: 16, t: 18, b: 16 }
        : { l: 54, r: 24, t: 24, b: 48 },
      hoverlabel: {
        bgcolor: '#FFFFFF',
        bordercolor: '#E4E7EC',
        font: {
          family: '"Inter", system-ui, -apple-system, sans-serif',
          size: 11.5,
          color: '#111317',
        },
      },
      xaxis: {
        gridcolor: '#ECEFF3',
        linecolor: '#D0D5DD',
        zerolinecolor: '#CBD5E1',
        ...(typeof userLayout.xaxis === 'object' && userLayout.xaxis !== null
          ? (userLayout.xaxis as Record<string, unknown>)
          : {}),
      },
      yaxis: {
        gridcolor: '#ECEFF3',
        linecolor: '#D0D5DD',
        zerolinecolor: '#CBD5E1',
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
        bgcolor: '#FAFBFD',
        xaxis: { gridcolor: '#E4E7EC', backgroundcolor: '#FAFBFD', showbackground: true },
        yaxis: { gridcolor: '#E4E7EC', backgroundcolor: '#FAFBFD', showbackground: true },
        zaxis: { gridcolor: '#E4E7EC', backgroundcolor: '#FAFBFD', showbackground: true },
        ...existingScene,
      };
    }

    // Never duplicate the card header title inside the Plotly canvas
    delete baseLayout.title;

    return baseLayout;
  }, [spec.layout, spec.plotType, height]);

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
      // Handled gracefully by visual error boundary if fatal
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
    <div className="w-full bg-white px-2 py-2">
      <div ref={containerRef} className="w-full" style={{ height }} />
    </div>
  );
};
