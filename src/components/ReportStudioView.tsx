import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  ArrowUpRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  Download,
  FileText,
  ListTree,
  Maximize2,
  Minimize2,
  Printer,
  RotateCcw,
  Save,
  Scale,
  SlidersHorizontal,
  Table2,
  X,
} from 'lucide-react';
import type { CitationCheck, CitationVerdict, CouncilSession, EvidenceRecord } from '../council/types';
import {
  countMarkdownWords,
  extractMarkdownHeadings,
  isSafeExternalUrl,
} from '../council/protocol';
import { extractCitationOrdinal, extractSourceLabel } from '../council/markdownBridge';
import { councilClient } from '../council/client';
import { ExtractionMatrixPanel } from './ExtractionMatrixPanel';
import { RichReportEditor } from './RichReportEditor';
import { SiteLogo } from './SiteLogo';
import { StormRoundtablePanel } from './StormRoundtablePanel';

export type ReportSurfaceMode = 'document' | 'matrix' | 'review' | 'source';
export type ReportFontStyle = 'serif' | 'sans';
export type ReportTextScale = 'compact' | 'standard' | 'large';
export type ReportWidthMeasure = 'focused' | 'wide' | 'full';
export type RightPaneLayoutSize = 'split' | 'wide' | 'full';

interface ReportStudioViewProps {
  session: CouncilSession;
  layoutSize: RightPaneLayoutSize;
  onChangeLayoutSize: (size: RightPaneLayoutSize) => void;
  onSaveReport: (markdown: string, title?: string) => Promise<void>;
}

export function ReportStudioView({
  session,
  layoutSize,
  onChangeLayoutSize,
  onSaveReport,
}: ReportStudioViewProps) {
  const [surfaceMode, setSurfaceMode] = useState<ReportSurfaceMode>('document');
  const [fontStyle, setFontStyle] = useState<ReportFontStyle>('serif');
  const [textScale, setTextScale] = useState<ReportTextScale>('standard');
  const [widthMeasure, setWidthMeasure] = useState<ReportWidthMeasure>('focused');
  const [showOutline, setShowOutline] = useState(false);
  const [showCustomize, setShowCustomize] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);

  const [draftMarkdown, setDraftMarkdown] = useState(session.report.markdown);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [copied, setCopied] = useState(false);
  const [inspectedEvidenceId, setInspectedEvidenceId] = useState<string | null>(null);
  const [readProgress, setReadProgress] = useState(0);

  const editorContainerRef = useRef<HTMLDivElement>(null);
  const paperViewportRef = useRef<HTMLDivElement>(null);
  const customizeRef = useRef<HTMLDivElement>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  const lastSyncedSessionRef = useRef<string>(session.id);
  const lastSyncedRevisionRef = useRef<number>(session.report.revision);

  useEffect(() => {
    const isNewSession = lastSyncedSessionRef.current !== session.id;
    const isNewRevision = lastSyncedRevisionRef.current !== session.report.revision;
    if (isNewSession || isNewRevision) {
      setDraftMarkdown(session.report.markdown);
      lastSyncedSessionRef.current = session.id;
      lastSyncedRevisionRef.current = session.report.revision;
      setInspectedEvidenceId(null);
    }
  }, [session.id, session.report.markdown, session.report.revision]);

  useEffect(() => {
    if (!showCustomize) return;
    const handleOutside = (e: MouseEvent) => {
      if (customizeRef.current && !customizeRef.current.contains(e.target as Node)) {
        setShowCustomize(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowCustomize(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [showCustomize]);

  useEffect(() => {
    if (!showExportMenu) return;
    const handleOutside = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setShowExportMenu(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowExportMenu(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [showExportMenu]);

  const normalizeForCompare = (md: string) => md.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trim();
  const isDirty = normalizeForCompare(draftMarkdown) !== normalizeForCompare(session.report.markdown);
  const headings = useMemo(() => extractMarkdownHeadings(draftMarkdown), [draftMarkdown]);
  const evidenceMap = useMemo(
    () => new Map(session.evidence.map((e) => [e.id, e])),
    [session.evidence],
  );
  const verdictMap = useMemo(() => {
    const map = new Map<string, CitationVerdict>();
    for (const c of session.citations) {
      map.set(c.evidenceId, c.verdict);
    }
    return map;
  }, [session.citations]);

  const citationMap = useMemo(() => {
    const map = new Map<string, CitationCheck>();
    for (const c of session.citations) {
      map.set(c.evidenceId, c);
    }
    return map;
  }, [session.citations]);

  const citedEvidence = useMemo(() => {
    const ids = Array.from(new Set(draftMarkdown.match(/ev-\d+/g) ?? []));
    const ordered: EvidenceRecord[] = [];
    for (const id of ids) {
      const rec = evidenceMap.get(id);
      if (rec) ordered.push(rec);
    }
    // Include any session evidence not explicitly matched so full ledger is inspectable
    for (const ev of session.evidence) {
      if (!ordered.some((o) => o.id === ev.id)) ordered.push(ev);
    }
    return ordered;
  }, [draftMarkdown, evidenceMap, session.evidence]);

  const wordCount = useMemo(() => countMarkdownWords(draftMarkdown), [draftMarkdown]);
  const readMinutes = Math.max(1, Math.ceil(wordCount / 220));
  const verifiedCitations = session.citations.filter((c) => c.verdict === 'verified').length;
  const visualFigureCount = useMemo(
    () => (draftMarkdown.match(/```(?:council-visual|council-chart|council-diagram|council-figure)\b/g) ?? []).length,
    [draftMarkdown],
  );

  const handleSave = async () => {
    if (saving || !isDirty) return;
    setSaving(true);
    try {
      await onSaveReport(draftMarkdown);
      setSavedToast(true);
      setTimeout(() => setSavedToast(false), 2200);
    } finally {
      setSaving(false);
    }
  };

  const handleCopyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(draftMarkdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard fallback ignored silently
    }
  };

  const jumpToHeading = (headingText: string) => {
    const container = editorContainerRef.current;
    if (!container) return;
    const nodes = container.querySelectorAll('h1, h2, h3');
    for (const node of Array.from(nodes)) {
      if (node.textContent?.trim().toLowerCase() === headingText.trim().toLowerCase()) {
        node.scrollIntoView({ behavior: 'smooth', block: 'start' });
        break;
      }
    }
  };

  const measureClass =
    widthMeasure === 'focused'
      ? 'max-w-[740px]'
      : widthMeasure === 'wide'
        ? 'max-w-[960px]'
        : 'max-w-none';

  const inspectedEvidence = inspectedEvidenceId ? evidenceMap.get(inspectedEvidenceId) ?? null : null;
  const inspectedIndex = inspectedEvidence
    ? citedEvidence.findIndex((e) => e.id === inspectedEvidence.id)
    : -1;
  const inspectedCitationClaims = inspectedEvidence
    ? session.citations.filter((c) => c.evidenceId === inspectedEvidence.id)
    : [];

  const isRunning =
    session.orchestrationStage === 'planning' ||
    session.orchestrationStage === 'researching' ||
    session.orchestrationStage === 'synthesizing' ||
    session.orchestrationStage === 'auditing';

  const handlePaperScroll = () => {
    const el = paperViewportRef.current;
    if (!el) return;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 16) {
      setReadProgress(0);
      return;
    }
    setReadProgress(Math.min(100, Math.max(0, (el.scrollTop / maxScroll) * 100)));
  };

  return (
    <div className="h-full flex flex-col bg-[#F5F6F8] min-w-0 relative">
      {/* Precision Editorial Studio Toolbar */}
      <div className="print-hide h-12 shrink-0 border-b border-[#E4E7EC] px-4 flex items-center justify-between gap-3 bg-white/95 backdrop-blur-sm relative z-30">
        {surfaceMode === 'document' && readProgress > 0.5 && (
          <div
            aria-hidden="true"
            data-testid="report-reading-progress"
            className="pointer-events-none absolute left-0 right-0 bottom-0 h-[2px] bg-transparent overflow-hidden"
          >
            <div
              className="h-full bg-[#111317] transition-[width] duration-75"
              style={{ width: `${readProgress}%` }}
            />
          </div>
        )}
        {/* Left: Animated Document | Matrix | Review | Markdown Switcher */}
        <div
          role="tablist"
          aria-label="Report studio surface"
          className="inline-flex items-center p-0.5 rounded-lg bg-[#EEF0F3] border border-[#111317]/5 shrink-0"
        >
          {(
            [
              { id: 'document', label: 'Document', icon: FileText },
              { id: 'matrix', label: 'Matrix', icon: Table2 },
              { id: 'review', label: 'Review', icon: Scale },
              { id: 'source', label: 'Markdown', icon: Code2 },
            ] as const
          ).map(({ id, label, icon: Icon }) => {
            const active = surfaceMode === id;
            return (
              <button
                key={id}
                role="tab"
                aria-selected={active}
                type="button"
                onClick={() => setSurfaceMode(id)}
                className={`relative inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium rounded-[6px] transition-colors whitespace-nowrap shrink-0 ${
                  active ? 'text-[#111317]' : 'text-[#6C7486] hover:text-[#111317]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="report-mode-pill"
                    transition={{ type: 'spring', stiffness: 480, damping: 36 }}
                    className="absolute inset-0 bg-white rounded-[6px] shadow-xs"
                  />
                )}
                <Icon className="w-3.5 h-3.5 relative z-10" aria-hidden="true" />
                <span className="relative z-10">{label}</span>
              </button>
            );
          })}
        </div>

        {/* Right: Save/Revert, Outline, Style, Copy, Download, Expand */}
        <div className="flex items-center gap-1.5 shrink-0">
          <AnimatePresence>
            {isDirty && (
              <motion.div
                initial={{ opacity: 0, x: 6 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 6 }}
                transition={{ duration: 0.14 }}
                className="flex items-center gap-1.5 mr-1"
              >
                <button
                  type="button"
                  onClick={() => setDraftMarkdown(session.report.markdown)}
                  title="Revert unsaved edits"
                  className="inline-flex items-center gap-1 px-2 py-1 text-[12px] text-[#6C7486] hover:text-[#111317] rounded-lg hover:bg-[#F2F4F7] transition-colors whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Revert</span>
                </button>
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={saving}
                  className="btn-ink inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-lg disabled:opacity-50 whitespace-nowrap"
                >
                  <Save className="w-3.5 h-3.5" aria-hidden="true" />
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          {savedToast && !isDirty && (
            <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[#15803D] px-2 whitespace-nowrap">
              <Check className="w-3.5 h-3.5" aria-hidden="true" />
              Saved
            </span>
          )}

          {surfaceMode === 'document' && headings.length > 0 && (
            <button
              type="button"
              onClick={() => setShowOutline((v) => !v)}
              aria-pressed={showOutline}
              title="Toggle document outline"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-lg transition-colors whitespace-nowrap ${
                showOutline
                  ? 'bg-[#111317] text-white'
                  : 'text-[#525A6A] hover:text-[#111317] hover:bg-[#F2F4F7]'
              }`}
            >
              <ListTree className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden xl:inline">Outline</span>
            </button>
          )}

          {surfaceMode === 'document' && (
            <div ref={customizeRef} className="relative">
              <button
                type="button"
                onClick={() => setShowCustomize((v) => !v)}
                aria-expanded={showCustomize}
                aria-label="Customize report layout and typography"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-lg transition-colors whitespace-nowrap ${
                  showCustomize
                    ? 'bg-[#111317] text-white'
                    : 'text-[#525A6A] hover:text-[#111317] hover:bg-[#F2F4F7]'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden xl:inline">Style</span>
              </button>

            <AnimatePresence>
              {showCustomize && (
                <motion.div
                  initial={{ opacity: 0, y: -6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.98 }}
                  transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                  className="absolute right-0 top-10 z-40 w-68 popover-surface rounded-xl p-4 space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[12.5px] font-semibold text-[#111317]">
                      Reading & Page Style
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowCustomize(false)}
                      aria-label="Close appearance menu"
                      className="text-[#6C7486] hover:text-[#111317] p-0.5 rounded"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Typography */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-[#6C7486]">Typography</div>
                    <div className="grid grid-cols-2 gap-1 p-0.5 bg-[#EEF0F3] rounded-lg">
                      <button
                        type="button"
                        onClick={() => setFontStyle('serif')}
                        className={`py-1.5 text-[12px] font-medium rounded-md transition-all font-editorial ${
                          fontStyle === 'serif'
                            ? 'bg-white text-[#111317] shadow-xs'
                            : 'text-[#6C7486] hover:text-[#111317]'
                        }`}
                      >
                        Editorial Serif
                      </button>
                      <button
                        type="button"
                        onClick={() => setFontStyle('sans')}
                        className={`py-1.5 text-[12px] font-medium rounded-md transition-all ${
                          fontStyle === 'sans'
                            ? 'bg-white text-[#111317] shadow-xs'
                            : 'text-[#6C7486] hover:text-[#111317]'
                        }`}
                      >
                        Swiss Sans
                      </button>
                    </div>
                  </div>

                  {/* Text Size */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-[#6C7486]">Text Size</div>
                    <div className="grid grid-cols-3 gap-1 p-0.5 bg-[#EEF0F3] rounded-lg">
                      {(['compact', 'standard', 'large'] as const).map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          onClick={() => setTextScale(sz)}
                          className={`py-1.5 text-[11.5px] font-medium rounded-md capitalize transition-all ${
                            textScale === sz
                              ? 'bg-white text-[#111317] shadow-xs'
                              : 'text-[#6C7486] hover:text-[#111317]'
                          }`}
                        >
                          {sz}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Page Measure */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-[#6C7486]">Page Width</div>
                    <div className="grid grid-cols-3 gap-1 p-0.5 bg-[#EEF0F3] rounded-lg">
                      {(['focused', 'wide', 'full'] as const).map((w) => (
                        <button
                          key={w}
                          type="button"
                          onClick={() => setWidthMeasure(w)}
                          className={`py-1.5 text-[11.5px] font-medium rounded-md capitalize transition-all ${
                            widthMeasure === w
                              ? 'bg-white text-[#111317] shadow-xs'
                              : 'text-[#6C7486] hover:text-[#111317]'
                          }`}
                        >
                          {w}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Workspace Split */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-[#6C7486]">Panel Size</div>
                    <div className="grid grid-cols-3 gap-1 p-0.5 bg-[#EEF0F3] rounded-lg">
                      {(
                        [
                          { id: 'split', label: '50 / 50' },
                          { id: 'wide', label: 'Wide' },
                          { id: 'full', label: 'Full' },
                        ] as const
                      ).map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => onChangeLayoutSize(p.id)}
                          className={`py-1.5 text-[11.5px] font-medium rounded-md transition-all ${
                            layoutSize === p.id
                              ? 'bg-white text-[#111317] shadow-xs'
                              : 'text-[#6C7486] hover:text-[#111317]'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          )}

          <button
            type="button"
            onClick={handleCopyMarkdown}
            aria-label="Copy Markdown"
            title="Copy Markdown"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium text-[#525A6A] hover:text-[#111317] hover:bg-[#F2F4F7] rounded-lg transition-colors whitespace-nowrap"
          >
            {copied ? (
              <Check className="w-3.5 h-3.5 text-[#15803D]" aria-hidden="true" />
            ) : (
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span className="hidden xl:inline">{copied ? 'Copied' : 'Copy'}</span>
          </button>

          <div ref={exportMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setShowExportMenu((v) => !v)}
              aria-expanded={showExportMenu}
              aria-haspopup="menu"
              aria-label="Export report and scholarly formats"
              data-testid="report-export-btn"
              className={`btn-subtle inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium rounded-lg whitespace-nowrap shrink-0 ${
                showExportMenu ? 'bg-[#111317] text-white border-[#111317]' : ''
              }`}
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Export</span>
              <ChevronDown className="w-3 h-3 opacity-75" aria-hidden="true" />
            </button>

            <AnimatePresence>
              {showExportMenu && (
                <motion.div
                  role="menu"
                  aria-label="Scholarly export formats"
                  initial={{ opacity: 0, y: -6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.98 }}
                  transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                  className="absolute right-0 top-10 z-40 w-60 popover-surface rounded-xl p-1.5 space-y-0.5"
                >
                  {(
                    [
                      {
                        format: 'md' as const,
                        label: 'Markdown Report',
                        ext: '.md',
                        desc: 'Full report with citations',
                        filename: `${session.id}-report.md`,
                      },
                      {
                        format: 'tex' as const,
                        label: 'LaTeX Manuscript',
                        ext: '.tex',
                        desc: 'Publication TeX + equations',
                        filename: `${session.id}-manuscript.tex`,
                      },
                      {
                        format: 'bib' as const,
                        label: 'BibTeX Bibliography',
                        ext: '.bib',
                        desc: 'DOIs, arXiv & verified refs',
                        filename: `${session.id}-references.bib`,
                      },
                      {
                        format: 'csv' as const,
                        label: 'Evidence Matrix',
                        ext: '.csv',
                        desc: 'Structured extraction table',
                        filename: `${session.id}-matrix.csv`,
                      },
                    ]
                  ).map((item) => (
                    <a
                      key={item.format}
                      role="menuitem"
                      href={councilClient.getExportUrl(session.id, item.format)}
                      download={item.filename}
                      onClick={() => setShowExportMenu(false)}
                      data-testid={`export-format-${item.format}`}
                      className="flex items-start justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-[#F2F4F7] transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-[#111317] leading-snug">
                          {item.label}
                        </div>
                        <div className="text-[11px] text-[#6C7486] leading-snug">
                          {item.desc}
                        </div>
                      </div>
                      <span className="font-mono text-[11px] text-[#525A6A] shrink-0 pt-0.5">
                        {item.ext}
                      </span>
                    </a>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <button
            type="button"
            onClick={() => window.print()}
            aria-label="Print or save PDF"
            title="Print or save as PDF"
            data-testid="report-print-btn"
            className="btn-subtle inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-lg whitespace-nowrap shrink-0"
          >
            <Printer className="w-3.5 h-3.5" aria-hidden="true" />
            <span className="hidden xl:inline">PDF</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeLayoutSize(layoutSize === 'full' ? 'split' : 'full')}
            aria-label={layoutSize === 'full' ? 'Restore split view' : 'Expand report full width'}
            title={layoutSize === 'full' ? 'Restore split view' : 'Expand report full width'}
            className="hidden lg:inline-flex p-1.5 text-[#525A6A] hover:text-[#111317] hover:bg-[#F2F4F7] rounded-lg transition-colors"
          >
            {layoutSize === 'full' ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Main Studio Body */}
      {!draftMarkdown.trim() && surfaceMode === 'document' && isRunning ? (
        <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
          <div className="paper-sheet rounded-2xl max-w-md w-full p-8 space-y-4">
            <div className="text-[11.5px] font-mono text-[#6C7486] tabular-nums">
              {session.orchestrationStage === 'planning'
                ? 'Phase 1 of 4 · Designing research plan'
                : session.orchestrationStage === 'researching'
                  ? 'Phase 2 of 4 · Scouts gathering & synthesizing sources'
                  : session.orchestrationStage === 'synthesizing'
                    ? 'Phase 3 of 4 · Synthesizing publication & visuals'
                    : 'Phase 4 of 4 · Adversarially auditing inline citations'}
            </div>
            <h2 className="font-editorial text-[22px] font-medium text-[#111317]">
              Composing your research report
            </h2>
            <p className="text-[13.5px] text-[#525A6A] leading-relaxed">
              The Council is verifying claims across all sub-topics. Once complete, your interactive, directly editable report opens right here.
            </p>
            <div className="pt-2 space-y-2">
              <div className="h-2 w-3/4 mx-auto rounded-full bg-[#EEF0F3] animate-pulse" />
              <div className="h-2 w-1/2 mx-auto rounded-full bg-[#EEF0F3] animate-pulse" />
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex overflow-hidden relative">
          {/* Optional Sticky Document Outline Sidebar */}
          <AnimatePresence>
            {showOutline && surfaceMode === 'document' && headings.length > 0 && (
              <motion.aside
                initial={{ opacity: 0, x: -16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -16 }}
                transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                aria-label="Document outline"
                className="print-hide w-56 shrink-0 border-r border-[#E4E7EC] bg-white/80 overflow-y-auto px-3 py-5 hidden md:block"
              >
                <div className="text-[11px] font-medium text-[#6C7486] px-2.5 mb-2.5">
                  Contents
                </div>
                <nav className="space-y-0.5">
                  {headings.map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      onClick={() => jumpToHeading(h.text)}
                      className={`w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] text-[#525A6A] hover:text-[#111317] hover:bg-[#F2F4F7] transition-colors truncate ${
                        h.level === 1
                          ? 'font-semibold text-[#111317]'
                          : h.level === 3
                            ? 'pl-5 text-[11.5px]'
                            : 'pl-3'
                      }`}
                    >
                      {h.text}
                    </button>
                  ))}
                </nav>
              </motion.aside>
            )}
          </AnimatePresence>

          {/* Primary Surface: Direct Formatted Paper Sheet OR Raw Markdown Source */}
          {surfaceMode === 'document' ? (
            <div
              ref={paperViewportRef}
              onScroll={handlePaperScroll}
              className="paper-scroll-viewport flex-1 min-w-0 h-full overflow-y-auto px-4 sm:px-8 py-6 sm:py-8"
            >
              <article
                className={`paper-sheet rounded-2xl mx-auto px-6 sm:px-12 py-8 sm:py-11 transition-[max-width] duration-200 ${measureClass}`}
              >
                {/* Quiet Editorial Masthead Metadata (Zero Pills!) */}
                <div className="pb-4 mb-5 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#6C7486] tabular-nums">
                  <div className="flex flex-wrap items-center gap-2">
                    <span>{wordCount.toLocaleString()} words</span>
                    <span aria-hidden="true">·</span>
                    <span>{readMinutes} min read</span>
                    <span aria-hidden="true">·</span>
                    <span>{session.evidence.length} grounded sources</span>
                    {visualFigureCount > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          {visualFigureCount} figure{visualFigureCount === 1 ? '' : 's'}
                        </span>
                      </>
                    )}
                    {session.citations.length > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-[#15803D] font-medium">
                          {verifiedCitations}/{session.citations.length} verified
                        </span>
                      </>
                    )}
                  </div>
                  <span className="font-mono text-[11px] text-[#8A92A4]">
                    {session.researchMode === 'fast' ? 'Fast · ' : ''}Rev {session.report.revision || 1}
                    {session.report.editedByUser ? ' · Edited' : ''}
                  </span>
                </div>

                {/* Direct WYSIWYG Formatted Editor */}
                <RichReportEditor
                  sessionId={session.id}
                  revision={session.report.revision}
                  markdown={draftMarkdown}
                  evidence={session.evidence}
                  verdictMap={verdictMap}
                  citationMap={citationMap}
                  activeEvidenceId={inspectedEvidenceId}
                  fontStyle={fontStyle}
                  textScale={textScale}
                  onChangeMarkdown={setDraftMarkdown}
                  onInspectEvidence={(id) => setInspectedEvidenceId(id)}
                  onSaveShortcut={handleSave}
                  editorContainerRef={editorContainerRef}
                />

                {/* Grounded References Ledger at Bottom of Paper */}
                {citedEvidence.length > 0 && (
                  <section
                    aria-labelledby="cited-sources-ledger-heading"
                    className="mt-12 pt-7 border-t border-[#E4E7EC]"
                  >
                    <div className="flex items-baseline justify-between gap-2 mb-4">
                      <h2
                        id="cited-sources-ledger-heading"
                        className="font-editorial text-[16px] font-semibold text-[#111317]"
                      >
                        Grounded Sources & Evidence
                      </h2>
                      <span className="text-[11.5px] font-mono tabular-nums text-[#6C7486]">
                        {citedEvidence.length} source{citedEvidence.length === 1 ? '' : 's'}
                      </span>
                    </div>
                    <ol className="divide-y divide-[#EEF0F3]">
                      {citedEvidence.map((ev) => {
                        const domain = extractSourceLabel(ev.url, ev.title, ev.provider);
                        const num = extractCitationOrdinal(ev.id);
                        const isSelected = inspectedEvidenceId === ev.id;
                        return (
                          <li key={ev.id}>
                            <button
                              type="button"
                              onClick={() => setInspectedEvidenceId(ev.id)}
                              className={`w-full py-3 px-2.5 -mx-2.5 rounded-xl text-left flex items-start justify-between gap-3 transition-colors ${
                                isSelected ? 'bg-[#F2F4F7]' : 'hover:bg-[#F8F9FB]'
                              }`}
                            >
                              <div className="flex items-start gap-2.5 min-w-0">
                                <span className="font-mono text-[11px] tabular-nums text-[#6C7486] mt-0.5 w-5 shrink-0">
                                  {num.padStart(2, '0')}
                                </span>
                                <SiteLogo
                                  url={ev.url}
                                  label={domain}
                                  size="sm"
                                  className="mt-0.5"
                                />
                                <div className="min-w-0">
                                  <div className="text-[13px] font-medium text-[#111317] leading-snug">
                                    {ev.title}
                                  </div>
                                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[#6C7486]">
                                    <span>{domain}</span>
                                    {ev.publishedDate && (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <span className="font-mono tabular-nums">{ev.publishedDate}</span>
                                      </>
                                    )}
                                    <span aria-hidden="true">·</span>
                                    <span>{ev.provider}</span>
                                  </div>
                                </div>
                              </div>
                              <BookOpen
                                className="w-3.5 h-3.5 text-[#8A92A4] shrink-0 mt-1"
                                aria-hidden="true"
                              />
                            </button>
                          </li>
                        );
                      })}
                    </ol>
                  </section>
                )}
                </article>
            </div>
          ) : surfaceMode === 'matrix' ? (
            <ExtractionMatrixPanel
              session={session}
              onInspectEvidence={(id) => setInspectedEvidenceId(id)}
            />
          ) : surfaceMode === 'review' ? (
            <StormRoundtablePanel
              session={session}
              onInspectEvidence={(id) => setInspectedEvidenceId(id)}
            />
          ) : (
            /* Secondary Raw Markdown Source View */
            <div className="flex-1 min-w-0 h-full flex flex-col bg-white">
              <div className="shrink-0 border-b border-[#EEF0F3] px-6 py-2 flex items-center justify-between text-[11.5px] text-[#6C7486]">
                <span>Raw Markdown source — changes sync directly with Document view</span>
                <span className="font-mono tabular-nums">
                  {wordCount.toLocaleString()} words · {draftMarkdown.split('\n').length} lines
                </span>
              </div>
              <label htmlFor="report-markdown-source" className="sr-only">
                Raw Markdown source editor
              </label>
              <textarea
                id="report-markdown-source"
                value={draftMarkdown}
                onChange={(e) => setDraftMarkdown(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault();
                    void handleSave();
                  }
                }}
                spellCheck={false}
                className="flex-1 w-full resize-none px-6 sm:px-10 py-6 font-mono text-[13px] leading-[1.75] text-[#111317] bg-white focus:outline-none"
              />
            </div>
          )}

          {/* Slide-Over Editorial Evidence Dossier Rail */}
          <AnimatePresence>
            {inspectedEvidence && (
              <motion.aside
                key="evidence-dossier"
                role="dialog"
                aria-label={`Evidence dossier for ${inspectedEvidence.id}`}
                initial={{ x: '100%', opacity: 0.6 }}
                animate={{ x: 0, opacity: 1 }}
                exit={{ x: '100%', opacity: 0.6 }}
                transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                className="print-hide absolute right-0 top-0 bottom-0 z-20 w-[360px] max-w-[92%] bg-white border-l border-[#E4E7EC] shadow-2xl flex flex-col"
              >
                {/* Header */}
                <div className="px-5 py-4 border-b border-[#EEF0F3] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded bg-[#111317] text-white tabular-nums">
                      {extractCitationOrdinal(inspectedEvidence.id).padStart(2, '0')}
                    </span>
                    <span className="text-[12.5px] font-semibold text-[#111317] truncate">
                      Source Dossier
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    {citedEvidence.length > 1 && inspectedIndex >= 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            const prevIdx =
                              (inspectedIndex - 1 + citedEvidence.length) % citedEvidence.length;
                            setInspectedEvidenceId(citedEvidence[prevIdx].id);
                          }}
                          aria-label="Previous source"
                          className="p-1 text-[#6C7486] hover:text-[#111317] rounded-md hover:bg-[#F2F4F7]"
                        >
                          <ChevronLeft className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const nextIdx = (inspectedIndex + 1) % citedEvidence.length;
                            setInspectedEvidenceId(citedEvidence[nextIdx].id);
                          }}
                          aria-label="Next source"
                          className="p-1 text-[#6C7486] hover:text-[#111317] rounded-md hover:bg-[#F2F4F7]"
                        >
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setInspectedEvidenceId(null)}
                      aria-label="Close evidence panel"
                      className="p-1 text-[#6C7486] hover:text-[#111317] rounded-md hover:bg-[#F2F4F7]"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Body */}
                <div className="flex-1 overflow-y-auto p-5 space-y-5">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[#6C7486]">
                      <SiteLogo
                        url={inspectedEvidence.url}
                        label={extractSourceLabel(
                          inspectedEvidence.url,
                          inspectedEvidence.title,
                          inspectedEvidence.provider,
                        )}
                        size="sm"
                      />
                      <span className="font-medium text-[#111317]">
                        {extractSourceLabel(
                          inspectedEvidence.url,
                          inspectedEvidence.title,
                          inspectedEvidence.provider,
                        )}
                      </span>
                      {inspectedEvidence.publishedDate && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {inspectedEvidence.publishedDate}
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span
                        className={`inline-flex items-center gap-1 font-medium ${
                          verdictMap.get(inspectedEvidence.id) === 'contradicted'
                            ? 'text-[#B91C1C]'
                            : verdictMap.get(inspectedEvidence.id) === 'unsupported'
                              ? 'text-[#B45309]'
                              : verdictMap.get(inspectedEvidence.id) === 'pending'
                                ? 'text-[#525A6A]'
                                : 'text-[#15803D]'
                        }`}
                      >
                        {verdictMap.get(inspectedEvidence.id) === 'contradicted' ||
                        verdictMap.get(inspectedEvidence.id) === 'unsupported' ||
                        verdictMap.get(inspectedEvidence.id) === 'pending' ? (
                          <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        {verdictMap.get(inspectedEvidence.id) === 'contradicted'
                          ? 'Source conflict'
                          : verdictMap.get(inspectedEvidence.id) === 'unsupported'
                            ? 'Needs second source'
                            : verdictMap.get(inspectedEvidence.id) === 'pending'
                              ? 'Indexed source'
                              : 'Verified source'}
                      </span>
                    </div>

                    <h3 className="font-editorial text-[18px] font-semibold text-[#111317] leading-snug">
                      {inspectedEvidence.title}
                    </h3>

                    {(inspectedEvidence.authors?.length ||
                      inspectedEvidence.venue ||
                      inspectedEvidence.doi ||
                      typeof inspectedEvidence.citationCount === 'number' ||
                      inspectedEvidence.citationHop) && (
                      <div className="pt-1.5 border-t border-[#EEF0F3] space-y-1 text-[12px] text-[#525A6A]">
                        {inspectedEvidence.authors && inspectedEvidence.authors.length > 0 && (
                          <div className="text-[#262B35] leading-snug">
                            {inspectedEvidence.authors.slice(0, 4).join(', ')}
                            {inspectedEvidence.authors.length > 4 ? ' et al.' : ''}
                            {inspectedEvidence.publicationYear ? ` (${inspectedEvidence.publicationYear})` : ''}
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-[#6C7486] tabular-nums">
                          {inspectedEvidence.venue && (
                            <span className="font-sans italic text-[#3F4654]">
                              {inspectedEvidence.venue}
                            </span>
                          )}
                          {typeof inspectedEvidence.citationCount === 'number' && (
                            <span>{inspectedEvidence.citationCount.toLocaleString()} cites</span>
                          )}
                          {inspectedEvidence.citationHop && inspectedEvidence.citationHop > 0 && (
                            <span className="text-[#1D4ED8]">
                              1-hop {inspectedEvidence.citationRelation === 'cited_by' ? 'cited-by' : 'reference'}
                            </span>
                          )}
                          {inspectedEvidence.isOpenAccess && (
                            <span className="text-[#15803D]">Open Access</span>
                          )}
                          {inspectedEvidence.isRetracted && (
                            <span className="text-[#B91C1C] font-semibold">Retracted</span>
                          )}
                        </div>
                        {inspectedEvidence.doi && (
                          <div className="font-mono text-[11px] break-all">
                            <a
                              href={`https://doi.org/${encodeURIComponent(inspectedEvidence.doi)}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[#1D4ED8] hover:underline"
                            >
                              doi:{inspectedEvidence.doi}
                            </a>
                          </div>
                        )}
                      </div>
                    )}

                    {citationMap.get(inspectedEvidence.id)?.auditorNote && (
                      <div
                        className={`rounded-xl border px-3.5 py-2.5 text-[12px] leading-relaxed ${
                          verdictMap.get(inspectedEvidence.id) === 'contradicted'
                            ? 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
                            : verdictMap.get(inspectedEvidence.id) === 'unsupported'
                              ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
                              : 'bg-[#ECFDF5] border-[#BBF7D0] text-[#166534]'
                        }`}
                      >
                        <span className="font-semibold">Auditor review: </span>
                        {citationMap.get(inspectedEvidence.id)?.auditorNote}
                      </div>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[#6C7486]">
                      <span>Extracted Evidence Passage</span>
                      {inspectedEvidence.pageWordCount && inspectedEvidence.pageWordCount > 0 && (
                        <span className="font-mono tabular-nums text-[#525A6A]">
                          {inspectedEvidence.pageWordCount.toLocaleString()} words read
                        </span>
                      )}
                    </div>
                    <blockquote className="bg-[#F7F8FA] border border-[#E4E7EC] rounded-xl p-4 font-editorial text-[14px] text-[#111317] leading-relaxed">
                      “{inspectedEvidence.rawSnippet}”
                    </blockquote>
                  </div>

                  {inspectedEvidence.fullTextExcerpt &&
                    inspectedEvidence.fullTextExcerpt.trim() !==
                      inspectedEvidence.rawSnippet.trim() && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-[#6C7486]">
                          Deep-Read Page Excerpt
                        </div>
                        <div className="bg-white border border-[#E4E7EC] rounded-xl p-3.5 text-[12.5px] text-[#3B4252] leading-relaxed">
                          {inspectedEvidence.fullTextExcerpt}
                        </div>
                      </div>
                    )}

                  {inspectedEvidence.imageUrl && isSafeExternalUrl(inspectedEvidence.imageUrl) && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium text-[#6C7486]">
                        Extracted Source Visual
                      </div>
                      <figure className="rounded-xl border border-[#E4E7EC] bg-[#F8F9FB] overflow-hidden">
                        <img
                          src={`/api/media?url=${encodeURIComponent(inspectedEvidence.imageUrl)}`}
                          alt={inspectedEvidence.imageCaption || inspectedEvidence.title}
                          loading="lazy"
                          className="w-full max-h-44 object-contain bg-white"
                        />
                        {inspectedEvidence.imageCaption && (
                          <figcaption className="px-3 py-2 text-[11px] text-[#525A6A] border-t border-[#EEF0F3]">
                            {inspectedEvidence.imageCaption}
                          </figcaption>
                        )}
                      </figure>
                    </div>
                  )}

                  {inspectedCitationClaims.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[11px] font-medium text-[#6C7486]">
                        Audited Claims Grounded by This Source
                      </div>
                      <div className="space-y-2">
                        {inspectedCitationClaims.map((claim) => (
                          <div
                            key={claim.id}
                            className="p-3 rounded-xl border border-[#EEF0F3] bg-white space-y-1"
                          >
                            <p className="text-[12.5px] text-[#111317] leading-snug">
                              {claim.claimText}
                            </p>
                            <div className="text-[11px] text-[#6C7486]">
                              Audited by {claim.auditor} · {claim.auditorNote}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <dl className="grid grid-cols-2 gap-3 pt-4 border-t border-[#EEF0F3] text-[12px]">
                    <div>
                      <dt className="text-[#6C7486]">Retrieval Engine</dt>
                      <dd className="font-mono text-[#111317] mt-0.5">
                        {inspectedEvidence.provider}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[#6C7486]">Scout Piece</dt>
                      <dd className="font-mono text-[#111317] mt-0.5">
                        {inspectedEvidence.retrievedBy}
                      </dd>
                    </div>
                  </dl>
                </div>

                {/* Footer External Link */}
                {inspectedEvidence.url && isSafeExternalUrl(inspectedEvidence.url) && (
                  <div className="p-4 border-t border-[#EEF0F3] bg-[#F8F9FB]">
                    <a
                      href={inspectedEvidence.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn-ink w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-[12.5px] font-medium rounded-xl"
                    >
                      Open Original Source
                      <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </a>
                  </div>
                )}
              </motion.aside>
            )}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
}
