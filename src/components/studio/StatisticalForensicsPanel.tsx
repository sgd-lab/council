import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Info,
  Loader2,
  Percent,
  RefreshCw,
} from 'lucide-react';
import { withAuthFetchInit } from '../../council/apiAuth';
import { MathCalculatorIcon, MathFunctionIcon } from '../icons';
import { OptionSelect } from '../ui';

export type ForensicsFindingKind =
  | 'grim_inconsistency'
  | 'statcheck_decision_error'
  | 'statcheck_p_mismatch'
  | 'percentage_mismatch'
  | 'denominator_mismatch';

export type ForensicsSeverity = 'error' | 'warning' | 'info';
export type StatTestType = 't' | 'F' | 'chi2' | 'r' | 'z';

export interface ForensicsLocation {
  source: 'manuscript' | 'matrix' | 'table';
  line?: number;
  columnId?: string;
  evidenceId?: string;
  snippet: string;
}

export interface ForensicsFinding {
  id: string;
  kind: ForensicsFindingKind;
  severity: ForensicsSeverity;
  message: string;
  reported: string;
  expected: string;
  location: ForensicsLocation;
  details: Record<string, number | string | boolean | null>;
}

export interface GrimCheckResult {
  reportedMean: number;
  decimals: number;
  sampleSize: number;
  items: number;
  consistent: boolean;
  closestAchievableMean: number;
  location: ForensicsLocation;
}

export interface StatcheckResult {
  testType: StatTestType;
  statistic: number;
  df1?: number;
  df2?: number;
  reportedOperator: '=' | '<' | '>' | '<=' | '>=';
  reportedP: number;
  computedP: number;
  decisionError: boolean;
  pMismatch: boolean;
  consistent: boolean;
  location: ForensicsLocation;
}

export interface PercentageCheckResult {
  kind: 'ratio' | 'table_sum';
  numerator?: number;
  denominator?: number;
  reportedPercent: number;
  expectedPercent: number;
  consistent: boolean;
  issue?: 'percentage_mismatch' | 'denominator_mismatch';
  location: ForensicsLocation;
}

export interface StatisticalForensicsSummary {
  totalChecks: number;
  grimChecks: number;
  grimInconsistencies: number;
  statcheckTests: number;
  statcheckDecisionErrors: number;
  statcheckPMismatches: number;
  percentageChecks: number;
  percentageMismatches: number;
  denominatorMismatches: number;
  errorCount: number;
  warningCount: number;
  passRate: number;
}

export interface StatisticalForensicsReport {
  version: '1.0';
  generatedAt: string;
  alpha: number;
  summary: StatisticalForensicsSummary;
  findings: ForensicsFinding[];
  grimResults: GrimCheckResult[];
  statcheckResults: StatcheckResult[];
  percentageResults: PercentageCheckResult[];
}

export interface StatisticalForensicsPanelProps {
  councilId?: string;
  report?: StatisticalForensicsReport | null;
  onReportLoaded?: (report: StatisticalForensicsReport) => void;
  onJumpToText?: (location: ForensicsLocation) => void;
  onInspectEvidence?: (evidenceId: string) => void;
}

type CategoryFilter = 'all' | 'statcheck' | 'grim' | 'percentage';

const KIND_META: Record<
  ForensicsFindingKind,
  { label: string; category: Exclude<CategoryFilter, 'all'> }
> = {
  statcheck_decision_error: {
    label: 'Decision Error',
    category: 'statcheck',
  },
  statcheck_p_mismatch: {
    label: 'p-Value Mismatch',
    category: 'statcheck',
  },
  grim_inconsistency: {
    label: 'GRIM Inconsistency',
    category: 'grim',
  },
  percentage_mismatch: {
    label: 'Percentage Mismatch',
    category: 'percentage',
  },
  denominator_mismatch: {
    label: 'Denominator Mismatch',
    category: 'percentage',
  },
};

const SEVERITY_STYLE: Record<
  ForensicsSeverity,
  { label: string; className: string; Icon: typeof AlertOctagon }
> = {
  error: {
    label: 'Error',
    className: 'bg-error-tint border-error-border text-signal-error',
    Icon: AlertOctagon,
  },
  warning: {
    label: 'Warning',
    className: 'bg-warn-tint border-warn-border text-signal-warn',
    Icon: AlertTriangle,
  },
  info: {
    label: 'Info',
    className: 'bg-desk border-hairline text-ink-secondary',
    Icon: Info,
  },
};

export const StatisticalForensicsPanel = memo(function StatisticalForensicsPanel({
  councilId,
  report: externalReport,
  onReportLoaded,
  onJumpToText,
  onInspectEvidence,
}: StatisticalForensicsPanelProps) {
  const [localReport, setLocalReport] = useState<StatisticalForensicsReport | null>(
    externalReport ?? null,
  );
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | ForensicsSeverity>('all');
  const [running, setRunning] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const activeCouncilIdRef = useRef(councilId);
  const abortControllerRef = useRef<AbortController | null>(null);
  activeCouncilIdRef.current = councilId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setRunning(false);
    setErrorMessage(null);
  }, [councilId]);

  useEffect(() => {
    if (externalReport !== undefined) {
      setLocalReport(externalReport);
    }
  }, [externalReport]);

  const handleRunForensics = useCallback(async () => {
    if (!councilId || running) return;
    const targetCouncilId = councilId;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setRunning(true);
    setErrorMessage(null);
    try {
      const res = await fetch(
        `/api/councils/${encodeURIComponent(targetCouncilId)}/forensics`,
        withAuthFetchInit({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
          signal: controller.signal,
        }),
      );
      const data = await res.json().catch(() => ({}));
      if (controller.signal.aborted || !mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) {
        return;
      }
      if (!res.ok) {
        throw new Error(
          (data as { error?: string }).error || `Forensics check failed (${res.status})`,
        );
      }
      const nextReport =
        (data as { report?: StatisticalForensicsReport }).report ??
        (data as StatisticalForensicsReport);
      setLocalReport(nextReport);
      onReportLoaded?.(nextReport);
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current || activeCouncilIdRef.current !== targetCouncilId) {
        return;
      }
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to execute statistical forensics audit.',
      );
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (mountedRef.current && activeCouncilIdRef.current === targetCouncilId) {
        setRunning(false);
      }
    }
  }, [councilId, onReportLoaded, running]);

  const activeReport = localReport;

  const filteredFindings = useMemo(() => {
    if (!activeReport) return [];
    return activeReport.findings.filter((finding) => {
      if (severityFilter !== 'all' && finding.severity !== severityFilter) {
        return false;
      }
      if (categoryFilter !== 'all' && KIND_META[finding.kind].category !== categoryFilter) {
        return false;
      }
      return true;
    });
  }, [activeReport, categoryFilter, severityFilter]);

  const passRatePct = activeReport
    ? Math.round(activeReport.summary.passRate * 100)
    : 0;

  return (
    <section
      data-testid="statistical-forensics-panel"
      className="rounded-2xl border border-hairline bg-paper overflow-hidden flex flex-col"
    >
      <div className="px-4 py-3.5 border-b border-hairline bg-paper flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2">
            <MathFunctionIcon className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
            <h3 className="font-editorial text-[16px] font-semibold text-ink">
              Statistical Forensics Audit
            </h3>
          </div>
          <p className="text-[11.5px] text-ink-muted">
            Deterministic GRIM, Statcheck (t/F/χ²/r/z), and percentage/denominator verification
          </p>
        </div>

        {councilId && (
          <button
            type="button"
            disabled={running}
            onClick={() => void handleRunForensics()}
            data-testid="run-forensics-btn"
            className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-lg disabled:opacity-50"
          >
            {running ? (
              <Loader2 className="w-3.5 h-3.5 council-spinner-step" aria-hidden="true" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>{running ? 'Auditing…' : 'Run Forensics'}</span>
          </button>
        )}
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="mx-4 mt-3 text-[12px] text-signal-error bg-error-tint border border-error-border rounded-lg px-3 py-2"
        >
          {errorMessage}
        </div>
      )}

      {!activeReport ? (
        <div className="px-6 py-10 text-center space-y-2.5 bg-desk/40">
          <MathCalculatorIcon className="w-6 h-6 text-ink-muted mx-auto" aria-hidden="true" />
          <p className="text-[13px] font-medium text-ink">
            No statistical forensics audit run yet
          </p>
          <p className="text-[12px] text-ink-muted max-w-md mx-auto leading-relaxed">
            Run deterministic GRIM, Statcheck, and ratio/percentage checks across manuscript prose and extraction matrix tables at zero LLM cost.
          </p>
        </div>
      ) : (
        <div className="p-4 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="rounded-xl border border-hairline bg-desk px-3 py-2.5">
              <div className="text-[10.5px] uppercase tracking-[0.04em] text-ink-muted font-semibold">
                Pass Rate
              </div>
              <div
                className={`mt-0.5 font-mono text-[18px] font-semibold tabular-nums ${
                  activeReport.summary.errorCount > 0
                    ? 'text-signal-error'
                    : activeReport.summary.warningCount > 0
                      ? 'text-signal-warn'
                      : 'text-signal-done'
                }`}
              >
                {passRatePct}%
              </div>
              <div className="text-[10.5px] font-mono text-ink-faint tabular-nums">
                {activeReport.summary.totalChecks} checks · α={activeReport.alpha}
              </div>
            </div>

            <div className="rounded-xl border border-hairline bg-desk px-3 py-2.5">
              <div className="text-[10.5px] uppercase tracking-[0.04em] text-ink-muted font-semibold">
                Statcheck
              </div>
              <div className="mt-0.5 font-mono text-[18px] font-semibold text-ink tabular-nums">
                {activeReport.summary.statcheckTests}
              </div>
              <div className="text-[10.5px] font-mono text-ink-muted tabular-nums">
                {activeReport.summary.statcheckDecisionErrors} decision ·{' '}
                {activeReport.summary.statcheckPMismatches} p-mismatch
              </div>
            </div>

            <div className="rounded-xl border border-hairline bg-desk px-3 py-2.5">
              <div className="text-[10.5px] uppercase tracking-[0.04em] text-ink-muted font-semibold">
                GRIM Means
              </div>
              <div className="mt-0.5 font-mono text-[18px] font-semibold text-ink tabular-nums">
                {activeReport.summary.grimChecks}
              </div>
              <div className="text-[10.5px] font-mono text-ink-muted tabular-nums">
                {activeReport.summary.grimInconsistencies} inconsistent
              </div>
            </div>

            <div className="rounded-xl border border-hairline bg-desk px-3 py-2.5">
              <div className="text-[10.5px] uppercase tracking-[0.04em] text-ink-muted font-semibold">
                Ratios &amp; %
              </div>
              <div className="mt-0.5 font-mono text-[18px] font-semibold text-ink tabular-nums">
                {activeReport.summary.percentageChecks}
              </div>
              <div className="text-[10.5px] font-mono text-ink-muted tabular-nums">
                {activeReport.summary.percentageMismatches +
                  activeReport.summary.denominatorMismatches}{' '}
                flagged
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              role="tablist"
              aria-label="Forensics category filter"
              className="inline-flex items-center p-0.5 rounded-lg bg-desk border border-hairline"
            >
              {(
                [
                  { id: 'all' as const, label: `All (${activeReport.findings.length})` },
                  {
                    id: 'statcheck' as const,
                    label: `Statcheck (${
                      activeReport.summary.statcheckDecisionErrors +
                      activeReport.summary.statcheckPMismatches
                    })`,
                  },
                  {
                    id: 'grim' as const,
                    label: `GRIM (${activeReport.summary.grimInconsistencies})`,
                  },
                  {
                    id: 'percentage' as const,
                    label: `Percentages (${
                      activeReport.summary.percentageMismatches +
                      activeReport.summary.denominatorMismatches
                    })`,
                  },
                ] as const
              ).map(({ id, label }) => {
                const active = categoryFilter === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setCategoryFilter(id)}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-elevated text-ink border border-hairline-strong shadow-xs'
                        : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            <OptionSelect<'all' | ForensicsSeverity>
              ariaLabel="Filter findings by severity"
              value={severityFilter}
              onChange={setSeverityFilter}
              size="sm"
              minMenuWidth="w-40"
              options={[
                { value: 'all', label: 'Severity: All' },
                { value: 'error', label: 'Errors only' },
                { value: 'warning', label: 'Warnings only' },
                { value: 'info', label: 'Info only' },
              ]}
            />
          </div>

          {filteredFindings.length === 0 ? (
            <div className="rounded-xl border border-done-border bg-done-tint/45 px-4 py-6 text-center space-y-1.5">
              <CheckCircle2 className="w-5 h-5 text-signal-done mx-auto" aria-hidden="true" />
              <p className="text-[12.5px] font-medium text-ink">
                {activeReport.findings.length === 0
                  ? 'All statistical checks passed with zero inconsistencies.'
                  : 'No findings match the current filter.'}
              </p>
            </div>
          ) : (
            <div className="space-y-2.5 max-h-[48vh] overflow-y-auto pr-0.5">
              {filteredFindings.map((finding) => {
                const sev = SEVERITY_STYLE[finding.severity];
                const SevIcon = sev.Icon;
                const kindMeta = KIND_META[finding.kind];

                return (
                  <article
                    key={finding.id}
                    data-testid={`forensics-finding-${finding.id}`}
                    className="rounded-xl border border-hairline bg-desk p-3.5 space-y-2"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border font-mono text-[10px] font-medium ${sev.className}`}
                        >
                          <SevIcon className="w-3 h-3" aria-hidden="true" />
                          {sev.label}
                        </span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-hairline bg-paper font-mono text-[10px] text-ink-secondary">
                          {kindMeta.category === 'percentage' ? (
                            <Percent className="w-2.5 h-2.5 text-accent" aria-hidden="true" />
                          ) : (
                            <MathFunctionIcon className="w-2.5 h-2.5 text-accent" aria-hidden="true" />
                          )}
                          {kindMeta.label}
                        </span>
                        <span className="font-mono text-[10.5px] text-ink-muted">
                          {finding.location.source}
                          {typeof finding.location.line === 'number'
                            ? ` · L${finding.location.line}`
                            : ''}
                          {finding.location.evidenceId ? ` · ${finding.location.evidenceId}` : ''}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {onJumpToText && (
                          <button
                            type="button"
                            onClick={() => onJumpToText(finding.location)}
                            data-testid={`forensics-jump-${finding.id}`}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-hairline bg-paper text-[11px] font-medium text-accent hover:border-accent transition-colors"
                          >
                            <span>Jump to text</span>
                            <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                          </button>
                        )}
                        {finding.location.evidenceId && onInspectEvidence && (
                          <button
                            type="button"
                            onClick={() => onInspectEvidence(finding.location.evidenceId!)}
                            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-2 py-1 rounded-md text-[11px] font-medium"
                          >
                            Inspect Source
                          </button>
                        )}
                      </div>
                    </div>

                    <p className="text-[12.5px] text-ink leading-snug">{finding.message}</p>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11.5px] font-mono tabular-nums">
                      <div className="rounded-lg bg-paper border border-hairline px-2.5 py-1.5">
                        <span className="text-ink-faint mr-1.5">Reported:</span>
                        <span className="text-signal-error">{finding.reported}</span>
                      </div>
                      <div className="rounded-lg bg-paper border border-hairline px-2.5 py-1.5">
                        <span className="text-ink-faint mr-1.5">Expected:</span>
                        <span className="text-signal-done">{finding.expected}</span>
                      </div>
                    </div>

                    {finding.location.snippet && (
                      <blockquote className="rounded-lg bg-paper border border-hairline px-3 py-2 font-editorial text-[12px] text-ink-secondary leading-relaxed">
                        “{finding.location.snippet}”
                      </blockquote>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
});
