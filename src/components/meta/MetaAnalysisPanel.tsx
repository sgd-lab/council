import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  FilePlus2,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { MathFunctionIcon } from '../icons';
import type { StudioFeatureComponentProps } from '../studio/featurePanelRegistry';
import { councilClient } from '../../council/client';
import { COUNCIL_MOTION } from '../../design/motion';
import {
  triggerBlobDownload,
  triggerDataUrlDownload,
} from '../../council/downloadHelper';
import {
  META_EFFECT_METRICS,
  type ComputedStudyEffect,
  type MetaAnalysisComputation,
  type MetaEffectMetric,
  type MetaModelMode,
  type MetaRawInputs,
  type MetaStudyRecord,
} from '../../council/metaAnalysisTypes';
import {
  InteractiveForestPlot,
  type ForestPdfCellClickPayload,
  type InteractiveForestPlotHandle,
} from './InteractiveForestPlot';
import { Button, OptionSelect, Spinner } from '../ui';

const METRIC_LABELS: Record<MetaEffectMetric, string> = {
  SMD: "Hedges' g (SMD)",
  MD: 'Mean Difference (MD)',
  logOR: 'Odds Ratio (logOR)',
  logRR: 'Risk Ratio (logRR)',
  precomputed: 'Pre-computed (Effect + SE/CI)',
};

function fmtPValue(p: number): string {
  if (!Number.isFinite(p)) return '—';
  if (p < 0.0001) return '< 0.0001';
  return p.toFixed(4);
}

function fmtStat(v: number | null | undefined, digits: number): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '—';
}

function roundFinite(v: number | null | undefined, digits: number): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(digits)) : null;
}

function parseOptionalNumber(val: string): number | null {
  const trimmed = val.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/**
 * Builds a valid native `council-visual` ECharts JSON block that renders directly
 * inside RichReportEditor via CouncilVisualExtension -> EChartsEngine.
 */
function buildForestPlotReportVisualMarkdown(
  analysisName: string,
  model: MetaModelMode,
  comp: MetaAnalysisComputation,
): string {
  const included = comp.studies.filter((s) => s.includedInPool);
  const pooled = model === 'fixed' ? comp.fixed : comp.random;
  const isRatio = comp.isRatioScale;

  const categories = [
    ...(pooled ? [`Pooled (${model === 'fixed' ? 'FE-IV' : 'RE-DL'})`] : []),
    ...[...included]
      .reverse()
      .map((s) => (s.year ? `${s.studyLabel} (${s.year})` : s.studyLabel)),
  ];

  const pointData = [
    ...(pooled ? [[roundFinite(pooled.displayEffect, 3), 0]] : []),
    ...[...included].reverse().map((s, idx) => [
      roundFinite(s.displayEffect, 3),
      idx + (pooled ? 1 : 0),
    ]),
  ];

  const ciLowData = [
    ...(pooled ? [[roundFinite(pooled.displayCiLow, 3), 0]] : []),
    ...[...included].reverse().map((s, idx) => [
      roundFinite(s.displayCiLow, 3),
      idx + (pooled ? 1 : 0),
    ]),
  ];

  const ciHighData = [
    ...(pooled ? [[roundFinite(pooled.displayCiHigh, 3), 0]] : []),
    ...[...included].reverse().map((s, idx) => [
      roundFinite(s.displayCiHigh, 3),
      idx + (pooled ? 1 : 0),
    ]),
  ];

  const tabularRows: Array<Array<string | number>> = included.map((s) => [
    s.year ? `${s.studyLabel} (${s.year})` : s.studyLabel,
    roundFinite(s.displayEffect, 3) ?? '—',
    `${fmtStat(s.displayCiLow, 2)} to ${fmtStat(s.displayCiHigh, 2)}`,
    `${fmtStat(model === 'fixed' ? s.fixedWeightPct : s.randomWeightPct, 1)}%`,
  ]);
  if (pooled) {
    tabularRows.push([
      `Pooled (${model === 'fixed' ? 'Fixed-Effect IV' : 'Random-Effects DL'})`,
      roundFinite(pooled.displayEffect, 3) ?? '—',
      `${fmtStat(pooled.displayCiLow, 2)} to ${fmtStat(pooled.displayCiHigh, 2)}`,
      '100.0%',
    ]);
  }

  const h = comp.heterogeneity;
  const subtitle = pooled && h
    ? `${model === 'fixed' ? 'Fixed-Effect IV' : 'Random-Effects DL'} · k = ${comp.includedStudiesCount} confirmed studies · Pooled = ${fmtStat(pooled.displayEffect, 2)} [${fmtStat(pooled.displayCiLow, 2)}, ${fmtStat(pooled.displayCiHigh, 2)}], p = ${fmtPValue(pooled.pValue)} · I² = ${fmtStat(h.iSquared, 1)}%, Q = ${fmtStat(h.q, 2)}, τ² = ${fmtStat(h.tauSquared, 3)}`
    : `${comp.includedStudiesCount} confirmed studies`;

  const spec = {
    kind: 'echarts',
    title: `Forest Plot — ${analysisName}`,
    subtitle,
    unit: isRatio ? (comp.effectMetric === 'logRR' ? 'RR' : 'OR') : comp.effectMetric,
    option: {
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { top: 0 },
      grid: { left: 150, right: 28, top: 44, bottom: 38 },
      xAxis: {
        type: 'value',
        name: isRatio ? 'Ratio (95% CI)' : `${comp.effectMetric} (95% CI)`,
        nameLocation: 'middle',
        nameGap: 24,
      },
      yAxis: {
        type: 'category',
        data: categories,
      },
      series: [
        {
          name: 'Point Estimate',
          type: 'scatter',
          symbol: 'rect',
          symbolSize: 11,
          data: pointData,
          markLine: {
            silent: true,
            symbol: ['none', 'none'],
            lineStyle: { type: 'dashed', width: 1.5 },
            data: [{ xAxis: isRatio ? 1 : 0 }],
          },
        },
        {
          name: '95% CI Lower',
          type: 'scatter',
          symbol: 'diamond',
          symbolSize: 6,
          data: ciLowData,
        },
        {
          name: '95% CI Upper',
          type: 'scatter',
          symbol: 'diamond',
          symbolSize: 6,
          data: ciHighData,
        },
      ],
    },
    tabularData: {
      columns: ['Study', isRatio ? 'Ratio' : 'Effect', '95% CI', 'Weight'],
      rows: tabularRows,
    },
    dataRef: 'meta-analysis-confirmed',
    provenance: {
      status: 'data_bound',
      dataRef: 'meta-analysis-confirmed',
      sourceLabel: 'Human-Confirmed Meta-Analysis',
      verifiedNumericMatches: included.length,
      totalNumericPoints: included.length,
    },
  };

  return `\n\n\`\`\`council-visual\n${JSON.stringify(spec, null, 2)}\n\`\`\`\n`;
}

interface RawInputsEditorProps {
  metric: MetaEffectMetric;
  raw: MetaRawInputs;
  onChange: (next: MetaRawInputs) => void;
}

function RawInputsEditor({ metric, raw, onChange }: RawInputsEditorProps) {
  if (metric === 'MD' || metric === 'SMD') {
    return (
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
        {(
          [
            ['n1', 'n₁'],
            ['mean1', 'Mean₁'],
            ['sd1', 'SD₁'],
            ['n2', 'n₂'],
            ['mean2', 'Mean₂'],
            ['sd2', 'SD₂'],
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="block">
            <span className="block text-[10px] font-mono text-ink-muted mb-0.5">{label}</span>
            <input
              type="number"
              step="any"
              value={raw[key] ?? ''}
              data-testid={`meta-input-${key}`}
              onChange={(e) => onChange({ ...raw, [key]: parseOptionalNumber(e.target.value) })}
              className="w-full px-2 py-1 text-xs font-mono tabular-nums bg-surface border border-hairline rounded text-ink focus:outline-none focus:border-accent"
            />
          </label>
        ))}
      </div>
    );
  }

  if (metric === 'logOR' || metric === 'logRR') {
    return (
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
        {(
          [
            ['events1', 'Events₁'],
            ['total1', 'Total₁'],
            ['events2', 'Events₂'],
            ['total2', 'Total₂'],
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="block">
            <span className="block text-[10px] font-mono text-ink-muted mb-0.5">{label}</span>
            <input
              type="number"
              step="1"
              min="0"
              value={raw[key] ?? ''}
              data-testid={`meta-input-${key}`}
              onChange={(e) => onChange({ ...raw, [key]: parseOptionalNumber(e.target.value) })}
              className="w-full px-2 py-1 text-xs font-mono tabular-nums bg-surface border border-hairline rounded text-ink focus:outline-none focus:border-accent"
            />
          </label>
        ))}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
      {(
        [
          ['effect', 'Effect'],
          ['se', 'SE'],
          ['ciLow', '95% CI Low'],
          ['ciHigh', '95% CI High'],
        ] as const
      ).map(([key, label]) => (
        <label key={key} className="block">
          <span className="block text-[10px] font-mono text-ink-muted mb-0.5">{label}</span>
          <input
            type="number"
            step="any"
            value={raw[key] ?? ''}
            data-testid={`meta-input-${key}`}
            onChange={(e) => onChange({ ...raw, [key]: parseOptionalNumber(e.target.value) })}
            className="w-full px-2 py-1 text-xs font-mono tabular-nums bg-surface border border-hairline rounded text-ink focus:outline-none focus:border-accent"
          />
        </label>
      ))}
    </div>
  );
}

export default function MetaAnalysisPanel({
  session,
  onClose,
  onInsertMarkdown,
  onOpenLibraryPassage,
  onShowToast,
}: StudioFeatureComponentProps) {
  const [analysisName, setAnalysisName] = useState('Primary Outcome');
  const [availableAnalyses, setAvailableAnalyses] = useState<string[]>(['Primary Outcome']);
  const [studies, setStudies] = useState<MetaStudyRecord[]>([]);
  const [computation, setComputation] = useState<MetaAnalysisComputation | null>(null);
  const [model, setModel] = useState<MetaModelMode>('random');
  const [seedMetric, setSeedMetric] = useState<MetaEffectMetric>('SMD');
  const [showLeaveOneOut, setShowLeaveOneOut] = useState(false);
  const [selectedStudyId, setSelectedStudyId] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [busyStudyId, setBusyStudyId] = useState<string | null>(null);
  const [exporting, setExporting] = useState<'csv' | 'svg' | 'png' | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Inline edit state for an existing study
  const [editingStudyId, setEditingStudyId] = useState<string | null>(null);
  const [editMetric, setEditMetric] = useState<MetaEffectMetric>('SMD');
  const [editLabel, setEditLabel] = useState('');
  const [editYear, setEditYear] = useState('');
  const [editRaw, setEditRaw] = useState<MetaRawInputs>({});

  // Add manual study form state
  const [addFormOpen, setAddFormOpen] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newYear, setNewYear] = useState('');
  const [newMetric, setNewMetric] = useState<MetaEffectMetric>('SMD');
  const [newRaw, setNewRaw] = useState<MetaRawInputs>({});
  const [newPage, setNewPage] = useState('');
  const [newCellText, setNewCellText] = useState('');
  const [addingStudy, setAddingStudy] = useState(false);

  const plotRef = useRef<InteractiveForestPlotHandle | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const loadAnalysis = useCallback(
    async (targetName?: string) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setLoading(true);
      setError(null);
      try {
        const res = await councilClient.getMetaAnalysis(session.id, targetName, ctrl.signal);
        if (ctrl.signal.aborted) return;
        setAnalysisName(res.analysisName);
        setAvailableAnalyses(res.availableAnalyses);
        setStudies(res.studies);
        setComputation(res.computation);
        if (res.studies[0]?.effectMetric) {
          setSeedMetric(res.studies[0].effectMetric);
          setNewMetric(res.studies[0].effectMetric);
        }
      } catch (err) {
        if (ctrl.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Unable to load meta-analysis.');
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    },
    [session.id],
  );

  useEffect(() => {
    void loadAnalysis();
    return () => abortRef.current?.abort();
  }, [loadAnalysis]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const computedById = useMemo(() => {
    const map = new Map<string, ComputedStudyEffect>();
    for (const item of computation?.studies ?? []) {
      map.set(item.studyId, item);
    }
    return map;
  }, [computation]);

  const handleOpenPdfCell = useCallback(
    (payload: ForestPdfCellClickPayload) => {
      setSelectedStudyId(payload.studyId);
      if (!payload.docId) {
        onShowToast?.(
          `No linked PDF document for ${payload.studyLabel}. Attach a library PDF or seed from the Evidence Matrix.`,
          3200,
        );
        return;
      }
      if (!onOpenLibraryPassage) {
        onShowToast?.(`Source PDF page ${payload.page ?? 1} (${payload.studyLabel}).`, 2600);
        return;
      }
      onOpenLibraryPassage({
        docId: payload.docId,
        page: payload.page ?? payload.bbox?.page ?? 1,
        bbox: payload.bbox ?? undefined,
        text: payload.highlightText || payload.studyLabel,
      });
      onShowToast?.(
        `Opened ${payload.studyLabel} in PDF Viewer${payload.page ? ` (p. ${payload.page})` : ''}.`,
        2400,
      );
    },
    [onOpenLibraryPassage, onShowToast],
  );

  const handleSeedFromMatrix = async () => {
    if (seeding) return;
    setSeeding(true);
    setError(null);
    try {
      const res = await councilClient.seedMetaAnalysisFromMatrix(session.id, {
        analysisName,
        effectMetric: seedMetric,
      });
      setStudies(res.studies);
      setComputation(res.computation);
      onShowToast?.(
        res.seededCount > 0
          ? `Staged ${res.seededCount} unconfirmed ${res.seededCount === 1 ? 'study' : 'studies'} from Evidence Matrix. Verify & confirm each value.`
          : 'No new numeric studies found in Evidence Matrix — use "+ Add Study" to stage values manually.',
        3400,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to seed from Evidence Matrix.');
    } finally {
      setSeeding(false);
    }
  };

  const handleToggleConfirm = async (study: MetaStudyRecord, nextConfirmed: boolean) => {
    setBusyStudyId(study.id);
    setError(null);
    try {
      const res = await councilClient.updateMetaStudy(study.id, { confirmed: nextConfirmed });
      setStudies((prev) => prev.map((s) => (s.id === res.study.id ? res.study : s)));
      setComputation(res.computation);
      onShowToast?.(
        nextConfirmed
          ? `Confirmed ${res.study.studyLabel} — included in pooled estimate.`
          : `Moved ${res.study.studyLabel} back to pending confirmation.`,
        2400,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update confirmation.');
    } finally {
      setBusyStudyId(null);
    }
  };

  const beginEditStudy = (study: MetaStudyRecord) => {
    setEditingStudyId(study.id);
    setEditMetric(study.effectMetric);
    setEditLabel(study.studyLabel);
    setEditYear(study.year ? String(study.year) : '');
    setEditRaw({ ...study.rawInputs });
  };

  const handleSaveEdit = async (studyId: string, confirmNow: boolean) => {
    setBusyStudyId(studyId);
    setError(null);
    try {
      const parsedYear = parseOptionalNumber(editYear);
      const res = await councilClient.updateMetaStudy(studyId, {
        studyLabel: editLabel.trim() || undefined,
        year: parsedYear !== null ? Math.round(parsedYear) : null,
        effectMetric: editMetric,
        rawInputs: editRaw,
        confirmed: confirmNow,
      });
      setStudies((prev) => prev.map((s) => (s.id === res.study.id ? res.study : s)));
      setComputation(res.computation);
      setEditingStudyId(null);
      onShowToast?.(
        confirmNow
          ? `Saved & confirmed ${res.study.studyLabel}.`
          : `Saved draft numbers for ${res.study.studyLabel}.`,
        2400,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save study edits.');
    } finally {
      setBusyStudyId(null);
    }
  };

  const handleAddStudy = async () => {
    if (!newLabel.trim() || addingStudy) return;
    setAddingStudy(true);
    setError(null);
    try {
      const parsedYear = parseOptionalNumber(newYear);
      const parsedPage = parseOptionalNumber(newPage);
      const res = await councilClient.createMetaStudy(session.id, {
        analysisName,
        effectMetric: newMetric,
        studyLabel: newLabel.trim(),
        year: parsedYear !== null ? Math.round(parsedYear) : null,
        rawInputs: newRaw,
        pdfPage: parsedPage !== null ? Math.max(1, Math.round(parsedPage)) : null,
        sourceTableCellText: newCellText.trim(),
      });
      setStudies((prev) => [...prev, res.study]);
      setComputation(res.computation);
      setNewLabel('');
      setNewYear('');
      setNewRaw({});
      setNewPage('');
      setNewCellText('');
      setAddFormOpen(false);
      onShowToast?.(
        `Staged "${res.study.studyLabel}" (pending human confirmation).`,
        2600,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add study.');
    } finally {
      setAddingStudy(false);
    }
  };

  const activeSessionIdRef = useRef(session.id);
  activeSessionIdRef.current = session.id;

  const handleDeleteStudy = async (study: MetaStudyRecord) => {
    const targetSessionId = session.id;
    setBusyStudyId(study.id);
    setError(null);
    try {
      await councilClient.deleteMetaStudy(study.id);
      if (activeSessionIdRef.current !== targetSessionId) return;
      await loadAnalysis(analysisName);
      if (activeSessionIdRef.current !== targetSessionId) return;
      onShowToast?.(`Removed ${study.studyLabel}.`, 2200);
    } catch (err) {
      if (activeSessionIdRef.current !== targetSessionId) return;
      setError(err instanceof Error ? err.message : 'Failed to remove study.');
    } finally {
      if (activeSessionIdRef.current === targetSessionId) {
        setBusyStudyId(null);
      }
    }
  };

  const handleExport = async (format: 'csv' | 'svg' | 'png') => {
    if (exporting) return;
    if (format === 'png') {
      const dataUrl = plotRef.current?.exportPngDataUrl();
      if (!dataUrl) {
        onShowToast?.('Confirm at least one study to export a Forest Plot PNG.', 2600);
        return;
      }
      triggerDataUrlDownload(dataUrl, `forest-plot-${model}.png`);
      onShowToast?.('Downloaded 2x resolution Forest Plot PNG.', 2400);
      return;
    }

    setExporting(format);
    try {
      const res = await councilClient.exportMetaAnalysis(session.id, {
        format,
        model,
        analysisName,
        download: true,
      });
      triggerBlobDownload(res.blob, res.filename);
      onShowToast?.(`Exported ${res.filename}.`, 2400);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()}.`);
    } finally {
      setExporting(null);
    }
  };

  const handleInsertIntoReport = () => {
    if (!computation || computation.includedStudiesCount === 0 || !onInsertMarkdown) {
      onShowToast?.('Confirm at least one study before inserting the Forest Plot.', 2800);
      return;
    }
    const md = buildForestPlotReportVisualMarkdown(analysisName, model, computation);
    onInsertMarkdown(md);
    onShowToast?.('Inserted interactive Forest Plot visual block into manuscript.', 3000);
  };

  const pooled = computation ? (model === 'fixed' ? computation.fixed : computation.random) : null;
  const het = computation?.heterogeneity ?? null;
  const looEntries = computation
    ? model === 'fixed'
      ? computation.leaveOneOut.fixed
      : computation.leaveOneOut.random
    : [];

  return (
    <motion.aside
      key="meta-analysis-drawer"
      role="dialog"
      aria-label="Meta-Analysis — Interactive Forest Plot and Human-Confirmed Studies"
      data-testid="meta-analysis-panel"
      initial={{ x: '100%', opacity: 0.7 }}
      animate={{ x: 0, opacity: 1 }}
      exit={{ x: '100%', opacity: 0.7 }}
      transition={COUNCIL_MOTION.springDrawer}
      className="print-hide absolute right-0 top-0 bottom-0 z-30 w-[820px] max-w-[98%] bg-elevated border-l border-hairline-strong shadow-[var(--shadow-popover)] flex flex-col"
    >
      {/* Header */}
      <div className="px-5 py-3.5 border-b border-hairline bg-paper flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <MathFunctionIcon className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-[13px] font-semibold text-ink truncate">
                Meta-Analysis &amp; Interactive Forest Plot
              </h2>
              <span className="font-mono text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-recessed text-ink-muted border border-hairline">
                Closed-Form · 0 LLM Math
              </span>
            </div>
            <p className="text-[11px] text-ink-muted truncate">
              Fixed-Effect IV &amp; Random-Effects DerSimonian-Laird · Click any study or number to inspect its source PDF cell
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => void loadAnalysis(analysisName)}
            title="Refresh meta-analysis"
            aria-label="Refresh meta-analysis"
            data-testid="meta-refresh-btn"
          >
            <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={onClose}
            aria-label="Close Meta-Analysis"
            data-testid="meta-close-btn"
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {/* Mandatory Human-in-the-Loop Confirmation Gate Banner */}
      <div
        data-testid="meta-confirmation-banner"
        className={`px-5 py-2.5 border-b border-hairline flex flex-wrap items-center justify-between gap-2 shrink-0 ${
          computation && computation.pendingCount > 0 ? 'bg-warn-tint/50' : 'bg-desk/80'
        }`}
      >
        <div className="flex items-center gap-2 text-[11.5px]">
          {computation && computation.pendingCount > 0 ? (
            <AlertTriangle className="w-4 h-4 text-signal-warn shrink-0" aria-hidden="true" />
          ) : (
            <ShieldCheck className="w-4 h-4 text-signal-done shrink-0" aria-hidden="true" />
          )}
          <span className="text-ink">
            <strong className="tabular-nums">
              {computation ? computation.confirmedCount : 0} of {computation ? computation.totalStudies : 0}
            </strong>{' '}
            studies confirmed by human reviewer
            {computation && computation.pendingCount > 0 ? (
              <span className="text-signal-warn font-medium">
                {' '}
                ({computation.pendingCount} pending confirmation excluded from pooled estimate)
              </span>
            ) : (
              <span className="text-ink-muted"> (0 pending confirmation excluded from pooled estimate)</span>
            )}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {availableAnalyses.length > 1 && (
            <OptionSelect
              ariaLabel="Select meta-analysis outcome"
              value={analysisName}
              onChange={(nextName) => {
                setAnalysisName(nextName);
                void loadAnalysis(nextName);
              }}
              options={availableAnalyses.map((name) => ({ value: name, label: name }))}
              size="xs"
              minMenuWidth="w-[220px]"
              className="max-w-[180px] bg-paper"
            />
          )}
          <OptionSelect<MetaEffectMetric>
            testId="meta-metric-select"
            ariaLabel="Effect size metric"
            value={seedMetric}
            onChange={setSeedMetric}
            options={META_EFFECT_METRICS.map((m) => ({
              value: m,
              label: METRIC_LABELS[m],
              meta: m,
            }))}
            size="xs"
            minMenuWidth="w-[240px]"
            className="bg-paper"
          />
          <Button
            variant="outline"
            size="xs"
            disabled={seeding}
            onClick={() => void handleSeedFromMatrix()}
            data-testid="meta-seed-matrix-btn"
          >
            <Database className="size-3 mr-1" aria-hidden="true" />
            {seeding ? 'Seeding…' : 'Seed from Matrix'}
          </Button>
          <Button
            variant="outline"
            size="xs"
            onClick={() => {
              setNewMetric(seedMetric);
              setAddFormOpen((v) => !v);
            }}
            data-testid="meta-add-study-btn"
          >
            <Plus className="size-3 mr-1" aria-hidden="true" />
            Add Study
          </Button>
        </div>
      </div>

      {/* Controls & Live Statistics Strip */}
      <div className="px-5 py-3 border-b border-hairline bg-surface shrink-0 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="Meta-analysis pooling model"
            className="inline-flex items-center p-0.5 rounded-lg bg-recessed border border-hairline"
          >
            <button
              type="button"
              role="tab"
              aria-selected={model === 'fixed'}
              data-testid="meta-model-fixed"
              onClick={() => setModel('fixed')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                model === 'fixed'
                  ? 'bg-paper text-ink shadow-xs border border-hairline'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              Fixed-Effect (IV)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={model === 'random'}
              data-testid="meta-model-random"
              onClick={() => setModel('random')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                model === 'random'
                  ? 'bg-paper text-ink shadow-xs border border-hairline'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              Random-Effects (DL)
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant={showLeaveOneOut ? 'secondary' : 'outline'}
              size="xs"
              onClick={() => setShowLeaveOneOut((v) => !v)}
              data-testid="meta-toggle-loo-btn"
            >
              <SlidersHorizontal className="size-3 mr-1" aria-hidden="true" />
              Leave-One-Out
            </Button>
            <Button
              variant="outline"
              size="xs"
              disabled={exporting !== null}
              onClick={() => void handleExport('csv')}
              data-testid="meta-export-csv-btn"
            >
              <Download className="size-3 mr-1" aria-hidden="true" />
              CSV
            </Button>
            <Button
              variant="outline"
              size="xs"
              disabled={exporting !== null}
              onClick={() => void handleExport('svg')}
              data-testid="meta-export-svg-btn"
            >
              <Download className="size-3 mr-1" aria-hidden="true" />
              SVG
            </Button>
            <Button
              variant="outline"
              size="xs"
              disabled={exporting !== null}
              onClick={() => void handleExport('png')}
              data-testid="meta-export-png-btn"
            >
              <Download className="size-3 mr-1" aria-hidden="true" />
              PNG
            </Button>
            {onInsertMarkdown && (
              <Button
                variant="default"
                size="xs"
                disabled={!computation || computation.includedStudiesCount === 0}
                onClick={handleInsertIntoReport}
                data-testid="meta-insert-report-btn"
              >
                <FilePlus2 className="size-3 mr-1" aria-hidden="true" />
                Insert Forest Plot into Report
              </Button>
            )}
          </div>
        </div>

        {/* Live I² / Q / τ² / p / Pooled Estimate Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          <div className="rounded-lg border border-hairline bg-paper px-2.5 py-1.5">
            <div className="text-[10px] uppercase tracking-wider text-ink-muted">
              Pooled ({model === 'fixed' ? 'FE' : 'RE-DL'})
            </div>
            <div
              data-testid="meta-stat-pooled"
              className="text-xs font-semibold font-mono text-ink tabular-nums mt-0.5 leading-snug"
            >
              {pooled ? (
                <>
                  <span>{fmtStat(pooled.displayEffect, 2)}</span>
                  <span className="block text-[10.5px] font-medium text-ink-secondary">
                    [{fmtStat(pooled.displayCiLow, 2)}, {fmtStat(pooled.displayCiHigh, 2)}]
                  </span>
                </>
              ) : (
                '—'
              )}
            </div>
            <div className="text-[10px] font-mono text-ink-muted tabular-nums mt-0.5">
              {pooled ? `Z = ${fmtStat(pooled.zScore, 2)} · p ${fmtPValue(pooled.pValue)}` : 'Confirm studies'}
            </div>
          </div>

          <div className="rounded-lg border border-hairline bg-paper px-2.5 py-1.5">
            <div className="text-[10px] uppercase tracking-wider text-ink-muted">Heterogeneity I²</div>
            <div
              data-testid="meta-stat-i2"
              className={`text-xs font-semibold font-mono tabular-nums mt-0.5 ${
                het && het.iSquared >= 50 ? 'text-signal-warn' : 'text-signal-done'
              }`}
            >
              {het ? `${fmtStat(het.iSquared, 1)}%` : '—'}
            </div>
            <div className="text-[10px] font-mono text-ink-muted tabular-nums">
              {het
                ? het.iSquared < 25
                  ? 'Low'
                  : het.iSquared < 50
                    ? 'Moderate'
                    : het.iSquared < 75
                      ? 'Substantial'
                      : 'Considerable'
                : 'k >= 2 needed'}
            </div>
          </div>

          <div className="rounded-lg border border-hairline bg-paper px-2.5 py-1.5">
            <div className="text-[10px] uppercase tracking-wider text-ink-muted">Cochran&apos;s Q</div>
            <div
              data-testid="meta-stat-q"
              className="text-xs font-semibold font-mono text-ink tabular-nums mt-0.5"
            >
              {het ? `${fmtStat(het.q, 2)} (df=${het.df})` : '—'}
            </div>
            <div className="text-[10px] font-mono text-ink-muted tabular-nums">
              {het ? `p_Q = ${fmtPValue(het.pQ)}` : '—'}
            </div>
          </div>

          <div className="rounded-lg border border-hairline bg-paper px-2.5 py-1.5">
            <div className="text-[10px] uppercase tracking-wider text-ink-muted">DerSimonian τ²</div>
            <div
              data-testid="meta-stat-tau2"
              className="text-xs font-semibold font-mono text-ink tabular-nums mt-0.5"
            >
              {het ? fmtStat(het.tauSquared, 4) : '—'}
            </div>
            <div className="text-[10px] font-mono text-ink-muted tabular-nums truncate">
              {het?.predictionInterval
                ? `PI [${fmtStat(het.predictionInterval.displayLow, 2)}, ${fmtStat(het.predictionInterval.displayHigh, 2)}]`
                : 'PI requires k >= 3'}
            </div>
          </div>

          <div className="rounded-lg border border-hairline bg-paper px-2.5 py-1.5">
            <div className="text-[10px] uppercase tracking-wider text-ink-muted">Egger&apos;s Test</div>
            <div
              data-testid="meta-stat-egger"
              className={`text-xs font-semibold font-mono tabular-nums mt-0.5 ${
                computation?.egger?.significantAsymmetry ? 'text-signal-warn' : 'text-ink'
              }`}
            >
              {computation?.egger
                ? `b₀ = ${fmtStat(computation.egger.intercept, 2)}`
                : 'k >= 3 req.'}
            </div>
            <div className="text-[10px] font-mono text-ink-muted tabular-nums">
              {computation?.egger ? `p = ${fmtPValue(computation.egger.pValue)}` : 'Small-study check'}
            </div>
          </div>
        </div>
      </div>

      {/* Main Scrollable Content */}
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4 bg-desk/50">
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-signal-error/30 bg-error-tint px-3.5 py-2 text-xs text-signal-error flex items-center justify-between gap-2"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss error"
              className="text-signal-error/80 hover:text-signal-error"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Inline Add Study Form */}
        {addFormOpen && (
          <div
            data-testid="meta-add-study-form"
            className="rounded-lg border border-accent/40 bg-paper p-3.5 space-y-2.5"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-ink">
                Stage New Study Row (Starts Unconfirmed Until Verified)
              </span>
              <button
                type="button"
                onClick={() => setAddFormOpen(false)}
                className="text-ink-muted hover:text-ink"
                aria-label="Cancel add study"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="Study label (e.g., Chen et al.)"
                data-testid="meta-new-label"
                className="sm:col-span-2 px-2.5 py-1.5 text-xs bg-surface border border-hairline rounded text-ink focus:outline-none focus:border-accent"
              />
              <input
                type="number"
                value={newYear}
                onChange={(e) => setNewYear(e.target.value)}
                placeholder="Year (e.g., 2024)"
                data-testid="meta-new-year"
                className="px-2.5 py-1.5 text-xs font-mono bg-surface border border-hairline rounded text-ink focus:outline-none focus:border-accent"
              />
              <OptionSelect<MetaEffectMetric>
                testId="meta-new-metric"
                ariaLabel="New study effect size metric"
                value={newMetric}
                onChange={setNewMetric}
                options={META_EFFECT_METRICS.map((m) => ({
                  value: m,
                  label: METRIC_LABELS[m],
                  meta: m,
                }))}
                size="xs"
                fullWidth
                minMenuWidth="w-[240px]"
                className="bg-surface"
              />
            </div>
            <RawInputsEditor metric={newMetric} raw={newRaw} onChange={setNewRaw} />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="number"
                min="1"
                value={newPage}
                onChange={(e) => setNewPage(e.target.value)}
                placeholder="PDF Page (optional)"
                className="px-2.5 py-1 text-xs font-mono bg-surface border border-hairline rounded text-ink"
              />
              <input
                type="text"
                value={newCellText}
                onChange={(e) => setNewCellText(e.target.value)}
                placeholder="Source table cell text (optional)"
                className="sm:col-span-2 px-2.5 py-1 text-xs bg-surface border border-hairline rounded text-ink"
              />
            </div>
            <div className="flex justify-end gap-1.5">
              <Button variant="ghost" size="xs" onClick={() => setAddFormOpen(false)}>
                Cancel
              </Button>
              <Button
                variant="default"
                size="xs"
                disabled={addingStudy || !newLabel.trim()}
                onClick={() => void handleAddStudy()}
                data-testid="meta-save-new-study-btn"
              >
                {addingStudy ? 'Staging…' : 'Stage Study (Unconfirmed)'}
              </Button>
            </div>
          </div>
        )}

        {loading && !computation ? (
          <div className="py-16 flex flex-col items-center justify-center gap-2 text-ink-muted">
            <Spinner size="sm" />
            <span className="text-xs">Computing meta-analysis…</span>
          </div>
        ) : computation ? (
          <>
            {/* Interactive ECharts Forest Plot */}
            <section className="space-y-1.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                  Interactive Forest Plot — Click any study square or CI bar to verify source PDF cell
                </h3>
                <span className="text-[11px] font-mono text-ink-muted tabular-nums">
                  {computation.includedStudiesCount} included · {computation.effectMetric}
                </span>
              </div>
              <InteractiveForestPlot
                ref={plotRef}
                computation={computation}
                model={model}
                selectedStudyId={selectedStudyId}
                onOpenPdfCell={handleOpenPdfCell}
              />
            </section>

            {/* Optional Leave-One-Out Sensitivity Table */}
            {showLeaveOneOut && (
              <section
                data-testid="meta-loo-section"
                className="rounded-lg border border-hairline bg-paper overflow-hidden"
              >
                <div className="px-3.5 py-2 border-b border-hairline bg-surface flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-ink">
                    Leave-One-Out Sensitivity Analysis ({model === 'fixed' ? 'Fixed-Effect IV' : 'Random-Effects DL'})
                  </h3>
                  <span className="text-[11px] text-ink-muted">
                    Pooled estimate when each study is omitted
                  </span>
                </div>
                {looEntries.length === 0 ? (
                  <div className="px-4 py-5 text-xs text-ink-muted text-center">
                    Confirm at least 2 studies to run leave-one-out sensitivity analysis.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-hairline bg-desk/50 text-[10.5px] uppercase tracking-wider text-ink-muted">
                          <th className="text-left px-3 py-1.5 font-medium">Omitted Study</th>
                          <th className="text-right px-3 py-1.5 font-medium">Pooled [95% CI]</th>
                          <th className="text-right px-3 py-1.5 font-medium">p-value</th>
                          <th className="text-right px-3 py-1.5 font-medium">I² (%)</th>
                          <th className="text-right px-3 py-1.5 font-medium">τ²</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-hairline font-mono tabular-nums">
                        {looEntries.map((entry) => (
                          <tr key={entry.omittedStudyId} className="hover:bg-desk/40">
                            <td className="px-3 py-1.5 font-sans text-ink">
                              Omitting {entry.omittedStudyLabel}
                            </td>
                            <td className="px-3 py-1.5 text-right text-ink">
                              {entry.displayEffect.toFixed(2)} [{entry.displayCiLow.toFixed(2)},{' '}
                              {entry.displayCiHigh.toFixed(2)}]
                            </td>
                            <td className="px-3 py-1.5 text-right text-ink-muted">
                              {fmtPValue(entry.pValue)}
                            </td>
                            <td className="px-3 py-1.5 text-right text-ink-muted">
                              {entry.iSquared.toFixed(1)}%
                            </td>
                            <td className="px-3 py-1.5 text-right text-ink-muted">
                              {entry.tauSquared.toFixed(4)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            )}

            {/* Staging & Human-Confirmation Table */}
            <section className="rounded-lg border border-hairline bg-paper overflow-hidden">
              <div className="px-3.5 py-2 border-b border-hairline bg-surface flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-ink">
                  Study Staging &amp; Human-Confirmation Table ({studies.length})
                </h3>
                <span className="text-[11px] text-ink-muted">
                  Click any effect or page chip to open its exact PDF cell
                </span>
              </div>

              {studies.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-ink-muted">
                  No studies staged yet. Click <strong>Seed from Matrix</strong> to pull extracted numeric
                  cells with PDF page coordinates, or <strong>Add Study</strong> to enter values manually.
                </div>
              ) : (
                <div className="divide-y divide-hairline" data-testid="meta-studies-table">
                  {studies.map((study) => {
                    const compRow = computedById.get(study.id);
                    const isEditing = editingStudyId === study.id;
                    const isBusy = busyStudyId === study.id;
                    const weight =
                      compRow && compRow.includedInPool
                        ? model === 'fixed'
                          ? compRow.fixedWeightPct
                          : compRow.randomWeightPct
                        : 0;
                    const hasValidMath = Boolean(compRow && !compRow.validationError);

                    return (
                      <div
                        key={study.id}
                        data-testid={`meta-study-row-${study.confirmed ? 'confirmed' : 'pending'}`}
                        data-study-id={study.id}
                        className={`px-3.5 py-2.5 transition-colors ${
                          study.confirmed
                            ? 'bg-paper hover:bg-desk/40'
                            : 'bg-recessed/55 text-ink-muted opacity-85 hover:opacity-100'
                        } ${selectedStudyId === study.id ? 'ring-1 ring-inset ring-accent/50' : ''}`}
                      >
                        {isEditing ? (
                          <div className="space-y-2.5">
                            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                              <input
                                type="text"
                                value={editLabel}
                                onChange={(e) => setEditLabel(e.target.value)}
                                className="sm:col-span-2 px-2 py-1 text-xs bg-surface border border-hairline rounded text-ink"
                              />
                              <input
                                type="number"
                                value={editYear}
                                onChange={(e) => setEditYear(e.target.value)}
                                placeholder="Year"
                                className="px-2 py-1 text-xs font-mono bg-surface border border-hairline rounded text-ink"
                              />
                              <OptionSelect<MetaEffectMetric>
                                ariaLabel="Edit study effect size metric"
                                value={editMetric}
                                onChange={setEditMetric}
                                options={META_EFFECT_METRICS.map((m) => ({
                                  value: m,
                                  label: METRIC_LABELS[m],
                                  meta: m,
                                }))}
                                size="xs"
                                fullWidth
                                minMenuWidth="w-[240px]"
                                className="bg-surface"
                              />
                            </div>
                            <RawInputsEditor
                              metric={editMetric}
                              raw={editRaw}
                              onChange={setEditRaw}
                            />
                            <div className="flex justify-end gap-1.5">
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => setEditingStudyId(null)}
                              >
                                Cancel
                              </Button>
                              <Button
                                variant="outline"
                                size="xs"
                                disabled={isBusy}
                                onClick={() => void handleSaveEdit(study.id, false)}
                              >
                                Save Draft
                              </Button>
                              <Button
                                variant="default"
                                size="xs"
                                disabled={isBusy}
                                onClick={() => void handleSaveEdit(study.id, true)}
                                data-testid={`meta-save-confirm-${study.id}`}
                              >
                                <Check className="size-3 mr-1" aria-hidden="true" />
                                Save &amp; Confirm
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`text-xs font-semibold truncate ${
                                    study.confirmed ? 'text-ink' : 'text-ink-muted'
                                  }`}
                                >
                                  {study.studyLabel}
                                  {study.year ? ` (${study.year})` : ''}
                                </span>
                                <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-surface border border-hairline text-ink-muted">
                                  {study.effectMetric}
                                </span>
                                {study.confirmed ? (
                                  <span className="inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded bg-done-tint text-signal-done border border-signal-done/25">
                                    <CheckCircle2 className="w-2.5 h-2.5" aria-hidden="true" />
                                    Confirmed
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded bg-warn-tint text-signal-warn border border-signal-warn/25">
                                    Pending — Excluded from pool
                                  </span>
                                )}
                                {compRow?.continuityCorrected && (
                                  <span
                                    title="0.5 Haldane-Anscombe continuity correction applied for zero cell"
                                    className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-recessed text-ink-muted border border-hairline"
                                  >
                                    +0.5 CC
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                                {hasValidMath && compRow ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleOpenPdfCell({
                                        studyId: study.id,
                                        studyLabel: study.studyLabel,
                                        docId: study.docId,
                                        page: study.pdfPage,
                                        bbox: study.pdfBbox,
                                        highlightText: study.sourceTableCellText || study.studyLabel,
                                      })
                                    }
                                    data-testid={`meta-cell-link-${study.id}`}
                                    title="Click to inspect this study's source table cell in PDF Viewer"
                                    className="font-mono tabular-nums text-accent hover:underline inline-flex items-center gap-1"
                                  >
                                    <span>
                                      {compRow.displayEffect.toFixed(2)} [
                                      {compRow.displayCiLow.toFixed(2)},{' '}
                                      {compRow.displayCiHigh.toFixed(2)}]
                                    </span>
                                    {study.confirmed && (
                                      <span className="text-ink-muted">
                                        · Wt {weight.toFixed(1)}%
                                      </span>
                                    )}
                                    {(study.docId || study.pdfPage) && (
                                      <span className="inline-flex items-center gap-0.5 text-[10px] text-ink-muted">
                                        <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
                                        {study.pdfPage ? `p.${study.pdfPage}` : 'PDF'}
                                      </span>
                                    )}
                                  </button>
                                ) : (
                                  <span className="text-[11px] text-signal-warn">
                                    {compRow?.validationError ?? 'Enter numeric values to compute effect'}
                                  </span>
                                )}
                                {study.sourceTableCellText && (
                                  <span className="text-ink-faint truncate max-w-[260px]">
                                    “{study.sourceTableCellText}”
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              {!study.confirmed ? (
                                <Button
                                  variant="default"
                                  size="xs"
                                  disabled={isBusy || !hasValidMath}
                                  onClick={() => void handleToggleConfirm(study, true)}
                                  data-testid={`meta-confirm-btn-${study.id}`}
                                  title={
                                    hasValidMath
                                      ? 'Confirm extracted numbers and include study in pooled estimate'
                                      : 'Edit numeric inputs first before confirming'
                                  }
                                >
                                  <Check className="size-3 mr-1" aria-hidden="true" />
                                  Confirm Value
                                </Button>
                              ) : (
                                <Button
                                  variant="outline"
                                  size="xs"
                                  disabled={isBusy}
                                  onClick={() => void handleToggleConfirm(study, false)}
                                  data-testid={`meta-unconfirm-btn-${study.id}`}
                                >
                                  Unconfirm
                                </Button>
                              )}
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                onClick={() => beginEditStudy(study)}
                                title="Edit study numbers"
                                aria-label={`Edit ${study.studyLabel}`}
                                data-testid={`meta-edit-btn-${study.id}`}
                              >
                                <Pencil className="size-3.5" aria-hidden="true" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                disabled={isBusy}
                                onClick={() => void handleDeleteStudy(study)}
                                title="Remove study"
                                aria-label={`Remove ${study.studyLabel}`}
                                data-testid={`meta-delete-btn-${study.id}`}
                              >
                                <Trash2 className="size-3.5" aria-hidden="true" />
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        ) : null}
      </div>
    </motion.aside>
  );
}
