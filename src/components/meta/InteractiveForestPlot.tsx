import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import * as echarts from 'echarts/core';
import { CustomChart, type CustomSeriesOption } from 'echarts/charts';
import {
  GridComponent,
  MarkLineComponent,
  TooltipComponent,
  type GridComponentOption,
  type MarkLineComponentOption,
  type TooltipComponentOption,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsType } from 'echarts/core';
import {
  buildEChartsSwissTheme,
  resolveSwissThemeTokens,
} from '../../features/visuals/echartsTheme';
import { useVisualTheme } from '../../features/visuals/visualTheme';
import type {
  ComputedStudyEffect,
  MetaAnalysisComputation,
  MetaModelMode,
} from '../../council/metaAnalysisTypes';
import type { PdfBbox } from '../../council/types';

echarts.use([CustomChart, GridComponent, TooltipComponent, MarkLineComponent, CanvasRenderer]);

type ForestOption = echarts.ComposeOption<
  CustomSeriesOption | GridComponentOption | TooltipComponentOption | MarkLineComponentOption
>;

export interface ForestPdfCellClickPayload {
  studyId: string;
  studyLabel: string;
  docId: string | null;
  page: number | null;
  bbox: PdfBbox | null;
  highlightText: string;
}

export interface InteractiveForestPlotHandle {
  exportPngDataUrl: () => string | null;
}

interface InteractiveForestPlotProps {
  computation: MetaAnalysisComputation;
  model: MetaModelMode;
  onOpenPdfCell: (payload: ForestPdfCellClickPayload) => void;
  selectedStudyId?: string | null;
}

interface ForestRowData {
  kind: 'study' | 'pooled';
  rowIndex: number;
  label: string;
  effect: number;
  ciLow: number;
  ciHigh: number;
  displayEffect: number;
  displayCiLow: number;
  displayCiHigh: number;
  weightPct: number;
  study?: ComputedStudyEffect;
  piLow?: number | null;
  piHigh?: number | null;
}

function escapeTooltipHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const InteractiveForestPlot = forwardRef<
  InteractiveForestPlotHandle,
  InteractiveForestPlotProps
>(function InteractiveForestPlot(
  { computation, model, onOpenPdfCell, selectedStudyId = null },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<EChartsType | null>(null);
  const onOpenPdfCellRef = useRef(onOpenPdfCell);
  onOpenPdfCellRef.current = onOpenPdfCell;

  const includedStudies = useMemo(
    () => computation.studies.filter((s) => s.includedInPool),
    [computation.studies],
  );
  const pooled = model === 'fixed' ? computation.fixed : computation.random;

  const rows = useMemo<ForestRowData[]>(() => {
    if (includedStudies.length === 0) return [];
    const list: ForestRowData[] = [];
    // Index 0 sits at bottom of ECharts yAxis; put Pooled diamond at row 0 and studies above in reverse order
    if (pooled) {
      const pi = model === 'random' ? computation.heterogeneity?.predictionInterval ?? null : null;
      list.push({
        kind: 'pooled',
        rowIndex: 0,
        label: model === 'fixed' ? 'Pooled (Fixed IV)' : 'Pooled (Random DL)',
        effect: pooled.effect,
        ciLow: pooled.ciLow,
        ciHigh: pooled.ciHigh,
        displayEffect: pooled.displayEffect,
        displayCiLow: pooled.displayCiLow,
        displayCiHigh: pooled.displayCiHigh,
        weightPct: 100,
        piLow: pi?.low ?? null,
        piHigh: pi?.high ?? null,
      });
    }
    const baseOffset = pooled ? 1 : 0;
    for (let i = 0; i < includedStudies.length; i += 1) {
      const study = includedStudies[includedStudies.length - 1 - i];
      const weightPct = model === 'fixed' ? study.fixedWeightPct : study.randomWeightPct;
      list.push({
        kind: 'study',
        rowIndex: baseOffset + i,
        label: study.year ? `${study.studyLabel} (${study.year})` : study.studyLabel,
        effect: study.effect,
        ciLow: study.ciLow,
        ciHigh: study.ciHigh,
        displayEffect: study.displayEffect,
        displayCiLow: study.displayCiLow,
        displayCiHigh: study.displayCiHigh,
        weightPct,
        study,
      });
    }
    return list;
  }, [includedStudies, pooled, model, computation.heterogeneity?.predictionInterval]);

  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const selectedStudyIdRef = useRef(selectedStudyId);
  selectedStudyIdRef.current = selectedStudyId;

  const buildSeriesData = (targetStudyId: string | null) =>
    rowsRef.current.map((r) => [
      r.rowIndex,
      r.effect,
      r.ciLow,
      r.ciHigh,
      r.weightPct,
      r.kind === 'pooled' ? 1 : 0,
      r.piLow ?? Number.NaN,
      r.piHigh ?? Number.NaN,
      r.study?.studyId === targetStudyId ? 1 : 0,
    ]);

  useImperativeHandle(
    ref,
    () => ({
      exportPngDataUrl() {
        const inst = chartRef.current;
        if (!inst || inst.isDisposed()) return null;
        const tokens = resolveSwissThemeTokens();
        return inst.getDataURL({
          type: 'png',
          pixelRatio: 2,
          backgroundColor: tokens.paper,
        });
      },
    }),
    [],
  );

  const visualTheme = useVisualTheme();
  const chartHeight = useMemo(() => {
    const rowCount = Math.max(2, rows.length);
    return Math.min(540, Math.max(210, rowCount * 34 + 72));
  }, [rows.length]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || rows.length === 0) return;

    const themeId = visualTheme.theme;
    const themeName = `council-forest-${themeId}`;
    echarts.registerTheme(themeName, buildEChartsSwissTheme(themeId));
    const tokens = resolveSwissThemeTokens(themeId);

    const chart = echarts.init(el, themeName, { renderer: 'canvas' });
    chartRef.current = chart;

    // Compute symmetric/padded X bounds across all CIs + prediction interval + null line
    const domainPoints: number[] = [0];
    for (const r of rows) {
      if (Number.isFinite(r.ciLow)) domainPoints.push(r.ciLow);
      if (Number.isFinite(r.ciHigh)) domainPoints.push(r.ciHigh);
      if (typeof r.piLow === 'number' && Number.isFinite(r.piLow)) domainPoints.push(r.piLow);
      if (typeof r.piHigh === 'number' && Number.isFinite(r.piHigh)) domainPoints.push(r.piHigh);
    }
    const minRaw = Math.min(...domainPoints);
    const maxRaw = Math.max(...domainPoints);
    const span = Math.max(0.4, maxRaw - minRaw);
    const xMin = minRaw - span * 0.12;
    const xMax = maxRaw + span * 0.12;

    const yCategories = rows.map((r) =>
      r.label.length > 26 ? `${r.label.slice(0, 25)}…` : r.label,
    );

    const seriesData = buildSeriesData(selectedStudyIdRef.current);

    const isRatio = computation.isRatioScale;

    const option: ForestOption = {
      animation: true,
      animationDuration: 240,
      grid: {
        top: 24,
        left: 148,
        right: 22,
        bottom: 42,
      },
      tooltip: {
        trigger: 'item',
        confine: true,
        formatter: (params) => {
          const idx = Array.isArray(params) ? params[0]?.dataIndex : params.dataIndex;
          const row = typeof idx === 'number' ? rowsRef.current[idx] : undefined;
          if (!row) return '';
          const fmtNum = (v: unknown, d = 2) =>
            typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : '—';
          const effStr = `${fmtNum(row.displayEffect)} [${fmtNum(row.displayCiLow)}, ${fmtNum(row.displayCiHigh)}]`;
          if (row.kind === 'pooled') {
            const piLine =
              typeof row.piLow === 'number' &&
              typeof row.piHigh === 'number' &&
              Number.isFinite(row.piLow) &&
              Number.isFinite(row.piHigh)
                ? `<br/>95% PI: ${(isRatio ? Math.exp(Math.max(-20, Math.min(20, row.piLow))) : row.piLow).toFixed(2)} to ${(isRatio ? Math.exp(Math.max(-20, Math.min(20, row.piHigh))) : row.piHigh).toFixed(2)}`
                : '';
            return `<strong>${escapeTooltipHtml(row.label)}</strong><br/>Pooled: ${escapeTooltipHtml(effStr)}${piLine}`;
          }
          const pageNote = row.study?.pdfPage
            ? `<br/><span style="opacity:0.8">Click to verify in PDF (p. ${row.study.pdfPage})</span>`
            : row.study?.docId
              ? `<br/><span style="opacity:0.8">Click to open source document</span>`
              : '';
          return `<strong>${escapeTooltipHtml(row.label)}</strong><br/>Effect: ${escapeTooltipHtml(effStr)}<br/>Weight: ${fmtNum(row.weightPct, 1)}%${pageNote}`;
        },
      },
      xAxis: {
        type: 'value',
        min: xMin,
        max: xMax,
        name: isRatio
          ? `${computation.effectMetric === 'logRR' ? 'Risk Ratio' : 'Odds Ratio'} (log scale)`
          : `${computation.effectMetric === 'MD' ? 'Mean Difference' : computation.effectMetric === 'SMD' ? "Hedges' g (SMD)" : 'Effect Size'}`,
        nameLocation: 'middle',
        nameGap: 24,
        axisLabel: {
          formatter: (val: number) => {
            if (!Number.isFinite(val)) return '—';
            return isRatio ? Math.exp(Math.max(-20, Math.min(20, val))).toFixed(2) : Number(val).toFixed(2);
          },
        },
      },
      yAxis: {
        type: 'category',
        data: yCategories,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          fontSize: 11,
          fontFamily: tokens.fontSans,
          color: tokens.ink,
          formatter: (label: string, idx: number) => {
            const row = rowsRef.current[idx];
            const safeLabel = String(label ?? '').replace(/[{}|]/g, '');
            return row?.kind === 'pooled' ? `{pooled|${safeLabel}}` : safeLabel;
          },
          rich: {
            pooled: {
              fontWeight: 700,
              color: tokens.ink,
              fontFamily: tokens.fontSans,
              fontSize: 11,
            },
          },
        },
      },
      series: [
        {
          type: 'custom',
          name: 'ForestPlot',
          cursor: 'pointer',
          encode: { x: [1, 2, 3], y: 0 },
          markLine: {
            silent: true,
            symbol: ['none', 'none'],
            lineStyle: {
              color: tokens.inkMuted,
              width: 1.3,
              type: 'dashed',
            },
            label: {
              show: true,
              position: 'end',
              distance: 4,
              formatter: isRatio ? 'Null (1.0)' : 'Null (0.0)',
              color: tokens.inkMuted,
              fontSize: 10,
              fontFamily: tokens.fontMono,
            },
            data: [{ xAxis: 0 }],
          },
          renderItem: (_params, api) => {
            const rowIdx = Number(api.value(0));
            const eff = Number(api.value(1));
            const lo = Number(api.value(2));
            const hi = Number(api.value(3));
            const weightPct = Number(api.value(4));
            const isPooled = Number(api.value(5)) === 1;
            const piLow = Number(api.value(6));
            const piHigh = Number(api.value(7));
            const isSelected = Number(api.value(8)) === 1;

            if (!Number.isFinite(eff) || !Number.isFinite(lo) || !Number.isFinite(hi)) {
              return null as never;
            }
            const centerPt = api.coord([eff, rowIdx]);
            const lowPt = api.coord([lo, rowIdx]);
            const highPt = api.coord([hi, rowIdx]);
            const cy = centerPt[1];

            if (isPooled) {
              const halfH = 7.5;
              const children: Array<Record<string, unknown>> = [];
              // Optional 95% Prediction Interval whisker behind diamond
              if (Number.isFinite(piLow) && Number.isFinite(piHigh)) {
                const piLoPt = api.coord([piLow, rowIdx]);
                const piHiPt = api.coord([piHigh, rowIdx]);
                children.push({
                  type: 'line',
                  shape: {
                    x1: piLoPt[0],
                    y1: cy,
                    x2: piHiPt[0],
                    y2: cy,
                  },
                  style: {
                    stroke: tokens.ochre,
                    lineWidth: 1.6,
                    lineDash: [4, 3],
                  },
                });
              }
              children.push({
                type: 'polygon',
                shape: {
                  points: [
                    [lowPt[0], cy],
                    [centerPt[0], cy - halfH],
                    [highPt[0], cy],
                    [centerPt[0], cy + halfH],
                  ],
                },
                style: {
                  fill: tokens.forest,
                  stroke: tokens.ink,
                  lineWidth: 1,
                },
              });
              return {
                type: 'group',
                children,
              } as never;
            }

            const sqSize = Math.max(6, Math.min(18, 5 + Math.sqrt(Math.max(0, weightPct)) * 1.55));
            const halfSq = sqSize / 2;
            const capH = 4;

            return {
              type: 'group',
              children: [
                // Invisible hit-box for effortless click-through targeting along full CI span
                {
                  type: 'rect',
                  shape: {
                    x: Math.min(lowPt[0], centerPt[0] - halfSq) - 4,
                    y: cy - 11,
                    width: Math.max(highPt[0] - lowPt[0], sqSize) + 8,
                    height: 22,
                  },
                  style: {
                    fill: isSelected ? `${tokens.accentTint}` : 'rgba(0,0,0,0)',
                  },
                },
                // Horizontal 95% CI whisker
                {
                  type: 'line',
                  shape: {
                    x1: lowPt[0],
                    y1: cy,
                    x2: highPt[0],
                    y2: cy,
                  },
                  style: {
                    stroke: isSelected ? tokens.accentBright : tokens.inkSecondary,
                    lineWidth: isSelected ? 2.2 : 1.6,
                  },
                },
                // Left CI end-cap
                {
                  type: 'line',
                  shape: {
                    x1: lowPt[0],
                    y1: cy - capH,
                    x2: lowPt[0],
                    y2: cy + capH,
                  },
                  style: {
                    stroke: isSelected ? tokens.accentBright : tokens.inkSecondary,
                    lineWidth: 1.4,
                  },
                },
                // Right CI end-cap
                {
                  type: 'line',
                  shape: {
                    x1: highPt[0],
                    y1: cy - capH,
                    x2: highPt[0],
                    y2: cy + capH,
                  },
                  style: {
                    stroke: isSelected ? tokens.accentBright : tokens.inkSecondary,
                    lineWidth: 1.4,
                  },
                },
                // Weight-scaled square
                {
                  type: 'rect',
                  shape: {
                    x: centerPt[0] - halfSq,
                    y: cy - halfSq,
                    width: sqSize,
                    height: sqSize,
                    r: 1.5,
                  },
                  style: {
                    fill: isSelected ? tokens.ochre : tokens.accent,
                    stroke: tokens.paper,
                    lineWidth: 1.2,
                  },
                },
              ],
            } as never;
          },
          data: seriesData,
        },
      ],
    };

    chart.setOption(option);

    chart.on('click', (params) => {
      const idx = params.dataIndex;
      if (typeof idx !== 'number') return;
      const row = rowsRef.current[idx];
      if (!row || row.kind !== 'study' || !row.study) return;
      onOpenPdfCellRef.current({
        studyId: row.study.studyId,
        studyLabel: row.study.studyLabel,
        docId: row.study.docId,
        page: row.study.pdfPage,
        bbox: row.study.pdfBbox,
        highlightText: row.study.sourceTableCellText || row.study.studyLabel,
      });
    });

    const ro = new ResizeObserver(() => {
      if (chartRef.current && !chartRef.current.isDisposed()) {
        chartRef.current.resize();
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      if (!chart.isDisposed()) {
        chart.dispose();
      }
      chartRef.current = null;
    };
  }, [rows, computation.effectMetric, computation.isRatioScale, visualTheme.theme]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || chart.isDisposed() || rows.length === 0) return;
    chart.setOption(
      {
        animation: false,
        series: [
          {
            name: 'ForestPlot',
            data: buildSeriesData(selectedStudyId),
          },
        ],
      },
      { notMerge: false, lazyUpdate: true },
    );
  }, [selectedStudyId, rows]);

  if (rows.length === 0) {
    return (
      <div
        data-testid="forest-plot-empty"
        className="h-44 rounded-lg border border-dashed border-hairline bg-paper/70 flex flex-col items-center justify-center text-center px-6"
      >
        <p className="text-xs font-medium text-ink">
          No human-confirmed studies in the pooled Forest Plot yet
        </p>
        <p className="text-[11px] text-ink-muted mt-1 max-w-md">
          Review the staged rows below, verify extracted numbers against their source PDF cells,
          and click <strong>Confirm Value</strong> to include each study in the pooled estimate.
        </p>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      data-testid="interactive-forest-plot"
      style={{ height: chartHeight }}
      className="w-full rounded-lg border border-hairline bg-paper px-1 py-1.5"
      aria-label="Interactive Forest Plot showing study effect sizes, 95% confidence intervals, weights, and pooled diamond"
    />
  );
});
