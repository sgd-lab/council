import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as echarts from 'echarts/core';
import {
  BarChart,
  GraphChart,
  HeatmapChart,
  LineChart,
  PieChart,
  RadarChart,
  SankeyChart,
  ScatterChart,
} from 'echarts/charts';
import {
  DatasetComponent,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsCoreOption, EChartsType } from 'echarts/core';
import { BarChart3, Download, Table2 } from 'lucide-react';
import type { EChartsVisualSpec } from '../schemas';
import type { VisualEngineProps } from '../registry';
import { buildEChartsSwissTheme } from '../echartsTheme';
import { useVisualTheme } from '../visualTheme';
import { extractEChartsTabularData } from '../../../council/visualIntelligence';

echarts.use([
  LineChart,
  BarChart,
  ScatterChart,
  SankeyChart,
  HeatmapChart,
  GraphChart,
  PieChart,
  RadarChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  VisualMapComponent,
  DatasetComponent,
  TitleComponent,
  CanvasRenderer,
]);

function ensureSwissTheme(themeId: 'light' | 'sepia' | 'dark'): string {
  const themeName = `council-swiss-${themeId}`;
  echarts.registerTheme(themeName, buildEChartsSwissTheme(themeId));
  return themeName;
}

export function EChartsEngine({ spec }: VisualEngineProps<EChartsVisualSpec>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<EChartsType | null>(null);
  const [viewMode, setViewMode] = useState<'chart' | 'table'>('chart');
  const visualTheme = useVisualTheme();

  const tableData = useMemo(
    () => spec.tabularData ?? extractEChartsTabularData(spec.option),
    [spec.tabularData, spec.option],
  );

  // Merge anti-overlap defaults & Swiss tooltip styling cleanly without mutating spec.option
  const resolvedOption = useMemo<EChartsCoreOption>(() => {
    const raw = spec.option;
    const baseTooltip =
      raw.tooltip && typeof raw.tooltip === 'object'
        ? (raw.tooltip as Record<string, unknown>)
        : {};

    const enhanceAxis = (axis: unknown): unknown => {
      if (!axis || typeof axis !== 'object') return axis;
      if (Array.isArray(axis)) return axis.map(enhanceAxis);
      const a = axis as Record<string, unknown>;
      const existingLabel =
        a.axisLabel && typeof a.axisLabel === 'object'
          ? (a.axisLabel as Record<string, unknown>)
          : {};
      return {
        ...a,
        axisLabel: { hideOverlap: true, ...existingLabel },
      };
    };

    const baseGrid =
      raw.grid && typeof raw.grid === 'object' && !Array.isArray(raw.grid)
        ? (raw.grid as Record<string, unknown>)
        : {};
    const hasLegend = Boolean(raw.legend);
    const hasXAxisName = Boolean(
      raw.xAxis && typeof raw.xAxis === 'object' && !Array.isArray(raw.xAxis) && (raw.xAxis as Record<string, unknown>).name,
    );
    const topMargin =
      typeof baseGrid.top === 'number'
        ? hasLegend
          ? Math.max(baseGrid.top, 52)
          : baseGrid.top
        : hasLegend
          ? 52
          : 24;
    const rightMargin =
      typeof baseGrid.right === 'number'
        ? hasXAxisName
          ? Math.max(baseGrid.right, 48)
          : baseGrid.right
        : hasXAxisName
          ? 48
          : 24;

    const { containLabel: _deprecatedContainLabel, ...cleanGrid } = baseGrid;

    return {
      animationDuration: 360,
      animationEasing: 'cubicOut',
      ...raw,
      grid: {
        outerBoundsMode: 'same',
        ...cleanGrid,
        top: topMargin,
        right: rightMargin,
      },
      tooltip: {
        confine: true,
        ...baseTooltip,
      },
      ...(raw.xAxis ? { xAxis: enhanceAxis(raw.xAxis) } : {}),
      ...(raw.yAxis ? { yAxis: enhanceAxis(raw.yAxis) } : {}),
    } as EChartsCoreOption;
  }, [spec.option]);

  useEffect(() => {
    if (viewMode !== 'chart') return;
    const el = containerRef.current;
    if (!el) return;

    const themeName = ensureSwissTheme(visualTheme.theme);
    const chart = echarts.init(el, themeName, { renderer: 'canvas' });
    instanceRef.current = chart;
    chart.setOption(resolvedOption, true);

    let rafResize = 0;
    let debounceTimer = 0;
    const ro = new ResizeObserver(() => {
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        cancelAnimationFrame(rafResize);
        rafResize = requestAnimationFrame(() => {
          instanceRef.current?.resize();
        });
      }, 60);
    });
    ro.observe(el);

    return () => {
      window.clearTimeout(debounceTimer);
      cancelAnimationFrame(rafResize);
      ro.disconnect();
      chart.dispose();
      instanceRef.current = null;
    };
  }, [resolvedOption, viewMode, visualTheme.theme]);

  const handleExportPng = useCallback(() => {
    const chart = instanceRef.current;
    if (!chart) return;
    const dataUrl = chart.getDataURL({
      type: 'png',
      pixelRatio: 2,
      backgroundColor: visualTheme.paper,
    });
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${spec.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 42)}.png`;
    a.click();
  }, [spec.title, visualTheme.paper]);

  return (
    <div className="bg-paper">
      <div className="px-4 py-2 bg-desk border-b border-hairline flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="font-mono text-ink-muted">
          Interactive Canvas{spec.unit ? ` · Unit: ${spec.unit}` : ''}
        </span>
        <div className="flex items-center gap-1.5">
          {tableData && (
            <div className="inline-flex items-center rounded-lg border border-hairline bg-paper p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('chart')}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                  viewMode === 'chart'
                    ? 'bg-ink text-paper'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                <BarChart3 className="w-3 h-3" aria-hidden="true" />
                Chart
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                  viewMode === 'table'
                    ? 'bg-ink text-paper'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                <Table2 className="w-3 h-3" aria-hidden="true" />
                Data
              </button>
            </div>
          )}

          {viewMode === 'chart' && (
            <button
              type="button"
              onClick={handleExportPng}
              className="btn-subtle inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium"
              title="Download high-resolution PNG"
            >
              <Download className="w-3 h-3" aria-hidden="true" />
              PNG
            </button>
          )}
        </div>
      </div>

      {viewMode === 'chart' ? (
        <div className="px-4 py-4">
          <div
            ref={containerRef}
            style={{ height: spec.height ?? 320 }}
            className="w-full"
          />
        </div>
      ) : (
        tableData && (
          <div className="overflow-x-auto px-5 py-4">
            <table className="w-full text-left border-collapse text-[12.5px] font-sans tabular-nums">
              <thead>
                <tr className="border-b border-hairline text-[11px] font-semibold text-ink-muted">
                  {tableData.columns.map((col, idx) => (
                    <th key={idx} className={`py-2 px-3 ${idx > 0 ? 'text-right' : ''}`}>
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {tableData.rows.map((row, rIdx) => (
                  <tr key={rIdx} className="hover:bg-desk/70">
                    {row.map((cell, cIdx) => (
                      <td
                        key={cIdx}
                        className={`py-2 px-3 ${
                          cIdx > 0 ? 'text-right font-mono text-ink' : 'font-medium text-ink'
                        }`}
                      >
                        {typeof cell === 'number' ? cell.toLocaleString() : cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
    </div>
  );
}
