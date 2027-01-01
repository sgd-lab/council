import { sanitizeDownloadSlug, triggerBlobDownload, triggerDataUrlDownload } from '../../../council/downloadHelper';

function sanitizeEchartsSvgString(rawSvg: string, rootStyle?: string): string {
  if (!rawSvg || typeof DOMParser === 'undefined' || typeof XMLSerializer === 'undefined') return '';
  const doc = new DOMParser().parseFromString(rawSvg, 'image/svg+xml');
  const svgEl = doc.documentElement;
  if (!svgEl || svgEl.tagName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) {
    return '';
  }
  svgEl
    .querySelectorAll('script, foreignObject, iframe, object, embed, style, image, feImage, animate, animateTransform, animateMotion, set')
    .forEach((n) => n.remove());
  for (const el of [svgEl, ...Array.from(svgEl.querySelectorAll('*'))]) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
      } else if (name === 'href' || name === 'xlink:href') {
        if (!val.startsWith('#')) {
          el.removeAttribute(attr.name);
        }
      } else if (name === 'style' && /url\s*\(|expression\s*\(|@import/i.test(val)) {
        el.removeAttribute(attr.name);
      }
    }
  }
  if (rootStyle) {
    svgEl.setAttribute('style', rootStyle);
  }
  return new XMLSerializer().serializeToString(svgEl);
}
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
  MarkLineComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components';
import { CanvasRenderer, SVGRenderer } from 'echarts/renderers';
import type { EChartsCoreOption, EChartsType } from 'echarts/core';
import { BarChart3, Download, FileCode2, FileSpreadsheet, Table2 } from 'lucide-react';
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
  MarkLineComponent,
  DataZoomComponent,
  VisualMapComponent,
  DatasetComponent,
  TitleComponent,
  CanvasRenderer,
  SVGRenderer,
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
        renderMode: 'richText',
      },
      ...(raw.xAxis ? { xAxis: enhanceAxis(raw.xAxis) } : {}),
      ...(raw.yAxis ? { yAxis: enhanceAxis(raw.yAxis) } : {}),
    } as EChartsCoreOption;
  }, [spec.option]);

  const latestOptionRef = useRef<EChartsCoreOption>(resolvedOption);
  latestOptionRef.current = resolvedOption;
  const appliedOptionRef = useRef<EChartsCoreOption | null>(null);

  // Initialize/dispose ECharts only on mount, viewMode toggle, or theme switch.
  useEffect(() => {
    if (viewMode !== 'chart') return;
    const el = containerRef.current;
    if (!el) return;

    const themeName = ensureSwissTheme(visualTheme.theme);
    const chart = echarts.init(el, themeName, { renderer: 'canvas' });
    instanceRef.current = chart;
    chart.setOption(latestOptionRef.current, true);
    appliedOptionRef.current = latestOptionRef.current;

    let rafResize = 0;
    let debounceTimer = 0;
    const ro = new ResizeObserver(() => {
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        cancelAnimationFrame(rafResize);
        rafResize = requestAnimationFrame(() => {
          if (el.clientWidth > 0 && el.clientHeight > 0 && instanceRef.current && !instanceRef.current.isDisposed()) {
            instanceRef.current.resize();
          }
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
      appliedOptionRef.current = null;
    };
  }, [viewMode, visualTheme.theme]);

  // Update existing ECharts instance in-place when option changes (no dispose+init thrash).
  useEffect(() => {
    if (viewMode !== 'chart') return;
    const chart = instanceRef.current;
    if (!chart || chart.isDisposed()) return;
    if (appliedOptionRef.current === resolvedOption) return;
    chart.setOption(resolvedOption, true);
    appliedOptionRef.current = resolvedOption;
  }, [resolvedOption, viewMode]);

  const handleExportPng = useCallback(() => {
    const chart = instanceRef.current;
    const el = containerRef.current;
    if (!chart || chart.isDisposed() || !el?.clientWidth || !el?.clientHeight) return;
    const dataUrl = chart.getDataURL({
      type: 'png',
      pixelRatio: 2,
      backgroundColor: visualTheme.paper,
    });
    triggerDataUrlDownload(dataUrl, `${sanitizeDownloadSlug(spec.title, 'chart')}.png`);
  }, [spec.title, visualTheme.paper]);

  const handleExportSvg = useCallback(() => {
    const el = containerRef.current;
    const width = el?.clientWidth || 720;
    const height = spec.height ?? 320;
    const offscreen = document.createElement('div');
    offscreen.style.width = `${width}px`;
    offscreen.style.height = `${height}px`;
    const themeName = ensureSwissTheme(visualTheme.theme);
    const svgChart = echarts.init(offscreen, themeName, {
      renderer: 'svg',
      ssr: true,
      width,
      height,
    });
    let svgStr = '';
    try {
      svgChart.setOption({ ...resolvedOption, animation: false }, true);
      svgStr = sanitizeEchartsSvgString(svgChart.renderToSVGString());
    } finally {
      svgChart.dispose();
    }
    if (!svgStr) return;
    const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
    triggerBlobDownload(blob, `${sanitizeDownloadSlug(spec.title, 'chart')}.svg`);
  }, [resolvedOption, spec.height, spec.title, visualTheme.theme]);

  const handleExportCsv = useCallback(() => {
    if (!tableData) return;
    const esc = (v: string | number) => {
      const raw = String(v ?? '');
      const s = raw.replace(/\r?\n/g, ' ').trim();
      const target = /^[\t\r]/.test(raw) ? raw.replace(/\r?\n/g, ' ') : s;
      const safe =
        /^[=+\-@\t\r]/.test(target) && !/^-?\d+(\.\d+)?$/.test(target)
          ? `'${target}`
          : target;
      return /[",]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const csv = [
      tableData.columns.map(esc).join(','),
      ...tableData.rows.map((r) => r.map(esc).join(',')),
    ].join('\n');
    const blob = new Blob([`\uFEFF${csv}\n`], { type: 'text/csv;charset=utf-8' });
    triggerBlobDownload(blob, `${sanitizeDownloadSlug(spec.title, 'chart')}.csv`);
  }, [spec.title, tableData]);

  // Static light-theme vector SVG rendered strictly for print/PDF export so charts
  // never print with dark-mode chalk bars or clipped right-edge axis labels.
  const printSvgHtml = useMemo(() => {
    if (typeof document === 'undefined' || viewMode !== 'chart') return '';
    try {
      const width = 720;
      const height = Math.min(spec.height ?? 320, 360);
      const offscreen = document.createElement('div');
      offscreen.style.width = `${width}px`;
      offscreen.style.height = `${height}px`;
      const lightThemeName = ensureSwissTheme('light');
      const svgChart = echarts.init(offscreen, lightThemeName, {
        renderer: 'svg',
        ssr: true,
        width,
        height,
      });
      let rawSvg = '';
      try {
        const baseGrid =
          resolvedOption.grid && typeof resolvedOption.grid === 'object' && !Array.isArray(resolvedOption.grid)
            ? (resolvedOption.grid as Record<string, unknown>)
            : {};
        svgChart.setOption(
          {
            ...resolvedOption,
            backgroundColor: '#FFFFFF',
            animation: false,
            grid: {
              outerBoundsMode: 'same',
              ...baseGrid,
              left: typeof baseGrid.left === 'number' ? Math.max(baseGrid.left, 56) : 56,
              right: typeof baseGrid.right === 'number' ? Math.max(baseGrid.right, 44) : 44,
              bottom: typeof baseGrid.bottom === 'number' ? Math.max(baseGrid.bottom, 48) : 48,
            },
          },
          true,
        );
        rawSvg = svgChart.renderToSVGString();
      } finally {
        svgChart.dispose();
      }
      return sanitizeEchartsSvgString(rawSvg, 'width:100%;height:auto;max-height:175mm;display:block');
    } catch {
      return '';
    }
  }, [resolvedOption, spec.height, viewMode]);

  return (
    <div className="bg-paper">
      <div className="print-hide px-4 py-2 bg-desk border-b border-hairline flex flex-wrap items-center justify-between gap-2 text-[11px]">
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
            <>
              <button
                type="button"
                onClick={handleExportSvg}
                className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium"
                title="Download vector SVG for publication"
                data-testid="echarts-download-svg-btn"
              >
                <FileCode2 className="w-3 h-3" aria-hidden="true" />
                SVG
              </button>
              <button
                type="button"
                onClick={handleExportPng}
                className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium"
                title="Download high-resolution PNG"
              >
                <Download className="w-3 h-3" aria-hidden="true" />
                PNG
              </button>
            </>
          )}
          {tableData && (
            <button
              type="button"
              onClick={handleExportCsv}
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium"
              title="Download underlying data as CSV"
              data-testid="echarts-download-csv-btn"
            >
              <FileSpreadsheet className="w-3 h-3" aria-hidden="true" />
              CSV
            </button>
          )}
        </div>
      </div>

      {viewMode === 'chart' ? (
        <>
          <div className="print-hide px-4 py-4">
            <div
              ref={containerRef}
              style={{ height: spec.height ?? 320 }}
              className="w-full"
            />
          </div>
          {printSvgHtml ? (
            <div
              data-testid="echarts-print-svg"
              className="hidden print:block px-3 py-3 bg-white"
              dangerouslySetInnerHTML={{ __html: printSvgHtml }}
            />
          ) : null}
        </>
      ) : (
        tableData && (
          <div className="overflow-x-auto print:overflow-visible px-5 py-4">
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
