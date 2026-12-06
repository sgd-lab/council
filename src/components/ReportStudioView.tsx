import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  ArrowUpRight,
  BookOpen,
  BookOpenCheck,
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
  Loader2,
  Maximize2,
  Minimize2,
  Printer,
  RotateCcw,
  Save,
  Scale,
  ShieldCheck,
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
import { COUNCIL_MOTION } from '../design/motion';
import { COUNCIL_THEMES, type CouncilTheme } from '../design/theme';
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
  surfaceMode?: ReportSurfaceMode;
  onChangeSurfaceMode?: (mode: ReportSurfaceMode) => void;
  theme?: CouncilTheme;
  onChangeTheme?: (theme: CouncilTheme) => void;
  readingMode?: boolean;
  onChangeReadingMode?: (reading: boolean) => void;
  onRunCitationAudit?: () => Promise<void>;
  auditBusy?: boolean;
  onOpenOverview?: () => void;
}

export const ReportStudioView = memo(function ReportStudioView({
  session,
  layoutSize,
  onChangeLayoutSize,
  onSaveReport,
  surfaceMode: controlledSurfaceMode,
  onChangeSurfaceMode,
  theme,
  onChangeTheme,
  readingMode: controlledReadingMode,
  onChangeReadingMode,
  onRunCitationAudit,
  auditBusy,
  onOpenOverview,
}: ReportStudioViewProps) {
  const [localSurfaceMode, setLocalSurfaceMode] = useState<ReportSurfaceMode>('document');
  const [localReadingMode, setLocalReadingMode] = useState(false);

  const surfaceMode = controlledSurfaceMode ?? localSurfaceMode;
  const setSurfaceMode = (next: ReportSurfaceMode) => {
    if (onChangeSurfaceMode) onChangeSurfaceMode(next);
    else setLocalSurfaceMode(next);
  };

  const readingMode = controlledReadingMode ?? localReadingMode;
  const setReadingMode = (next: boolean) => {
    if (onChangeReadingMode) onChangeReadingMode(next);
    else setLocalReadingMode(next);
  };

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
  const [expandedRefSnippets, setExpandedRefSnippets] = useState<Record<string, boolean>>({});
  const [readProgress, setReadProgress] = useState(0);
  const [activeHeadingText, setActiveHeadingText] = useState<string | null>(null);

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
    if (!inspectedEvidenceId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setInspectedEvidenceId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inspectedEvidenceId]);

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
    const seen = new Set<string>();
    const ordered: EvidenceRecord[] = [];
    for (const id of ids) {
      const rec = evidenceMap.get(id);
      if (rec && !seen.has(rec.id)) {
        seen.add(rec.id);
        ordered.push(rec);
      }
    }
    for (const ev of session.evidence) {
      if (!seen.has(ev.id)) {
        seen.add(ev.id);
        ordered.push(ev);
      }
    }
    return ordered;
  }, [draftMarkdown, evidenceMap, session.evidence]);

  const wordCount = useMemo(() => countMarkdownWords(draftMarkdown), [draftMarkdown]);
  const readMinutes = Math.max(1, Math.ceil(wordCount / 220));
  const verifiedCitations = useMemo(
    () => session.citations.filter((c) => c.verdict === 'verified').length,
    [session.citations],
  );
  const verifiedPct =
    session.citations.length > 0
      ? Math.round((verifiedCitations / session.citations.length) * 100)
      : null;
  const visualFigureCount = useMemo(
    () => (draftMarkdown.match(/```(?:council-visual|council-chart|council-diagram|council-figure)\b/g) ?? []).length,
    [draftMarkdown],
  );
  const updatedLabel = useMemo(() => {
    const raw = session.report.updatedAt || session.updatedAt;
    if (!raw) return null;
    const dt = new Date(raw);
    if (Number.isNaN(dt.getTime())) return null;
    return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }, [session.report.updatedAt, session.updatedAt]);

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
    }
  };

  const jumpToHeading = (headingText: string) => {
    setActiveHeadingText(headingText);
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

  const jumpToReferences = () => {
    const el = document.getElementById('report-references-dossier');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const toggleRefSnippet = (evId: string) => {
    setExpandedRefSnippets((prev) => ({ ...prev, [evId]: !prev[evId] }));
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
  const inspectedCitationClaims = useMemo(
    () =>
      inspectedEvidence
        ? session.citations.filter((c) => c.evidenceId === inspectedEvidence.id)
        : [],
    [inspectedEvidence, session.citations],
  );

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
    } else {
      setReadProgress(Math.min(100, Math.max(0, (el.scrollTop / maxScroll) * 100)));
    }
    const container = editorContainerRef.current;
    if (!container) return;
    const viewportTop = el.getBoundingClientRect().top + 96;
    const nodes = Array.from(container.querySelectorAll('h1, h2, h3'));
    let current: string | null = null;
    for (const node of nodes) {
      if (node.getBoundingClientRect().top <= viewportTop) {
        current = node.textContent?.trim() ?? null;
      } else {
        break;
      }
    }
    if (current) setActiveHeadingText(current);
  };

  return (
    <div className="h-full flex flex-col bg-desk min-w-0 relative">
      <AnimatePresence>
        {readingMode && surfaceMode === 'document' && (
          <motion.div
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={COUNCIL_MOTION.springSnappy}
            data-testid="reading-mode-bar"
            className="print-hide fixed top-4 left-1/2 -translate-x-1/2 z-40 popover-surface rounded-full px-3 py-1.5 flex items-center gap-2"
          >
            <div className="inline-flex items-center p-0.5 rounded-full bg-recessed border border-hairline">
              <button
                type="button"
                onClick={() => setFontStyle('serif')}
                className={`px-2.5 py-0.5 rounded-full text-[11.5px] font-editorial transition-colors ${
                  fontStyle === 'serif' ? 'bg-elevated text-ink font-medium shadow-xs' : 'text-ink-muted hover:text-ink'
                }`}
              >
                Serif
              </button>
              <button
                type="button"
                onClick={() => setFontStyle('sans')}
                className={`px-2.5 py-0.5 rounded-full text-[11.5px] transition-colors ${
                  fontStyle === 'sans' ? 'bg-elevated text-ink font-medium shadow-xs' : 'text-ink-muted hover:text-ink'
                }`}
              >
                Sans
              </button>
            </div>

            <div className="hidden sm:inline-flex items-center p-0.5 rounded-full bg-recessed border border-hairline">
              {(['focused', 'wide'] as const).map((w) => (
                <button
                  key={w}
                  type="button"
                  onClick={() => setWidthMeasure(w)}
                  className={`px-2 py-0.5 rounded-full text-[11px] capitalize transition-colors ${
                    widthMeasure === w ? 'bg-elevated text-ink font-medium shadow-xs' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {w}
                </button>
              ))}
            </div>

            {onChangeTheme && (
              <div className="inline-flex items-center gap-1 pl-1 border-l border-hairline">
                {COUNCIL_THEMES.map((t) => {
                  const active = theme === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onChangeTheme(t.id)}
                      aria-label={`Switch paper theme to ${t.folioName}`}
                      title={t.folioName}
                      className={`w-5 h-5 rounded-full border transition-transform ${
                        active ? 'border-accent scale-110 ring-2 ring-accent/25' : 'border-hairline-strong hover:scale-105'
                      }`}
                      style={{ backgroundColor: t.swatchBg }}
                    />
                  );
                })}
              </div>
            )}

            <span className="w-px h-4 bg-hairline" aria-hidden="true" />

            <motion.button
              type="button"
              whileTap={COUNCIL_MOTION.tactileTap}
              onClick={() => setReadingMode(false)}
              data-testid="exit-reading-mode-btn"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium text-ink hover:bg-recessed transition-colors"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Exit Reading</span>
              <kbd className="kbd-keycap hidden sm:inline-flex">Esc</kbd>
            </motion.button>
          </motion.div>
        )}
      </AnimatePresence>

      {readingMode && surfaceMode === 'document' && readProgress > 0.5 && (
        <div
          aria-hidden="true"
          data-testid="report-reading-progress"
          className="print-hide pointer-events-none fixed top-0 left-0 right-0 h-[2px] z-40 bg-transparent overflow-hidden"
        >
          <div
            className="h-full bg-accent transition-[width] duration-75"
            style={{ width: `${readProgress}%` }}
          />
        </div>
      )}

      {!readingMode && (
        <div className="print-hide h-12 shrink-0 border-b border-hairline px-4 flex items-center justify-between gap-3 bg-paper relative z-30">
          {surfaceMode === 'document' && readProgress > 0.5 && (
            <div
              aria-hidden="true"
              data-testid="report-reading-progress"
              className="pointer-events-none absolute left-0 right-0 bottom-0 h-[2px] bg-transparent overflow-hidden"
            >
              <div
                className="h-full bg-accent transition-[width] duration-75"
                style={{ width: `${readProgress}%` }}
              />
            </div>
          )}

          <div
            role="tablist"
            aria-label="Report studio surface"
            className="inline-flex items-center p-0.5 rounded-lg bg-desk border border-hairline shrink-0"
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
                  data-testid={`report-surface-${id}`}
                  onClick={() => setSurfaceMode(id)}
                  className={`relative inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium rounded-[6px] transition-colors whitespace-nowrap shrink-0 ${
                    active ? 'text-ink' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="report-mode-pill"
                      transition={COUNCIL_MOTION.springSnappy}
                      className="absolute inset-0 bg-elevated border border-hairline-strong rounded-[6px] shadow-xs"
                      aria-hidden="true"
                    />
                  )}
                  <Icon className="w-3.5 h-3.5 relative z-10" aria-hidden="true" />
                  <span className="relative z-10">{label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <AnimatePresence>
              {isDirty && (
                <motion.div
                  initial={{ opacity: 0, x: 6 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 6 }}
                  transition={COUNCIL_MOTION.springSnappy}
                  className="flex items-center gap-1.5 mr-1"
                >
                  <button
                    type="button"
                    onClick={() => setDraftMarkdown(session.report.markdown)}
                    title="Revert unsaved edits"
                    className="inline-flex items-center gap-1 px-2 py-1 text-[12px] text-ink-muted hover:text-ink rounded-lg hover:bg-recessed transition-colors whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">Revert</span>
                  </button>
                  <motion.button
                    type="button"
                    whileTap={COUNCIL_MOTION.tactileTap}
                    onClick={handleSave}
                    disabled={saving}
                    className="btn-ink inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-lg disabled:opacity-50 whitespace-nowrap"
                  >
                    <Save className="w-3.5 h-3.5" aria-hidden="true" />
                    {saving ? 'Saving…' : 'Save'}
                  </motion.button>
                </motion.div>
              )}
            </AnimatePresence>

            {savedToast && !isDirty && (
              <span className="inline-flex items-center gap-1 text-[12px] font-medium text-signal-done px-2 whitespace-nowrap">
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                Saved
              </span>
            )}

            {surfaceMode === 'document' && onRunCitationAudit && session.evidence.length > 0 && (
              <motion.button
                type="button"
                whileTap={COUNCIL_MOTION.tactileTap}
                onClick={() => void onRunCitationAudit()}
                disabled={auditBusy}
                title="Run adversarial citation audit"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-lg text-ink-secondary hover:text-ink hover:bg-recessed transition-colors whitespace-nowrap disabled:opacity-50"
              >
                {auditBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-signal-done" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
                )}
                <span className="hidden 2xl:inline">{auditBusy ? 'Auditing…' : 'Audit'}</span>
              </motion.button>
            )}

            {surfaceMode === 'document' && headings.length > 0 && (
              <button
                type="button"
                onClick={() => setShowOutline((v) => !v)}
                aria-pressed={showOutline}
                title="Toggle document outline"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-lg transition-colors whitespace-nowrap ${
                  showOutline
                    ? 'bg-ink text-paper'
                    : 'text-ink-secondary hover:text-ink hover:bg-recessed'
                }`}
              >
                <ListTree className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden xl:inline">Outline</span>
              </button>
            )}

            {surfaceMode === 'document' && (
              <motion.button
                type="button"
                whileTap={COUNCIL_MOTION.tactileTap}
                onClick={() => setReadingMode(true)}
                aria-label="Enter distraction-free reading mode"
                title="Distraction-free Reading Mode"
                data-testid="enter-reading-mode-btn"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-lg text-ink-secondary hover:text-ink hover:bg-recessed transition-colors whitespace-nowrap"
              >
                <BookOpenCheck className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden xl:inline">Read</span>
              </motion.button>
            )}

            {surfaceMode === 'document' && (
              <div ref={customizeRef} className="relative">
                <button
                  type="button"
                  onClick={() => setShowCustomize((v) => !v)}
                  aria-expanded={showCustomize}
                  aria-label="Customize report layout and typography"
                  data-testid="report-style-btn"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-lg transition-colors whitespace-nowrap ${
                    showCustomize
                      ? 'bg-ink text-paper'
                      : 'text-ink-secondary hover:text-ink hover:bg-recessed'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden xl:inline">Style</span>
                </button>

                <AnimatePresence>
                  {showCustomize && (
                    <motion.div
                      initial={COUNCIL_MOTION.popoverSpring.initial}
                      animate={COUNCIL_MOTION.popoverSpring.animate}
                      exit={COUNCIL_MOTION.popoverSpring.exit}
                      transition={COUNCIL_MOTION.popoverSpring.transition}
                      data-testid="report-style-popover"
                      className="absolute right-0 top-10 z-40 w-72 popover-surface rounded-xl p-4 space-y-4"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[12.5px] font-semibold text-ink">
                          Reading &amp; Page Style
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowCustomize(false)}
                          aria-label="Close appearance menu"
                          className="text-ink-muted hover:text-ink p-0.5 rounded"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {onChangeTheme && (
                        <div className="space-y-1.5">
                          <div className="text-[11px] font-medium text-ink-muted">Paper Theme</div>
                          <div className="grid grid-cols-3 gap-1.5">
                            {COUNCIL_THEMES.map((t) => {
                              const active = theme === t.id;
                              return (
                                <button
                                  key={t.id}
                                  type="button"
                                  onClick={() => onChangeTheme(t.id)}
                                  className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg border text-[11.5px] font-medium transition-all ${
                                    active
                                      ? 'border-accent bg-accent-tint text-ink'
                                      : 'border-hairline bg-recessed text-ink-secondary hover:border-hairline-strong hover:text-ink'
                                  }`}
                                >
                                  <span
                                    className="w-3.5 h-3.5 rounded-full border border-hairline-strong shrink-0"
                                    style={{ backgroundColor: t.swatchBg }}
                                    aria-hidden="true"
                                  />
                                  <span className="truncate">{t.label}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-ink-muted">Typography</div>
                        <div className="grid grid-cols-2 gap-1 p-0.5 bg-desk border border-hairline rounded-lg">
                          <button
                            type="button"
                            onClick={() => setFontStyle('serif')}
                            className={`py-1.5 text-[12px] font-medium rounded-md transition-all font-editorial ${
                              fontStyle === 'serif'
                                ? 'bg-elevated text-ink shadow-xs'
                                : 'text-ink-muted hover:text-ink'
                            }`}
                          >
                            Editorial Serif
                          </button>
                          <button
                            type="button"
                            onClick={() => setFontStyle('sans')}
                            className={`py-1.5 text-[12px] font-medium rounded-md transition-all ${
                              fontStyle === 'sans'
                                ? 'bg-elevated text-ink shadow-xs'
                                : 'text-ink-muted hover:text-ink'
                            }`}
                          >
                            Swiss Sans
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-ink-muted">Text Size</div>
                        <div className="grid grid-cols-3 gap-1 p-0.5 bg-desk border border-hairline rounded-lg">
                          {(['compact', 'standard', 'large'] as const).map((sz) => (
                            <button
                              key={sz}
                              type="button"
                              onClick={() => setTextScale(sz)}
                              className={`py-1.5 text-[11.5px] font-medium rounded-md capitalize transition-all ${
                                textScale === sz
                                  ? 'bg-elevated text-ink shadow-xs'
                                  : 'text-ink-muted hover:text-ink'
                              }`}
                            >
                              {sz}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-ink-muted">Page Width</div>
                        <div className="grid grid-cols-3 gap-1 p-0.5 bg-desk border border-hairline rounded-lg">
                          {(['focused', 'wide', 'full'] as const).map((w) => (
                            <button
                              key={w}
                              type="button"
                              onClick={() => setWidthMeasure(w)}
                              className={`py-1.5 text-[11.5px] font-medium rounded-md capitalize transition-all ${
                                widthMeasure === w
                                  ? 'bg-elevated text-ink shadow-xs'
                                  : 'text-ink-muted hover:text-ink'
                              }`}
                            >
                              {w}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-ink-muted">Panel Size</div>
                        <div className="grid grid-cols-3 gap-1 p-0.5 bg-desk border border-hairline rounded-lg">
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
                                  ? 'bg-elevated text-ink shadow-xs'
                                  : 'text-ink-muted hover:text-ink'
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
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium text-ink-secondary hover:text-ink hover:bg-recessed rounded-lg transition-colors whitespace-nowrap"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span className="hidden xl:inline">{copied ? 'Copied' : 'Copy'}</span>
            </button>

            <div ref={exportMenuRef} className="relative">
              <motion.button
                type="button"
                whileTap={COUNCIL_MOTION.tactileTap}
                onClick={() => setShowExportMenu((v) => !v)}
                aria-expanded={showExportMenu}
                aria-haspopup="menu"
                aria-label="Export report and scholarly formats"
                data-testid="report-export-btn"
                className={`btn-subtle inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium rounded-lg whitespace-nowrap shrink-0 ${
                  showExportMenu ? 'bg-ink text-paper border-ink' : ''
                }`}
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Export</span>
                <ChevronDown className="w-3 h-3 opacity-75" aria-hidden="true" />
              </motion.button>

              <AnimatePresence>
                {showExportMenu && (
                  <motion.div
                    role="menu"
                    aria-label="Scholarly export formats"
                    initial={COUNCIL_MOTION.popoverSpring.initial}
                    animate={COUNCIL_MOTION.popoverSpring.animate}
                    exit={COUNCIL_MOTION.popoverSpring.exit}
                    transition={COUNCIL_MOTION.popoverSpring.transition}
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
                        className="flex items-start justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-recessed transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-medium text-ink leading-snug">
                            {item.label}
                          </div>
                          <div className="text-[11px] text-ink-muted leading-snug">
                            {item.desc}
                          </div>
                        </div>
                        <span className="font-mono text-[11px] text-ink-secondary shrink-0 pt-0.5">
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
              className="hidden lg:inline-flex p-1.5 text-ink-secondary hover:text-ink hover:bg-recessed rounded-lg transition-colors"
            >
              {layoutSize === 'full' ? (
                <Minimize2 className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>
      )}

      {!draftMarkdown.trim() && surfaceMode === 'document' && isRunning ? (
        <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
          <div className="paper-sheet rounded-2xl max-w-md w-full p-8 space-y-4">
            <div className="text-[11.5px] font-mono text-ink-muted tabular-nums">
              {session.orchestrationStage === 'planning'
                ? 'Phase 1 of 4 · Designing research plan'
                : session.orchestrationStage === 'researching'
                  ? 'Phase 2 of 4 · Scouts gathering & synthesizing sources'
                  : session.orchestrationStage === 'synthesizing'
                    ? 'Phase 3 of 4 · Synthesizing publication & visuals'
                    : 'Phase 4 of 4 · Adversarially auditing inline citations'}
            </div>
            <h2 className="font-editorial text-[22px] font-medium text-ink">
              Composing your research report
            </h2>
            <p className="text-[13.5px] text-ink-secondary leading-relaxed">
              The Council is verifying claims across all sub-topics. Once complete, your interactive, directly editable report opens right here.
            </p>
            <div className="pt-2 space-y-2">
              <div className="h-1.5 w-3/4 mx-auto rounded-full bg-recessed overflow-hidden">
                <div className="h-full w-2/3 bg-accent/55 rounded-full" />
              </div>
              <div className="h-1.5 w-1/2 mx-auto rounded-full bg-recessed" />
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex overflow-hidden relative">
          <AnimatePresence>
            {showOutline && !readingMode && surfaceMode === 'document' && headings.length > 0 && (
              <motion.aside
                initial={{ opacity: 0, x: -16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -16 }}
                transition={COUNCIL_MOTION.springDrawer}
                aria-label="Document outline"
                className="print-hide w-56 shrink-0 border-r border-hairline bg-paper overflow-y-auto px-3 py-5 hidden md:block"
              >
                <div className="text-[11px] font-medium text-ink-muted px-2.5 mb-2.5">
                  Contents
                </div>
                <nav className="space-y-0.5">
                  {headings.map((h) => {
                    const isActive =
                      activeHeadingText !== null &&
                      activeHeadingText.toLowerCase() === h.text.trim().toLowerCase();
                    return (
                      <button
                        key={h.id}
                        type="button"
                        onClick={() => jumpToHeading(h.text)}
                        className={`w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] transition-colors truncate ${
                          isActive
                            ? 'bg-accent-tint text-accent font-medium'
                            : 'text-ink-secondary hover:text-ink hover:bg-recessed'
                        } ${
                          h.level === 1
                            ? 'font-semibold'
                            : h.level === 3
                              ? 'pl-5 text-[11.5px]'
                              : 'pl-3'
                        }`}
                      >
                        {h.text}
                      </button>
                    );
                  })}
                </nav>
              </motion.aside>
            )}
          </AnimatePresence>

          {surfaceMode === 'document' ? (
            <div
              ref={paperViewportRef}
              onScroll={handlePaperScroll}
              className={`paper-scroll-viewport flex-1 min-w-0 h-full overflow-y-auto px-4 sm:px-8 ${
                readingMode ? 'pt-16 pb-14' : 'py-6 sm:py-8'
              }`}
            >
              <article
                className={`paper-sheet rounded-2xl mx-auto px-6 sm:px-12 py-8 sm:py-11 transition-[max-width] duration-200 ${measureClass}`}
              >
                <header
                  data-testid="publication-masthead"
                  className="pb-5 mb-6 border-b border-hairline space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-[0.1em] text-ink-muted">
                      <span className="text-accent font-semibold">
                        {session.researchMode === 'fast' ? 'Fast Research Brief' : 'Research Monograph'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{session.id}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {headings.length > 0 && !readingMode && (
                        <button
                          type="button"
                          onClick={() => setShowOutline((v) => !v)}
                          aria-pressed={showOutline}
                          className={`print-hide inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md font-mono text-[10.5px] border transition-colors ${
                            showOutline
                              ? 'bg-ink text-paper border-ink'
                              : 'bg-desk text-ink-secondary border-hairline hover:border-hairline-strong hover:text-ink'
                          }`}
                        >
                          <ListTree className="w-3 h-3" aria-hidden="true" />
                          <span>{showOutline ? 'Hide Outline' : 'Outline'}</span>
                        </button>
                      )}
                      <span className="font-mono text-[10.5px] tabular-nums text-ink-faint">
                        Rev {session.report.revision || 1}
                        {session.report.editedByUser ? ' · Edited' : ''}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-ink-muted font-mono tabular-nums">
                    <span>{readMinutes} min read</span>
                    <span aria-hidden="true">·</span>
                    <span>{wordCount.toLocaleString()} words</span>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={jumpToReferences}
                      className="text-ink-muted hover:text-accent underline-offset-2 hover:underline transition-colors"
                    >
                      {session.evidence.length} grounded source{session.evidence.length === 1 ? '' : 's'}
                    </button>
                    {verifiedPct !== null && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-signal-done font-medium">
                          {verifiedPct}% citations verified ({verifiedCitations}/{session.citations.length})
                        </span>
                      </>
                    )}
                    {visualFigureCount > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          {visualFigureCount} figure{visualFigureCount === 1 ? '' : 's'}
                        </span>
                      </>
                    )}
                    {updatedLabel && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>Updated {updatedLabel}</span>
                      </>
                    )}
                  </div>
                </header>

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
                  hideToolbar={readingMode}
                  onChangeMarkdown={setDraftMarkdown}
                  onInspectEvidence={(id) => setInspectedEvidenceId(id)}
                  onSaveShortcut={handleSave}
                  editorContainerRef={editorContainerRef}
                />

                <section
                  id="report-references-dossier"
                  data-testid="report-references-dossier"
                  aria-labelledby="cited-sources-ledger-heading"
                  className="mt-12 pt-7 border-t border-hairline"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
                    <h2
                      id="cited-sources-ledger-heading"
                      className="font-editorial text-[17px] font-semibold text-ink"
                    >
                      References &amp; Grounded Sources
                    </h2>
                    <span className="text-[11.5px] font-mono tabular-nums text-ink-muted">
                      {citedEvidence.length} grounded source{citedEvidence.length === 1 ? '' : 's'}
                      {session.citations.length > 0 && (
                        <>
                          {' · '}
                          <span className="text-signal-done font-medium">
                            {verifiedCitations} verified citation{verifiedCitations === 1 ? '' : 's'}
                          </span>
                        </>
                      )}
                    </span>
                  </div>

                  {citedEvidence.length === 0 ? (
                    <div className="rounded-xl border border-hairline bg-desk/65 px-5 py-4 space-y-1.5">
                      <div className="flex items-center gap-2 text-[13px] font-medium text-ink">
                        <AlertCircle className="w-4 h-4 text-signal-warn shrink-0" aria-hidden="true" />
                        <span>0 external sources were indexed in this run</span>
                      </div>
                      <p className="text-[12.5px] text-ink-secondary leading-relaxed">
                        Verify your active search engines or LLM provider keys in the Sources tab, or re-run the research prompt to ground claims against live web and scholarly references.
                      </p>
                    </div>
                  ) : (
                    <ol className="divide-y divide-hairline">
                      {citedEvidence.map((ev) => {
                        const domain = extractSourceLabel(ev.url, ev.title, ev.provider);
                        const num = extractCitationOrdinal(ev.id).padStart(2, '0');
                        const isSelected = inspectedEvidenceId === ev.id;
                        const verdict = verdictMap.get(ev.id);
                        const snippetOpen = Boolean(expandedRefSnippets[ev.id]);
                        const hasSafeUrl = Boolean(ev.url && isSafeExternalUrl(ev.url));
                        return (
                          <li
                            key={ev.id}
                            className={`py-3.5 px-3 -mx-3 rounded-xl transition-colors ${
                              isSelected ? 'bg-accent-tint/70' : 'hover:bg-recessed/50'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                                <span className="font-mono text-[11px] font-semibold tabular-nums text-ink-muted mt-0.5 shrink-0">
                                  [{num}]
                                </span>
                                <SiteLogo
                                  url={ev.url}
                                  label={domain}
                                  size="sm"
                                  className="mt-0.5 shrink-0"
                                />
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="text-[13.5px] font-medium text-ink leading-snug">
                                    {hasSafeUrl ? (
                                      <a
                                        href={ev.url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="hover:text-accent hover:underline underline-offset-2 inline-flex items-baseline gap-1"
                                      >
                                        <span>{ev.title}</span>
                                        <ArrowUpRight className="w-3 h-3 shrink-0 text-ink-faint inline" aria-hidden="true" />
                                      </a>
                                    ) : (
                                      <span>{ev.title}</span>
                                    )}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-ink-muted">
                                    <span className="font-medium text-ink-secondary">{domain}</span>
                                    {ev.publishedDate && (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <span className="font-mono tabular-nums">{ev.publishedDate}</span>
                                      </>
                                    )}
                                    <span className="px-1.5 py-0.5 rounded bg-desk border border-hairline font-mono text-[10px] text-ink-secondary">
                                      {ev.provider}
                                    </span>
                                    {verdict && (
                                      <span
                                        className={`inline-flex items-center gap-1 font-mono text-[10.5px] font-medium ${
                                          verdict === 'verified'
                                            ? 'text-signal-done'
                                            : verdict === 'contradicted'
                                              ? 'text-signal-error'
                                              : verdict === 'unsupported'
                                                ? 'text-signal-warn'
                                                : 'text-ink-muted'
                                        }`}
                                      >
                                        {verdict === 'verified' ? (
                                          <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                                        ) : (
                                          <AlertCircle className="w-3 h-3" aria-hidden="true" />
                                        )}
                                        <span>
                                          {verdict === 'verified'
                                            ? 'Verified'
                                            : verdict === 'contradicted'
                                              ? 'Conflict'
                                              : verdict === 'unsupported'
                                                ? 'Needs 2nd source'
                                                : 'Indexed'}
                                        </span>
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>

                              <div className="print-hide flex items-center gap-1 shrink-0">
                                {ev.rawSnippet && (
                                  <button
                                    type="button"
                                    onClick={() => toggleRefSnippet(ev.id)}
                                    aria-expanded={snippetOpen}
                                    className="px-2 py-1 rounded-md font-mono text-[10.5px] text-ink-muted hover:text-ink hover:bg-recessed border border-hairline transition-colors"
                                  >
                                    {snippetOpen ? 'Hide' : 'Snippet'}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setInspectedEvidenceId(ev.id)}
                                  title="Inspect full evidence dossier"
                                  aria-label={`Inspect evidence ${ev.id}`}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md font-mono text-[10.5px] text-ink-secondary hover:text-ink hover:bg-recessed border border-hairline transition-colors"
                                >
                                  <BookOpen className="w-3 h-3" aria-hidden="true" />
                                  <span className="hidden sm:inline">Dossier</span>
                                </button>
                              </div>
                            </div>

                            {snippetOpen && ev.rawSnippet && (
                              <blockquote className="mt-2.5 ml-8 pl-3 border-l-2 border-hairline-strong text-[12.5px] font-editorial text-ink-secondary leading-relaxed">
                                “{ev.rawSnippet}”
                              </blockquote>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </section>
              </article>
            </div>
          ) : surfaceMode === 'matrix' ? (
            <ExtractionMatrixPanel
              session={session}
              onInspectEvidence={(id) => setInspectedEvidenceId(id)}
              onOpenOverview={onOpenOverview}
            />
          ) : surfaceMode === 'review' ? (
            <StormRoundtablePanel
              session={session}
              onInspectEvidence={(id) => setInspectedEvidenceId(id)}
            />
          ) : (
            <div className="flex-1 min-w-0 h-full flex flex-col bg-paper">
              <div className="shrink-0 border-b border-hairline px-6 py-2 flex items-center justify-between text-[11.5px] text-ink-muted">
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
                className="flex-1 w-full resize-none px-6 sm:px-10 py-6 font-mono text-[13px] leading-[1.75] text-ink bg-paper focus:outline-none"
              />
            </div>
          )}

          <AnimatePresence>
            {inspectedEvidence && (
              <motion.aside
                key="evidence-dossier"
                role="dialog"
                aria-label={`Evidence dossier for ${inspectedEvidence.id}`}
                data-testid="evidence-dossier-drawer"
                initial={{ x: '100%', opacity: 0.6 }}
                animate={{ x: 0, opacity: 1 }}
                exit={{ x: '100%', opacity: 0.6 }}
                transition={COUNCIL_MOTION.springDrawer}
                className="print-hide absolute right-0 top-0 bottom-0 z-30 w-[368px] max-w-[92%] bg-elevated border-l border-hairline-strong shadow-[var(--shadow-popover)] flex flex-col"
              >
                <div className="px-5 py-4 border-b border-hairline flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded bg-ink text-paper tabular-nums">
                      {extractCitationOrdinal(inspectedEvidence.id).padStart(2, '0')}
                    </span>
                    <span className="text-[12.5px] font-semibold text-ink truncate">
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
                          className="p-1 text-ink-muted hover:text-ink rounded-md hover:bg-recessed transition-colors"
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
                          className="p-1 text-ink-muted hover:text-ink rounded-md hover:bg-recessed transition-colors"
                        >
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setInspectedEvidenceId(null)}
                      aria-label="Close evidence panel"
                      className="p-1 text-ink-muted hover:text-ink rounded-md hover:bg-recessed transition-colors"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto p-5 space-y-5">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-ink-muted">
                      <SiteLogo
                        url={inspectedEvidence.url}
                        label={extractSourceLabel(
                          inspectedEvidence.url,
                          inspectedEvidence.title,
                          inspectedEvidence.provider,
                        )}
                        size="sm"
                      />
                      <span className="font-medium text-ink">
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
                            ? 'text-signal-error'
                            : verdictMap.get(inspectedEvidence.id) === 'unsupported'
                              ? 'text-signal-warn'
                              : verdictMap.get(inspectedEvidence.id) === 'pending'
                                ? 'text-ink-secondary'
                                : 'text-signal-done'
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

                    <h3 className="font-editorial text-[18px] font-semibold text-ink leading-snug">
                      {inspectedEvidence.title}
                    </h3>

                    {(inspectedEvidence.authors?.length ||
                      inspectedEvidence.venue ||
                      inspectedEvidence.doi ||
                      typeof inspectedEvidence.citationCount === 'number' ||
                      inspectedEvidence.citationHop) && (
                      <div className="pt-1.5 border-t border-hairline space-y-1 text-[12px] text-ink-secondary">
                        {inspectedEvidence.authors && inspectedEvidence.authors.length > 0 && (
                          <div className="text-ink leading-snug">
                            {inspectedEvidence.authors.slice(0, 4).join(', ')}
                            {inspectedEvidence.authors.length > 4 ? ' et al.' : ''}
                            {inspectedEvidence.publicationYear ? ` (${inspectedEvidence.publicationYear})` : ''}
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-ink-muted tabular-nums">
                          {inspectedEvidence.venue && (
                            <span className="font-sans italic text-ink-secondary">
                              {inspectedEvidence.venue}
                            </span>
                          )}
                          {typeof inspectedEvidence.citationCount === 'number' && (
                            <span>{inspectedEvidence.citationCount.toLocaleString()} cites</span>
                          )}
                          {inspectedEvidence.citationHop && inspectedEvidence.citationHop > 0 && (
                            <span className="text-accent">
                              1-hop {inspectedEvidence.citationRelation === 'cited_by' ? 'cited-by' : 'reference'}
                            </span>
                          )}
                          {inspectedEvidence.isOpenAccess && (
                            <span className="text-signal-done">Open Access</span>
                          )}
                          {inspectedEvidence.isRetracted && (
                            <span className="text-signal-error font-semibold">Retracted</span>
                          )}
                        </div>
                        {inspectedEvidence.doi && (
                          <div className="font-mono text-[11px] break-all">
                            <a
                              href={`https://doi.org/${encodeURIComponent(inspectedEvidence.doi)}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-accent hover:underline"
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
                            ? 'bg-error-tint border-error-border text-signal-error'
                            : verdictMap.get(inspectedEvidence.id) === 'unsupported'
                              ? 'bg-warn-tint border-warn-border text-signal-warn'
                              : 'bg-done-tint border-done-border text-signal-done'
                        }`}
                      >
                        <span className="font-semibold">Auditor review: </span>
                        {citationMap.get(inspectedEvidence.id)?.auditorNote}
                      </div>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-ink-muted">
                      <span>Extracted Evidence Passage</span>
                      {inspectedEvidence.pageWordCount && inspectedEvidence.pageWordCount > 0 && (
                        <span className="font-mono tabular-nums text-ink-secondary">
                          {inspectedEvidence.pageWordCount.toLocaleString()} words read
                        </span>
                      )}
                    </div>
                    <blockquote className="bg-recessed border border-hairline rounded-xl p-4 font-editorial text-[14px] text-ink leading-relaxed">
                      “{inspectedEvidence.rawSnippet}”
                    </blockquote>
                  </div>

                  {inspectedEvidence.fullTextExcerpt &&
                    inspectedEvidence.fullTextExcerpt.trim() !==
                      inspectedEvidence.rawSnippet.trim() && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-ink-muted">
                          Deep-Read Page Excerpt
                        </div>
                        <div className="bg-paper border border-hairline rounded-xl p-3.5 text-[12.5px] text-ink-secondary leading-relaxed">
                          {inspectedEvidence.fullTextExcerpt}
                        </div>
                      </div>
                    )}

                  {inspectedEvidence.imageUrl && isSafeExternalUrl(inspectedEvidence.imageUrl) && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium text-ink-muted">
                        Extracted Source Visual
                      </div>
                      <figure className="rounded-xl border border-hairline bg-recessed overflow-hidden">
                        <img
                          src={`/api/media?url=${encodeURIComponent(inspectedEvidence.imageUrl)}`}
                          alt={inspectedEvidence.imageCaption || inspectedEvidence.title}
                          loading="lazy"
                          className="w-full max-h-44 object-contain bg-paper"
                        />
                        {inspectedEvidence.imageCaption && (
                          <figcaption className="px-3 py-2 text-[11px] text-ink-secondary border-t border-hairline">
                            {inspectedEvidence.imageCaption}
                          </figcaption>
                        )}
                      </figure>
                    </div>
                  )}

                  {inspectedCitationClaims.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[11px] font-medium text-ink-muted">
                        Audited Claims Grounded by This Source
                      </div>
                      <div className="space-y-2">
                        {inspectedCitationClaims.map((claim) => (
                          <div
                            key={claim.id}
                            className="p-3 rounded-xl border border-hairline bg-paper space-y-1"
                          >
                            <p className="text-[12.5px] text-ink leading-snug">
                              {claim.claimText}
                            </p>
                            <div className="text-[11px] text-ink-muted">
                              Audited by {claim.auditor} · {claim.auditorNote}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <dl className="grid grid-cols-2 gap-3 pt-4 border-t border-hairline text-[12px]">
                    <div>
                      <dt className="text-ink-muted">Retrieval Engine</dt>
                      <dd className="font-mono text-ink mt-0.5">
                        {inspectedEvidence.provider}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-ink-muted">Scout Piece</dt>
                      <dd className="font-mono text-ink mt-0.5">
                        {inspectedEvidence.retrievedBy}
                      </dd>
                    </div>
                  </dl>
                </div>

                {inspectedEvidence.url && isSafeExternalUrl(inspectedEvidence.url) && (
                  <div className="p-4 border-t border-hairline bg-recessed/70">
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
});
