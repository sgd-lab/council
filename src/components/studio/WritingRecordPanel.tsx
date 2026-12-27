import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import * as echarts from 'echarts/core';
import { BarChart, type BarSeriesOption } from 'echarts/charts';
import {
  GridComponent,
  LegendComponent,
  TooltipComponent,
  type GridComponentOption,
  type LegendComponentOption,
  type TooltipComponentOption,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import {
  Check,
  Copy,
  Download,
  FilePlus2,
  History,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { FingerprintLockIcon } from '../icons';
import {
  requestOpenRevisionHistory,
  type StudioFeatureComponentProps,
} from './featurePanelRegistry';
import { councilClient } from '../../council/client';
import { COUNCIL_MOTION } from '../../design/motion';
import {
  WRITING_RECORD_HONESTY_CAVEAT,
  type DisclosureTemplateId,
  type WritingOrigin,
  type WritingRecordExportFormat,
  type WritingRecordSummary,
  type WritingRecordTimelineItem,
} from '../../council/writingRecordTypes';
import {
  DISCLOSURE_TEMPLATES,
  formatActiveDuration,
  generateAiUseDisclosureStatement,
} from '../../council/aiUseStatementGenerator';
import { WRITING_RECORD_UPDATED_EVENT } from '../editor/WritingRecordExtension';
import { Button, Spinner } from '../ui';

echarts.use([BarChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

type DailyChartOption = echarts.ComposeOption<
  BarSeriesOption | GridComponentOption | TooltipComponentOption | LegendComponentOption
>;

const ORIGIN_FILTERS: ReadonlyArray<{ id: 'all' | WritingOrigin; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'typed', label: 'Typed' },
  { id: 'pasted', label: 'Pasted' },
  { id: 'ai_drafted', label: 'AI-Drafted' },
  { id: 'ai_edited', label: 'AI-Edited' },
  { id: 'imported', label: 'Imported' },
];

const ORIGIN_BADGE_STYLES: Record<WritingOrigin, { label: string; className: string }> = {
  typed: {
    label: 'Typed',
    className: 'bg-done-tint text-signal-done border-signal-done/25',
  },
  pasted: {
    label: 'Pasted',
    className: 'bg-warn-tint text-signal-warn border-signal-warn/25',
  },
  ai_drafted: {
    label: 'AI-Drafted',
    className: 'bg-accent/10 text-accent border-accent/25',
  },
  ai_edited: {
    label: 'AI-Edited',
    className: 'bg-recessed text-ink border-hairline-strong',
  },
  imported: {
    label: 'Imported',
    className: 'bg-recessed text-ink-muted border-hairline',
  },
};

function formatStorageFootprint(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTimestampShort(ms: number): string {
  try {
    return new Date(ms).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(ms);
  }
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

interface DailyBreakdownChartProps {
  summary: WritingRecordSummary;
}

const DailyBreakdownChart = memo(function DailyBreakdownChart({
  summary,
}: DailyBreakdownChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const hasBuckets = summary.dailyBuckets.length > 0;

  const chartOption = useMemo<DailyChartOption | null>(() => {
    if (!hasBuckets) return null;
    const dates = summary.dailyBuckets.map((b) => b.date.slice(5)); // MM-DD
    return {
      animation: true,
      animationDuration: 260,
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        confine: true,
      },
      legend: {
        bottom: 0,
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { fontSize: 11, color: '#64748b' },
      },
      grid: {
        top: 12,
        left: 42,
        right: 12,
        bottom: 34,
      },
      xAxis: {
        type: 'category',
        data: dates,
        axisLine: { lineStyle: { color: '#cbd5e1' } },
        axisLabel: { fontSize: 10, color: '#64748b' },
      },
      yAxis: {
        type: 'value',
        name: 'Words',
        nameTextStyle: { fontSize: 10, color: '#64748b' },
        splitLine: { lineStyle: { color: '#e2e8f0', type: 'dashed' } },
        axisLabel: { fontSize: 10, color: '#64748b' },
      },
      series: [
        {
          name: 'Typed',
          type: 'bar',
          stack: 'words',
          barMaxWidth: 28,
          itemStyle: { color: '#15803d', borderRadius: [0, 0, 0, 0] },
          data: summary.dailyBuckets.map((b) => b.typed),
        },
        {
          name: 'Pasted',
          type: 'bar',
          stack: 'words',
          barMaxWidth: 28,
          itemStyle: { color: '#d97706' },
          data: summary.dailyBuckets.map((b) => b.pasted),
        },
        {
          name: 'AI-Drafted',
          type: 'bar',
          stack: 'words',
          barMaxWidth: 28,
          itemStyle: { color: '#4f46e5' },
          data: summary.dailyBuckets.map((b) => b.ai_drafted),
        },
        {
          name: 'AI-Edited',
          type: 'bar',
          stack: 'words',
          barMaxWidth: 28,
          itemStyle: { color: '#7c3aed' },
          data: summary.dailyBuckets.map((b) => b.ai_edited),
        },
        {
          name: 'Imported',
          type: 'bar',
          stack: 'words',
          barMaxWidth: 28,
          itemStyle: { color: '#78716c' },
          data: summary.dailyBuckets.map((b) => b.imported),
        },
      ],
    };
  }, [hasBuckets, summary.dailyBuckets]);

  const latestOptionRef = useRef<DailyChartOption | null>(chartOption);
  latestOptionRef.current = chartOption;
  const appliedOptionRef = useRef<DailyChartOption | null>(null);

  // Initialize/dispose ECharts instance once when chart mounts (not on every bucket refresh).
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !hasBuckets) return;

    const chart = echarts.init(el, undefined, { renderer: 'canvas' });
    chartRef.current = chart;
    if (latestOptionRef.current) {
      chart.setOption(latestOptionRef.current, true);
      appliedOptionRef.current = latestOptionRef.current;
    }

    const observer = new ResizeObserver(() => {
      if (chartRef.current && !chartRef.current.isDisposed()) {
        chartRef.current.resize();
      }
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      if (!chart.isDisposed()) {
        chart.dispose();
      }
      chartRef.current = null;
      appliedOptionRef.current = null;
    };
  }, [hasBuckets]);

  // Update existing ECharts instance in-place via setOption() when daily buckets change.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || chart.isDisposed() || !chartOption) return;
    if (appliedOptionRef.current === chartOption) return;
    chart.setOption(chartOption, true);
    appliedOptionRef.current = chartOption;
  }, [chartOption]);

  if (summary.dailyBuckets.length === 0) {
    return (
      <div
        data-testid="writing-record-chart-empty"
        className="h-44 rounded-lg border border-dashed border-hairline bg-paper/70 flex flex-col items-center justify-center text-center px-6"
      >
        <p className="text-xs font-medium text-ink">No daily writing activity logged yet</p>
        <p className="text-[11px] text-ink-muted mt-1 max-w-md">
          Start typing or revising your manuscript. Editor activity is aggregated locally into compact
          30-second windows with zero keystroke bloat and zero LLM token cost.
        </p>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      data-testid="writing-record-daily-chart"
      className="h-52 w-full rounded-lg border border-hairline bg-paper p-2"
      aria-label="Daily authorship breakdown chart showing typed, pasted, AI-drafted, AI-edited, and imported words"
    />
  );
});

export default function WritingRecordPanel({
  session,
  onClose,
  onInsertMarkdown,
  onShowToast,
}: StudioFeatureComponentProps) {
  const [activeTab, setActiveTab] = useState<'timeline' | 'disclosure'>('timeline');
  const [summary, setSummary] = useState<WritingRecordSummary | null>(null);
  const [timeline, setTimeline] = useState<WritingRecordTimelineItem[]>([]);
  const [timelineTotal, setTimelineTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [originFilter, setOriginFilter] = useState<'all' | WritingOrigin>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Disclosure Statement Builder state
  const [template, setTemplate] = useState<DisclosureTemplateId>('university_thesis');
  const [authorName, setAuthorName] = useState('');
  const [institutionOrVenue, setInstitutionOrVenue] = useState('');
  const [customTasksNote, setCustomTasksNote] = useState('');
  const [copiedStatement, setCopiedStatement] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<WritingRecordExportFormat | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  const loadData = useCallback(
    async (opts?: { resetOffset?: boolean; nextOrigin?: 'all' | WritingOrigin; nextSearch?: string }) => {
      const targetOrigin = opts?.nextOrigin ?? originFilter;
      const targetSearch = opts?.nextSearch ?? debouncedSearchQuery;
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      setLoading(true);
      setError(null);
      try {
        const [sumRes, tlRes] = await Promise.all([
          councilClient.getWritingRecordSummary(session.id, ctrl.signal),
          councilClient.getWritingRecordTimeline(
            session.id,
            {
              limit: 40,
              offset: 0,
              origin: targetOrigin,
              order: 'desc',
              search: targetSearch.trim() || undefined,
            },
            ctrl.signal,
          ),
        ]);
        if (ctrl.signal.aborted) return;
        setSummary(sumRes.summary);
        setTimeline(tlRes.items);
        setTimelineTotal(tlRes.total);
        setHasMore(tlRes.hasMore);
      } catch (err) {
        if (ctrl.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Unable to load writing record.');
      } finally {
        if (!ctrl.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [session.id, originFilter, debouncedSearchQuery],
  );

  useEffect(() => {
    void loadData({ resetOffset: true });
    return () => {
      abortRef.current?.abort();
    };
  }, [loadData]);

  // Auto-refresh whenever TipTap flushes a new telemetry window for this session
  useEffect(() => {
    const onUpdated = (event: Event) => {
      const custom = event as CustomEvent<{ sessionId?: string }>;
      if (custom.detail?.sessionId === session.id) {
        void loadData({ resetOffset: true });
      }
    };
    window.addEventListener(WRITING_RECORD_UPDATED_EVENT, onUpdated);
    return () => {
      window.removeEventListener(WRITING_RECORD_UPDATED_EVENT, onUpdated);
    };
  }, [session.id, loadData]);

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

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const handleLoadMore = async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const res = await councilClient.getWritingRecordTimeline(session.id, {
        limit: 40,
        offset: timeline.length,
        origin: originFilter,
        order: 'desc',
        search: searchQuery.trim() || undefined,
      });
      setTimeline((prev) => [...prev, ...res.items]);
      setTimelineTotal(res.total);
      setHasMore(res.hasMore);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load more timeline entries.');
    } finally {
      setLoadingMore(false);
    }
  };

  const generatedStatement = useMemo(() => {
    if (!summary) return null;
    return generateAiUseDisclosureStatement(summary, {
      template,
      manuscriptTitle: session.title || session.researchBrief || 'this manuscript',
      authorName,
      institutionOrVenue,
      customTasksNote,
    });
  }, [summary, template, session.title, session.researchBrief, authorName, institutionOrVenue, customTasksNote]);

  const handleCopyStatement = async () => {
    if (!generatedStatement) return;
    try {
      await navigator.clipboard.writeText(generatedStatement.markdown);
      setCopiedStatement(true);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setCopiedStatement(false), 2000);
      onShowToast?.('Copied AI-Use Disclosure Statement to clipboard.', 2500);
    } catch {
      onShowToast?.('Clipboard unavailable — use Export Markdown instead.', 3000);
    }
  };

  const handleInsertAppendix = () => {
    if (!generatedStatement || !onInsertMarkdown) return;
    onInsertMarkdown(`\n\n${generatedStatement.markdown}\n`);
    onShowToast?.('Inserted AI-Use Disclosure Statement into manuscript appendix.', 3000);
  };

  const handleExportPacket = async (format: WritingRecordExportFormat) => {
    if (exportingFormat) return;
    setExportingFormat(format);
    try {
      const result = await councilClient.exportWritingRecordPacket(session.id, {
        format,
        template,
        manuscriptTitle: session.title || session.researchBrief || undefined,
        authorName: authorName.trim() || undefined,
        institutionOrVenue: institutionOrVenue.trim() || undefined,
        customTasksNote: customTasksNote.trim() || undefined,
        download: true,
      });
      triggerBlobDownload(result.blob, result.filename);
      onShowToast?.(`Exported Writing Record packet (${result.filename}).`, 2800);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Export failed.';
      setError(msg);
    } finally {
      setExportingFormat(null);
    }
  };

  const handleJumpToRevision = (revisionId: string) => {
    onClose();
    requestOpenRevisionHistory(session.id, revisionId);
  };

  const aiCombinedPct = summary ? Math.round((summary.pctAiDrafted + summary.pctAiEdited) * 10) / 10 : 0;
  const aiCombinedWords = summary
    ? summary.wordsByOrigin.ai_drafted + summary.wordsByOrigin.ai_edited
    : 0;

  return (
    <motion.aside
      key="writing-record-drawer"
      role="dialog"
      aria-label="My Writing Record — Local Authorship Telemetry and AI-Use Disclosure"
      data-testid="writing-record-panel"
      initial={{ x: '100%', opacity: 0.7 }}
      animate={{ x: 0, opacity: 1 }}
      exit={{ x: '100%', opacity: 0.7 }}
      transition={COUNCIL_MOTION.springDrawer}
      className="print-hide absolute right-0 top-0 bottom-0 z-30 w-[760px] max-w-[97%] bg-elevated border-l border-hairline-strong shadow-[var(--shadow-popover)] flex flex-col"
    >
      {/* Header */}
      <div className="px-5 py-3.5 border-b border-hairline bg-paper flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <FingerprintLockIcon className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-[13px] font-semibold text-ink truncate">My Writing Record</h2>
              <span className="font-mono text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-recessed text-ink-muted border border-hairline">
                100% Local · 0 LLM Tokens
              </span>
            </div>
            <p className="text-[11px] text-ink-muted truncate">
              Authorship process timeline, daily breakdown &amp; academic AI-use disclosure
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => void loadData({ resetOffset: true })}
            title="Refresh writing record"
            aria-label="Refresh writing record"
            data-testid="writing-record-refresh-btn"
          >
            <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={onClose}
            aria-label="Close Writing Record"
            data-testid="writing-record-close-btn"
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {/* Mandatory Honest Framing Banner */}
      <div
        data-testid="writing-record-honesty-banner"
        className="px-5 py-2.5 border-b border-hairline bg-desk/80 flex items-start gap-2.5 shrink-0"
      >
        <ShieldCheck className="w-4 h-4 text-ink-muted shrink-0 mt-0.5" aria-hidden="true" />
        <p className="text-[11.5px] leading-snug text-ink-muted">
          <span className="font-semibold text-ink">Honest Framing: </span>
          {WRITING_RECORD_HONESTY_CAVEAT}
        </p>
      </div>

      {/* Metrics Strip */}
      <div className="px-5 py-3 border-b border-hairline bg-surface shrink-0">
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          <div className="rounded-lg border border-hairline bg-paper px-2.5 py-2">
            <div className="text-[10px] uppercase tracking-wider text-ink-muted">Active Time</div>
            <div
              data-testid="wr-metric-active-time"
              className="text-[13px] font-semibold text-ink tabular-nums mt-0.5 truncate"
            >
              {summary ? formatActiveDuration(summary.totalActiveMinutes) : '—'}
            </div>
            <div className="text-[10px] text-ink-muted tabular-nums">
              {summary ? `${summary.sessionCount} ${summary.sessionCount === 1 ? 'session' : 'sessions'}` : '…'}
            </div>
          </div>

          <div className="rounded-lg border border-hairline bg-paper px-2.5 py-2">
            <div className="text-[10px] uppercase tracking-wider text-ink-muted">Typed</div>
            <div
              data-testid="wr-metric-typed"
              className="text-[13px] font-semibold text-signal-done tabular-nums mt-0.5"
            >
              {summary ? `${summary.pctTyped.toFixed(1)}%` : '—'}
            </div>
            <div className="text-[10px] text-ink-muted tabular-nums">
              {summary ? `${summary.wordsByOrigin.typed.toLocaleString('en-US')} words` : '…'}
            </div>
          </div>

          <div className="rounded-lg border border-hairline bg-paper px-2.5 py-2">
            <div className="text-[10px] uppercase tracking-wider text-ink-muted">Pasted</div>
            <div
              data-testid="wr-metric-pasted"
              className="text-[13px] font-semibold text-signal-warn tabular-nums mt-0.5"
            >
              {summary ? `${summary.pctPasted.toFixed(1)}%` : '—'}
            </div>
            <div className="text-[10px] text-ink-muted tabular-nums">
              {summary ? `${summary.wordsByOrigin.pasted.toLocaleString('en-US')} words` : '…'}
            </div>
          </div>

          <div className="rounded-lg border border-hairline bg-paper px-2.5 py-2">
            <div className="text-[10px] uppercase tracking-wider text-ink-muted">AI-Assisted</div>
            <div
              data-testid="wr-metric-ai"
              className="text-[13px] font-semibold text-accent tabular-nums mt-0.5"
            >
              {summary ? `${aiCombinedPct.toFixed(1)}%` : '—'}
            </div>
            <div className="text-[10px] text-ink-muted tabular-nums">
              {summary ? `${aiCombinedWords.toLocaleString('en-US')} words` : '…'}
            </div>
          </div>

          <div className="rounded-lg border border-hairline bg-paper px-2.5 py-2">
            <div className="text-[10px] uppercase tracking-wider text-ink-muted">Local Chain</div>
            <div
              data-testid="wr-metric-chain"
              className={`text-[12px] font-semibold tabular-nums mt-0.5 flex items-center gap-1 ${
                summary?.chainIntegrity.valid === false ? 'text-signal-error' : 'text-ink'
              }`}
            >
              {summary?.chainIntegrity.valid === false ? (
                <ShieldAlert className="w-3.5 h-3.5 text-signal-error shrink-0" aria-hidden="true" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5 text-signal-done shrink-0" aria-hidden="true" />
              )}
              <span>{summary?.chainIntegrity.valid === false ? 'Flagged' : 'Verified'}</span>
            </div>
            <div className="text-[10px] text-ink-muted tabular-nums">
              {summary
                ? `${summary.totalEvents} win · ${formatStorageFootprint(summary.estimatedStorageBytes)}`
                : '…'}
            </div>
          </div>
        </div>

        {/* Internal tab switcher */}
        <div className="mt-3 flex items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="Writing Record sections"
            className="inline-flex items-center p-0.5 rounded-lg bg-recessed border border-hairline"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'timeline'}
              data-testid="wr-tab-timeline"
              onClick={() => setActiveTab('timeline')}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                activeTab === 'timeline'
                  ? 'bg-paper text-ink shadow-xs border border-hairline'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              Timeline &amp; Breakdown
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'disclosure'}
              data-testid="wr-tab-disclosure"
              onClick={() => setActiveTab('disclosure')}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                activeTab === 'disclosure'
                  ? 'bg-paper text-ink shadow-xs border border-hairline'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              AI-Use Disclosure Builder
            </button>
          </div>

          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="xs"
              disabled={exportingFormat !== null}
              onClick={() => void handleExportPacket('json')}
              data-testid="wr-export-json-btn"
              title="Download structured Writing Record JSON packet"
            >
              <Download className="size-3 mr-1" aria-hidden="true" />
              JSON
            </Button>
            <Button
              variant="outline"
              size="xs"
              disabled={exportingFormat !== null}
              onClick={() => void handleExportPacket('md')}
              data-testid="wr-export-md-btn"
              title="Download Markdown Writing Record packet"
            >
              <Download className="size-3 mr-1" aria-hidden="true" />
              MD
            </Button>
            <Button
              variant="outline"
              size="xs"
              disabled={exportingFormat !== null}
              onClick={() => void handleExportPacket('html')}
              data-testid="wr-export-html-btn"
              title="Download print / PDF-ready HTML Writing Record packet"
            >
              <Download className="size-3 mr-1" aria-hidden="true" />
              Print HTML
            </Button>
          </div>
        </div>
      </div>

      {/* Main Scrollable Content */}
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4 bg-desk/50">
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-signal-error/30 bg-error-tint px-3.5 py-2.5 text-xs text-signal-error flex items-center justify-between gap-2"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              className="text-signal-error/80 hover:text-signal-error"
              aria-label="Dismiss error"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {loading && !summary ? (
          <div className="py-16 flex flex-col items-center justify-center gap-2 text-ink-muted">
            <Spinner size="sm" />
            <span className="text-xs">Loading local writing record…</span>
          </div>
        ) : activeTab === 'timeline' && summary ? (
          <>
            {/* Daily Stacked ECharts Breakdown */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                  Daily Authorship Activity
                </h3>
                {summary.modelsUsed.length > 0 && (
                  <span className="text-[11px] text-ink-muted font-mono truncate max-w-[360px]">
                    Models: {summary.modelsUsed.join(', ')}
                  </span>
                )}
              </div>
              <DailyBreakdownChart summary={summary} />
            </section>

            {/* Filterable Chronological Session Log */}
            <section className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1 flex-wrap">
                  {ORIGIN_FILTERS.map((flt) => {
                    const active = originFilter === flt.id;
                    return (
                      <button
                        key={flt.id}
                        type="button"
                        data-testid={`wr-filter-${flt.id}`}
                        onClick={() => setOriginFilter(flt.id)}
                        className={`px-2 py-1 text-[11px] font-medium rounded-md border transition-colors ${
                          active
                            ? 'bg-paper text-ink border-hairline-strong shadow-xs'
                            : 'bg-transparent text-ink-muted border-transparent hover:text-ink hover:bg-recessed/70'
                        }`}
                      >
                        {flt.label}
                      </button>
                    );
                  })}
                </div>

                <div className="relative">
                  <Search
                    className="w-3.5 h-3.5 text-ink-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter section or model…"
                    data-testid="wr-search-input"
                    className="pl-7 pr-2.5 py-1 text-xs bg-paper border border-hairline rounded-md text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent w-48"
                  />
                </div>
              </div>

              <div className="rounded-lg border border-hairline bg-paper overflow-hidden">
                <div className="px-3 py-2 border-b border-hairline bg-surface flex items-center justify-between text-[11px] text-ink-muted">
                  <span>
                    Chronological Session Log ({timelineTotal.toLocaleString('en-US')} windows)
                  </span>
                  <span className="font-mono text-[10px]">
                    Net {summary.netWords >= 0 ? '+' : ''}
                    {summary.netWords.toLocaleString('en-US')} words
                  </span>
                </div>

                {timeline.length === 0 ? (
                  <div className="px-4 py-8 text-center text-xs text-ink-muted">
                    No writing windows match the current filter.
                  </div>
                ) : (
                  <ul className="divide-y divide-hairline" data-testid="wr-timeline-list">
                    {timeline.map((item) => {
                      const badge = ORIGIN_BADGE_STYLES[item.origin];
                      return (
                        <li
                          key={item.id}
                          data-testid={`wr-timeline-item-${item.origin}`}
                          className="px-3.5 py-2.5 flex items-start justify-between gap-3 hover:bg-desk/40 transition-colors"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`inline-flex items-center px-1.5 py-0.5 text-[10px] font-medium rounded border ${badge.className}`}
                              >
                                {badge.label}
                              </span>
                              <span className="font-mono text-[11px] font-medium text-ink tabular-nums">
                                +{item.wordsAdded}w
                                {item.wordsDeleted > 0 ? ` / -${item.wordsDeleted}w` : ''}
                              </span>
                              <span className="text-[11px] text-ink-muted tabular-nums">
                                · {Math.max(1, Math.round(item.durationMs / 1000))}s
                              </span>
                              <span className="text-[11px] text-ink-faint tabular-nums">
                                · {formatTimestampShort(item.createdAt)}
                              </span>
                            </div>

                            <div className="text-xs text-ink truncate">
                              {item.sectionHeading ? (
                                <span className="font-medium">{item.sectionHeading}</span>
                              ) : (
                                <span className="text-ink-muted italic">Untitled section</span>
                              )}
                              {(item.modelId || item.promptSummary) && (
                                <span className="text-ink-muted">
                                  {' — '}
                                  {[item.modelId, item.promptSummary].filter(Boolean).join(' · ')}
                                </span>
                              )}
                            </div>
                          </div>

                          {item.linkedRevision && (
                            <button
                              type="button"
                              onClick={() => handleJumpToRevision(item.linkedRevision!.revisionId)}
                              data-testid={`wr-jump-revision-${item.linkedRevision.revisionId}`}
                              title={`Open Revision History at Rev ${item.linkedRevision.revisionNumber} (${item.linkedRevision.label})`}
                              className="shrink-0 inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-ink-muted hover:text-ink bg-surface hover:bg-recessed border border-hairline rounded-md transition-colors"
                            >
                              <History className="w-3 h-3 text-accent" aria-hidden="true" />
                              <span className="tabular-nums">
                                Rev {item.linkedRevision.revisionNumber}
                              </span>
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}

                {hasMore && (
                  <div className="p-2.5 border-t border-hairline bg-surface flex justify-center">
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={loadingMore}
                      onClick={() => void handleLoadMore()}
                      data-testid="wr-load-more-btn"
                    >
                      {loadingMore ? 'Loading…' : `Load more (${timelineTotal - timeline.length} remaining)`}
                    </Button>
                  </div>
                )}
              </div>
            </section>
          </>
        ) : activeTab === 'disclosure' && summary && generatedStatement ? (
          <section className="space-y-4">
            {/* Template Selector */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold uppercase tracking-wider text-ink-muted block">
                Academic / Publisher Template (0 LLM Tokens)
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {DISCLOSURE_TEMPLATES.map((tpl) => {
                  const selected = template === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      data-testid={`wr-template-${tpl.id}`}
                      onClick={() => setTemplate(tpl.id)}
                      className={`text-left rounded-lg border px-3 py-2.5 transition-colors ${
                        selected
                          ? 'bg-paper border-accent ring-1 ring-accent/30'
                          : 'bg-paper/70 border-hairline hover:border-hairline-strong hover:bg-paper'
                      }`}
                    >
                      <div className="text-xs font-semibold text-ink">{tpl.shortLabel}</div>
                      <div className="text-[11px] text-ink-muted mt-0.5 line-clamp-2">
                        {tpl.description}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Optional Metadata Inputs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 rounded-lg border border-hairline bg-paper p-3">
              <div>
                <label
                  htmlFor="wr-author-input"
                  className="block text-[11px] font-medium text-ink-muted mb-1"
                >
                  Author Name (optional)
                </label>
                <input
                  id="wr-author-input"
                  type="text"
                  value={authorName}
                  onChange={(e) => setAuthorName(e.target.value)}
                  placeholder="e.g., Dr. Elena Vance"
                  data-testid="wr-author-input"
                  className="w-full px-2.5 py-1.5 text-xs bg-surface border border-hairline rounded-md text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent"
                />
              </div>
              <div>
                <label
                  htmlFor="wr-venue-input"
                  className="block text-[11px] font-medium text-ink-muted mb-1"
                >
                  Institution, Course, or Journal (optional)
                </label>
                <input
                  id="wr-venue-input"
                  type="text"
                  value={institutionOrVenue}
                  onChange={(e) => setInstitutionOrVenue(e.target.value)}
                  placeholder="e.g., Nature Neuroscience / MIT Dept. of Biology"
                  data-testid="wr-venue-input"
                  className="w-full px-2.5 py-1.5 text-xs bg-surface border border-hairline rounded-md text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent"
                />
              </div>
              <div className="sm:col-span-2">
                <label
                  htmlFor="wr-tasks-input"
                  className="block text-[11px] font-medium text-ink-muted mb-1"
                >
                  Additional AI-Assisted Tasks Note (optional, semicolon-separated)
                </label>
                <input
                  id="wr-tasks-input"
                  type="text"
                  value={customTasksNote}
                  onChange={(e) => setCustomTasksNote(e.target.value)}
                  placeholder="e.g., citation verification; table formatting; copyediting"
                  data-testid="wr-tasks-input"
                  className="w-full px-2.5 py-1.5 text-xs bg-surface border border-hairline rounded-md text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent"
                />
              </div>
            </div>

            {/* Live Statement Preview */}
            <div className="rounded-lg border border-hairline bg-paper overflow-hidden">
              <div className="px-3.5 py-2.5 border-b border-hairline bg-surface flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-ink">
                  {generatedStatement.templateLabel}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => void handleCopyStatement()}
                    data-testid="wr-copy-statement-btn"
                  >
                    {copiedStatement ? (
                      <>
                        <Check className="size-3 mr-1 text-signal-done" aria-hidden="true" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="size-3 mr-1" aria-hidden="true" />
                        Copy Statement
                      </>
                    )}
                  </Button>
                  {onInsertMarkdown && (
                    <Button
                      variant="default"
                      size="xs"
                      onClick={handleInsertAppendix}
                      data-testid="wr-insert-appendix-btn"
                    >
                      <FilePlus2 className="size-3 mr-1" aria-hidden="true" />
                      Insert into Appendix
                    </Button>
                  )}
                </div>
              </div>

              <div
                data-testid="wr-statement-preview"
                className="p-4 text-[12.5px] leading-relaxed text-ink space-y-2.5 whitespace-pre-wrap font-serif"
              >
                <div className="font-sans text-xs font-semibold text-ink uppercase tracking-wide">
                  {generatedStatement.heading}
                </div>
                <p>{generatedStatement.body}</p>
              </div>
            </div>
          </section>
        ) : null}
      </div>
    </motion.aside>
  );
}
