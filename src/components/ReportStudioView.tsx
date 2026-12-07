import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  AlertTriangle,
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
  History,
  Info,
  ListTree,
  Loader2,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Printer,
  RotateCcw,
  Save,
  Scale,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Table2,
  X,
} from 'lucide-react';
import type {
  CouncilSession,
  CslStyleId,
  EvidenceRecord,
  ModelCatalogEntry,
} from '../council/types';
import {
  buildCitationStatusMaps,
  getCitationStatusDisplay,
  getEpistemicTierDisplay,
} from '../council/citationStatus';
import { buildFallbackExtractionMatrix } from '../council/scholarlyExport';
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
import type { LibraryPassageFocus } from './KnowledgeVaultView';
import { RevisionHistoryDrawer } from './RevisionHistoryDrawer';
import {
  RichReportEditor,
  type ReportExcerptActionMode,
  type ReportExcerptPayload,
} from './RichReportEditor';
export type { ReportExcerptActionMode, ReportExcerptPayload };
import { SiteLogo } from './SiteLogo';
import { StormRoundtablePanel } from './StormRoundtablePanel';

const CSL_STYLE_OPTIONS: Array<{ id: CslStyleId; label: string }> = [
  { id: 'apa', label: 'APA 7' },
  { id: 'ieee', label: 'IEEE' },
  { id: 'nature', label: 'Nature' },
  { id: 'chicago', label: 'Chicago' },
  { id: 'mla', label: 'MLA 9' },
  { id: 'vancouver', label: 'Vancouver' },
  { id: 'harvard', label: 'Harvard' },
];

export type ReportSurfaceMode = 'document' | 'matrix' | 'review' | 'source';
export type ReportFontStyle = 'serif' | 'sans';
export type ReportTextScale = 'compact' | 'standard' | 'large';
export type ReportWidthMeasure = 'focused' | 'wide' | 'full';
export type RightPaneLayoutSize = 'split' | 'wide' | 'full';

interface ReportStudioViewProps {
  session: CouncilSession;
  models?: ModelCatalogEntry[];
  scopedDocIds?: string[];
  layoutSize: RightPaneLayoutSize;
  onChangeLayoutSize: (size: RightPaneLayoutSize) => void;
  onSaveReport: (markdown: string, title?: string) => Promise<void>;
  onSessionUpdated?: (session: CouncilSession) => void;
  surfaceMode?: ReportSurfaceMode;
  onChangeSurfaceMode?: (mode: ReportSurfaceMode) => void;
  theme?: CouncilTheme;
  onChangeTheme?: (theme: CouncilTheme) => void;
  readingMode?: boolean;
  onChangeReadingMode?: (reading: boolean) => void;
  onRunCitationAudit?: () => Promise<void>;
  auditBusy?: boolean;
  onOpenOverview?: () => void;
  onOpenLibraryPassage?: (focus: LibraryPassageFocus) => void;
  onAskChatWithExcerpt?: (payload: ReportExcerptPayload) => void;
}

export const ReportStudioView = memo(function ReportStudioView({
  session,
  models = [],
  scopedDocIds,
  layoutSize,
  onChangeLayoutSize,
  onSaveReport,
  onSessionUpdated,
  surfaceMode: controlledSurfaceMode,
  onChangeSurfaceMode,
  theme,
  onChangeTheme,
  readingMode: controlledReadingMode,
  onChangeReadingMode,
  onRunCitationAudit,
  auditBusy,
  onOpenOverview,
  onOpenLibraryPassage,
  onAskChatWithExcerpt,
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
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showStyleSection, setShowStyleSection] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [cslStyle, setCslStyle] = useState<CslStyleId>('apa');
  const [nliAuditBusy, setNliAuditBusy] = useState(false);
  const [scholarlyToggleBusy, setScholarlyToggleBusy] = useState(false);
  const [epistemicToast, setEpistemicToast] = useState<string | null>(null);

  const [draftMarkdown, setDraftMarkdown] = useState(session.report.markdown);
  const [baseMarkdown, setBaseMarkdown] = useState(session.report.markdown);
  const [syncedRevision, setSyncedRevision] = useState(session.report.revision);
  const [pendingRemoteUpdate, setPendingRemoteUpdate] = useState<{
    markdown: string;
    revision: number;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState(false);
  const [copied, setCopied] = useState(false);
  const [inspectedEvidenceId, setInspectedEvidenceId] = useState<string | null>(null);
  const [expandedRefSnippets, setExpandedRefSnippets] = useState<Record<string, boolean>>({});
  const [readProgress, setReadProgress] = useState(0);
  const [activeHeadingText, setActiveHeadingText] = useState<string | null>(null);

  const editorContainerRef = useRef<HTMLDivElement>(null);
  const paperViewportRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  const lastSyncedSessionRef = useRef<string>(session.id);
  const lastSyncedRevisionRef = useRef<number>(session.report.revision);
  const draftMarkdownRef = useRef<string>(draftMarkdown);
  const baseMarkdownRef = useRef<string>(baseMarkdown);
  draftMarkdownRef.current = draftMarkdown;
  baseMarkdownRef.current = baseMarkdown;

  const normalizeForCompare = (md: string) => md.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trim();

  useEffect(() => {
    const isNewSession = lastSyncedSessionRef.current !== session.id;
    const isNewRevision = lastSyncedRevisionRef.current !== session.report.revision;

    if (isNewSession) {
      lastSyncedSessionRef.current = session.id;
      lastSyncedRevisionRef.current = session.report.revision;
      setDraftMarkdown(session.report.markdown);
      setBaseMarkdown(session.report.markdown);
      setSyncedRevision(session.report.revision);
      setPendingRemoteUpdate(null);
      setInspectedEvidenceId(null);
      return;
    }

    if (isNewRevision) {
      lastSyncedRevisionRef.current = session.report.revision;
      const incomingNormalized = normalizeForCompare(session.report.markdown);
      const draftNormalized = normalizeForCompare(draftMarkdownRef.current);
      const baseNormalized = normalizeForCompare(baseMarkdownRef.current);
      const currentlyDirty = draftNormalized !== baseNormalized;

      if (!currentlyDirty || incomingNormalized === draftNormalized) {
        setDraftMarkdown(session.report.markdown);
        setBaseMarkdown(session.report.markdown);
        setSyncedRevision(session.report.revision);
        setPendingRemoteUpdate(null);
      } else {
        setPendingRemoteUpdate({
          markdown: session.report.markdown,
          revision: session.report.revision,
        });
      }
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
    if (!showMoreMenu) return;
    const handleOutside = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setShowMoreMenu(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowMoreMenu(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [showMoreMenu]);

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

  const isDirty = normalizeForCompare(draftMarkdown) !== normalizeForCompare(baseMarkdown);
  const headings = useMemo(() => extractMarkdownHeadings(draftMarkdown), [draftMarkdown]);
  const evidenceMap = useMemo(
    () => new Map(session.evidence.map((e) => [e.id, e])),
    [session.evidence],
  );
  const { verdictMap, citationMap } = useMemo(
    () => buildCitationStatusMaps(session.citations),
    [session.citations],
  );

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
    () => (draftMarkdown.match(/```(?:council-visual|council-figure)\b/g) ?? []).length,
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
      setBaseMarkdown(draftMarkdown);
      setPendingRemoteUpdate(null);
      setSavedToast(true);
      setTimeout(() => setSavedToast(false), 2200);
    } finally {
      setSaving(false);
    }
  };

  const handleApplyRemoteUpdate = () => {
    if (!pendingRemoteUpdate) return;
    setDraftMarkdown(pendingRemoteUpdate.markdown);
    setBaseMarkdown(pendingRemoteUpdate.markdown);
    setSyncedRevision(pendingRemoteUpdate.revision);
    setPendingRemoteUpdate(null);
  };

  const handleKeepMyDraft = () => {
    setPendingRemoteUpdate(null);
  };

  const triggerDownloadUrl = (url: string, filename: string) => {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleExportFormat = async (
    kind:
      | 'docx'
      | 'typst'
      | 'tex'
      | 'md'
      | 'bib'
      | 'ris'
      | 'csl-json'
      | 'proof-html'
      | 'proof-json'
      | 'csv',
    filename: string,
  ) => {
    setShowExportMenu(false);
    if (exportingFormat) return;
    setExportingFormat(kind);
    try {
      if (isDirty) {
        await onSaveReport(draftMarkdown);
        setBaseMarkdown(draftMarkdown);
        setPendingRemoteUpdate(null);
      }
      const url =
        kind === 'csv'
          ? councilClient.getExportUrl(session.id, 'csv')
          : councilClient.getPublicationExportUrl(session.id, kind, cslStyle);
      triggerDownloadUrl(url, filename);
    } finally {
      setExportingFormat(null);
    }
  };

  const handleToggleScholarlyMode = async () => {
    if (scholarlyToggleBusy) return;
    setScholarlyToggleBusy(true);
    try {
      const nextValue = !Boolean(session.blockTier4Sources);
      const res = await councilClient.updateEpistemicSettings(session.id, {
        blockTier4Sources: nextValue,
      });
      onSessionUpdated?.(res.session);
      setEpistemicToast(
        nextValue
          ? 'Scholarly Mode enabled: Tier-4 social/blog sources blocked from synthesis.'
          : 'Scholarly Mode disabled: all source tiers permitted.',
      );
      setTimeout(() => setEpistemicToast(null), 3200);
    } catch (err) {
      setEpistemicToast(
        err instanceof Error ? err.message : 'Unable to update Scholarly Mode setting.',
      );
    } finally {
      setScholarlyToggleBusy(false);
    }
  };

  const handleRunFullNliAudit = async () => {
    if (nliAuditBusy || auditBusy) return;
    setNliAuditBusy(true);
    try {
      if (isDirty) {
        await onSaveReport(draftMarkdown);
        setBaseMarkdown(draftMarkdown);
        setPendingRemoteUpdate(null);
      }
      const res = await councilClient.runFullNliAudit(session.id);
      onSessionUpdated?.(res.session);
      setEpistemicToast(
        `Full NLI audit complete: ${res.summary.verified} verified, ${res.summary.partiallySupported} partial, ${res.summary.contradicted} conflicts, ${res.summary.unsupported} unsupported.`,
      );
      setTimeout(() => setEpistemicToast(null), 4500);
    } catch (err) {
      if (onRunCitationAudit) {
        await onRunCitationAudit();
      } else {
        setEpistemicToast(err instanceof Error ? err.message : 'Full NLI audit failed.');
      }
    } finally {
      setNliAuditBusy(false);
    }
  };

  const handleInsertTableIntoManuscript = (markdownTable: string) => {
    setDraftMarkdown((prev) => `${prev.trimEnd()}\n${markdownTable}`);
    setSurfaceMode('document');
    setEpistemicToast('Inserted Extraction Matrix table into active manuscript draft.');
    setTimeout(() => setEpistemicToast(null), 3000);
  };

  const handleBuildMatrixMarkdownForSlash = (): string | null => {
    const matrix =
      session.extractionMatrix &&
      session.extractionMatrix.columns.length > 0 &&
      session.extractionMatrix.rows.length > 0
        ? session.extractionMatrix
        : buildFallbackExtractionMatrix(session.evidence);
    if (!matrix || matrix.columns.length === 0) return null;
    const headers = ['Source', ...matrix.columns.map((c) => c.label.replace(/\|/g, '\\|'))];
    const divider = headers.map(() => '---');
    const lines = [`| ${headers.join(' | ')} |`, `| ${divider.join(' | ')} |`];
    for (const row of matrix.rows.slice(0, 12)) {
      const ev = evidenceMap.get(row.evidenceId);
      const sourceLabel = `${(ev?.title ?? row.evidenceId).replace(/\|/g, '\\|')} [${row.evidenceId}]`;
      const cells = matrix.columns.map((col) =>
        (row.cells[col.id]?.value ?? 'Not reported').replace(/\|/g, '\\|').replace(/\r?\n/g, ' '),
      );
      lines.push(`| ${[sourceLabel, ...cells].join(' | ')} |`);
    }
    return `\n${lines.join('\n')}\n`;
  };

  const handleApplyStormPatch = (originalText: string, proposedText: string) => {
    setDraftMarkdown((prev) => {
      const trimmedOrig = originalText.trim();
      if (trimmedOrig && prev.includes(trimmedOrig)) {
        return prev.replace(trimmedOrig, proposedText.trim());
      }
      return `${prev.trimEnd()}\n\n${proposedText.trim()}\n`;
    });
    setSurfaceMode('document');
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
    const nodes = container.querySelectorAll('h1, h2, h3, h4, h5, h6');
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
    const nodes = Array.from(container.querySelectorAll('h1, h2, h3, h4, h5, h6'));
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
        <div
          data-testid="report-studio-toolbar"
          className="print-hide h-11 shrink-0 border-b border-hairline px-3.5 flex items-center justify-between gap-2 bg-paper relative z-30"
        >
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

          {/* Left: Crisp 4-pill surface switcher */}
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
                  className={`relative inline-flex items-center gap-1.5 px-2.5 py-1 text-[11.5px] font-medium rounded-[6px] transition-colors whitespace-nowrap shrink-0 ${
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

          {/* Right: Compact muscle-memory cluster — Save (when dirty), History, Export ▾, More ⋯, Expand */}
          <div className="flex items-center gap-1 shrink-0">
            <AnimatePresence>
              {isDirty && (
                <motion.div
                  initial={{ opacity: 0, x: 6 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 6 }}
                  transition={COUNCIL_MOTION.springSnappy}
                  className="flex items-center gap-1 mr-0.5"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setDraftMarkdown(baseMarkdown);
                      setPendingRemoteUpdate(null);
                    }}
                    title="Revert unsaved edits"
                    aria-label="Revert unsaved edits"
                    className="p-1.5 text-ink-muted hover:text-ink rounded-lg hover:bg-recessed transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <motion.button
                    type="button"
                    whileTap={COUNCIL_MOTION.tactileTap}
                    onClick={handleSave}
                    disabled={saving}
                    className="btn-ink inline-flex items-center gap-1.5 px-2.5 py-1 text-[11.5px] font-medium rounded-lg disabled:opacity-50 whitespace-nowrap"
                  >
                    <Save className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{saving ? 'Saving…' : 'Save'}</span>
                  </motion.button>
                </motion.div>
              )}
            </AnimatePresence>

            {savedToast && !isDirty && (
              <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-signal-done px-1.5 whitespace-nowrap">
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                Saved
              </span>
            )}

            {surfaceMode === 'document' && (
              <button
                type="button"
                onClick={() => setShowHistoryDrawer((v) => !v)}
                aria-pressed={showHistoryDrawer}
                aria-label="Version history"
                data-testid="report-history-btn"
                title="Version history, snapshots & diffs"
                className={`p-1.5 rounded-lg transition-colors ${
                  showHistoryDrawer
                    ? 'bg-ink text-paper'
                    : 'text-ink-secondary hover:text-ink hover:bg-recessed'
                }`}
              >
                <History className="w-4 h-4" aria-hidden="true" />
              </button>
            )}

            <div ref={exportMenuRef} className="relative">
              <motion.button
                type="button"
                whileTap={COUNCIL_MOTION.tactileTap}
                onClick={() => {
                  setShowMoreMenu(false);
                  setShowExportMenu((v) => !v);
                }}
                aria-expanded={showExportMenu}
                aria-haspopup="menu"
                aria-label="Export report and scholarly formats"
                data-testid="report-export-btn"
                className={`btn-subtle inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-medium rounded-lg whitespace-nowrap shrink-0 ${
                  showExportMenu ? 'bg-ink text-paper border-ink' : ''
                }`}
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Export</span>
                <ChevronDown className="w-3 h-3 opacity-70" aria-hidden="true" />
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
                    className="absolute right-0 top-10 z-40 w-80 max-h-[78vh] overflow-y-auto popover-surface rounded-xl p-2 space-y-1.5"
                  >
                    {isDirty && (
                      <div className="px-2.5 py-1.5 rounded-lg bg-desk border border-hairline text-[11px] text-ink-secondary">
                        Unsaved draft edits will be auto-saved before exporting.
                      </div>
                    )}

                    {/* Quick Print / Copy actions */}
                    <div className="grid grid-cols-2 gap-1">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setShowExportMenu(false);
                          window.print();
                        }}
                        data-testid="report-print-btn"
                        className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-desk hover:bg-recessed border border-hairline text-[11.5px] font-medium text-ink transition-colors"
                      >
                        <Printer className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                        <span>Print / PDF</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          void handleCopyMarkdown();
                        }}
                        className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-desk hover:bg-recessed border border-hairline text-[11.5px] font-medium text-ink transition-colors"
                      >
                        {copied ? (
                          <Check className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
                        ) : (
                          <Copy className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                        )}
                        <span>{copied ? 'Copied' : 'Copy MD'}</span>
                      </button>
                    </div>

                    {/* CSL Citation Style Selector */}
                    <div className="px-2 py-1.5 rounded-lg bg-desk border border-hairline space-y-1.5">
                      <div className="flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                        <span>CSL Citation Style</span>
                        <span className="text-accent font-semibold">
                          {CSL_STYLE_OPTIONS.find((s) => s.id === cslStyle)?.label}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1" data-testid="csl-style-selector">
                        {CSL_STYLE_OPTIONS.map((opt) => {
                          const active = cslStyle === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              data-testid={`csl-style-${opt.id}`}
                              onClick={() => setCslStyle(opt.id)}
                              className={`px-2 py-0.5 rounded-md text-[11px] font-medium border transition-colors ${
                                active
                                  ? 'bg-ink text-paper border-ink'
                                  : 'bg-paper text-ink-secondary border-hairline hover:border-hairline-strong hover:text-ink'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="px-2 pt-1 text-[10px] font-mono uppercase tracking-[0.06em] text-ink-faint">
                      Publication Manuscripts
                    </div>
                    {(
                      [
                        {
                          kind: 'docx' as const,
                          label: 'Microsoft Word',
                          ext: '.docx',
                          desc: `Native headings, tables & ${cslStyle.toUpperCase()} refs`,
                          filename: `${session.id}-${cslStyle}.docx`,
                        },
                        {
                          kind: 'typst' as const,
                          label: 'Typst Publication',
                          ext: '.typ',
                          desc: `Academic Typst source + SVG figures`,
                          filename: `${session.id}-${cslStyle}.typ`,
                        },
                        {
                          kind: 'tex' as const,
                          label: 'LaTeX Manuscript',
                          ext: '.tex',
                          desc: `Publication TeX + figures & BibTeX link`,
                          filename: `${session.id}-${cslStyle}.tex`,
                        },
                        {
                          kind: 'md' as const,
                          label: 'Formatted Markdown',
                          ext: '.md',
                          desc: `CSL-formatted inline citations + refs`,
                          filename: `${session.id}-${cslStyle}.md`,
                        },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.kind}
                        type="button"
                        role="menuitem"
                        disabled={Boolean(exportingFormat)}
                        onClick={() => void handleExportFormat(item.kind, item.filename)}
                        data-testid={`export-format-${item.kind}`}
                        className="w-full text-left flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-recessed transition-colors disabled:opacity-50"
                      >
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-medium text-ink leading-snug">
                            {item.label}
                          </div>
                          <div className="text-[11px] text-ink-muted leading-snug">{item.desc}</div>
                        </div>
                        <span className="font-mono text-[11px] text-ink-secondary shrink-0 pt-0.5">
                          {item.ext}
                        </span>
                      </button>
                    ))}

                    <div className="px-2 pt-1.5 border-t border-hairline text-[10px] font-mono uppercase tracking-[0.06em] text-ink-faint">
                      References &amp; Verifiable Dossier
                    </div>
                    {(
                      [
                        {
                          kind: 'proof-html' as const,
                          label: 'Audit Proof Bundle (HTML)',
                          ext: '.html',
                          desc: 'Offline verifiable claim-to-quote dossier',
                          filename: `${session.id}-proof-bundle.html`,
                        },
                        {
                          kind: 'proof-json' as const,
                          label: 'Audit Manifest (JSON)',
                          ext: '.json',
                          desc: 'Cryptographic SHA-256 claim audit ledger',
                          filename: `${session.id}-audit.json`,
                        },
                        {
                          kind: 'bib' as const,
                          label: 'BibTeX Bibliography',
                          ext: '.bib',
                          desc: 'Typed @article/@inproceedings/@techreport',
                          filename: `${session.id}-references.bib`,
                        },
                        {
                          kind: 'ris' as const,
                          label: 'RIS Reference File',
                          ext: '.ris',
                          desc: 'Zotero / EndNote / Mendeley standard',
                          filename: `${session.id}-references.ris`,
                        },
                        {
                          kind: 'csl-json' as const,
                          label: 'CSL-JSON Bibliography',
                          ext: '.csl.json',
                          desc: 'CSL-JSON v1.0 structured citations',
                          filename: `${session.id}-references.csl.json`,
                        },
                        {
                          kind: 'csv' as const,
                          label: 'Evidence Matrix',
                          ext: '.csv',
                          desc: 'Structured extraction table',
                          filename: `${session.id}-matrix.csv`,
                        },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.kind}
                        type="button"
                        role="menuitem"
                        disabled={Boolean(exportingFormat)}
                        onClick={() => void handleExportFormat(item.kind, item.filename)}
                        data-testid={`export-format-${item.kind}`}
                        className="w-full text-left flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-recessed transition-colors disabled:opacity-50"
                      >
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-medium text-ink leading-snug">
                            {item.label}
                          </div>
                          <div className="text-[11px] text-ink-muted leading-snug">{item.desc}</div>
                        </div>
                        <span className="font-mono text-[11px] text-ink-secondary shrink-0 pt-0.5">
                          {item.ext}
                        </span>
                      </button>
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* ⋯ More Popover: Audit, Scholarly Mode, Outline, Reading Mode, Citations Dossier, Page Style */}
            <div ref={moreMenuRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowExportMenu(false);
                  setShowMoreMenu((v) => !v);
                }}
                aria-expanded={showMoreMenu}
                aria-haspopup="menu"
                aria-label="More studio actions and reading options"
                data-testid="report-more-btn"
                title="More actions, NLI Audit, Outline, Reading Mode & Page Style"
                className={`p-1.5 rounded-lg transition-colors relative ${
                  showMoreMenu
                    ? 'bg-ink text-paper'
                    : 'text-ink-secondary hover:text-ink hover:bg-recessed'
                }`}
              >
                <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
                {(nliAuditBusy || auditBusy) && (
                  <span
                    className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-signal-active animate-pulse"
                    aria-hidden="true"
                  />
                )}
              </button>

              <AnimatePresence>
                {showMoreMenu && (
                  <motion.div
                    role="menu"
                    aria-label="Report studio actions"
                    initial={COUNCIL_MOTION.popoverSpring.initial}
                    animate={COUNCIL_MOTION.popoverSpring.animate}
                    exit={COUNCIL_MOTION.popoverSpring.exit}
                    transition={COUNCIL_MOTION.popoverSpring.transition}
                    data-testid="report-more-popover"
                    className="absolute right-0 top-10 z-40 w-76 max-h-[80vh] overflow-y-auto popover-surface rounded-xl p-2 space-y-1"
                  >
                    <div className="px-2 pt-0.5 pb-1 text-[10px] font-mono uppercase tracking-[0.07em] text-ink-faint">
                      Verification &amp; Epistemics
                    </div>

                    {session.evidence.length > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setShowMoreMenu(false);
                          void handleRunFullNliAudit();
                        }}
                        disabled={nliAuditBusy || auditBusy}
                        data-testid="run-full-nli-audit-btn"
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12.5px] font-medium text-ink hover:bg-recessed transition-colors disabled:opacity-50 text-left"
                      >
                        <span className="inline-flex items-center gap-2">
                          {nliAuditBusy || auditBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-signal-done" aria-hidden="true" />
                          ) : (
                            <ShieldCheck className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
                          )}
                          <span>{nliAuditBusy || auditBusy ? 'Running NLI Audit…' : 'Run Full NLI Audit'}</span>
                        </span>
                        <span className="font-mono text-[10.5px] text-ink-muted">
                          {session.evidence.length} src
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={Boolean(session.blockTier4Sources)}
                      disabled={scholarlyToggleBusy}
                      data-testid="scholarly-mode-toggle"
                      onClick={() => void handleToggleScholarlyMode()}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12.5px] font-medium text-ink hover:bg-recessed transition-colors disabled:opacity-50 text-left"
                    >
                      <span className="inline-flex items-center gap-2">
                        <ShieldAlert
                          className={`w-3.5 h-3.5 ${
                            session.blockTier4Sources ? 'text-signal-done' : 'text-ink-muted'
                          }`}
                          aria-hidden="true"
                        />
                        <span>Block Tier-4 Scholarly Mode</span>
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded font-mono text-[10px] ${
                          session.blockTier4Sources
                            ? 'bg-done-tint text-signal-done border border-done-border'
                            : 'bg-desk text-ink-muted border border-hairline'
                        }`}
                      >
                        {session.blockTier4Sources ? 'ON' : 'OFF'}
                      </span>
                    </button>

                    <div className="my-1 border-t border-hairline" />

                    <div className="px-2 pt-0.5 pb-1 text-[10px] font-mono uppercase tracking-[0.07em] text-ink-faint">
                      View &amp; Navigation
                    </div>

                    {surfaceMode === 'document' && headings.length > 0 && (
                      <button
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={showOutline}
                        onClick={() => {
                          setShowOutline((v) => !v);
                          setShowMoreMenu(false);
                        }}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                      >
                        <span className="inline-flex items-center gap-2">
                          <ListTree className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                          <span>Document Outline</span>
                        </span>
                        <span className="font-mono text-[10.5px] text-ink-muted">
                          {showOutline ? 'Shown' : 'Hidden'}
                        </span>
                      </button>
                    )}

                    {surfaceMode === 'document' && (
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="enter-reading-mode-btn"
                        onClick={() => {
                          setShowMoreMenu(false);
                          setReadingMode(true);
                        }}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                      >
                        <span className="inline-flex items-center gap-2">
                          <BookOpenCheck className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                          <span>Reading Mode</span>
                        </span>
                        <span className="font-mono text-[10.5px] text-ink-muted">Focus</span>
                      </button>
                    )}

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setShowMoreMenu(false);
                        if (surfaceMode !== 'document') {
                          setSurfaceMode('document');
                        }
                        if (citedEvidence.length > 0) {
                          setInspectedEvidenceId(citedEvidence[0].id);
                        } else {
                          jumpToReferences();
                        }
                      }}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                    >
                      <span className="inline-flex items-center gap-2">
                        <BookOpen className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                        <span>Citations Dossier</span>
                      </span>
                      <span className="font-mono text-[10.5px] text-ink-muted tabular-nums">
                        {citedEvidence.length}
                      </span>
                    </button>

                    <div className="my-1 border-t border-hairline" />

                    {/* Collapsible Reading & Page Style inside More menu */}
                    <button
                      type="button"
                      data-testid="report-style-btn"
                      onClick={() => setShowStyleSection((v) => !v)}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-recessed transition-colors text-left"
                    >
                      <span className="inline-flex items-center gap-2">
                        <SlidersHorizontal className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                        <span>Typography &amp; Page Style</span>
                      </span>
                      <ChevronDown
                        className={`w-3.5 h-3.5 text-ink-muted transition-transform ${
                          showStyleSection ? 'rotate-180' : ''
                        }`}
                        aria-hidden="true"
                      />
                    </button>

                    {showStyleSection && (
                      <div
                        data-testid="report-style-popover"
                        className="mt-1 p-2.5 rounded-lg bg-desk border border-hairline space-y-3"
                      >
                        {onChangeTheme && (
                          <div className="space-y-1">
                            <div className="text-[10.5px] font-medium text-ink-muted">Paper Theme</div>
                            <div className="grid grid-cols-3 gap-1">
                              {COUNCIL_THEMES.map((t) => {
                                const active = theme === t.id;
                                return (
                                  <button
                                    key={t.id}
                                    type="button"
                                    onClick={() => onChangeTheme(t.id)}
                                    className={`flex items-center gap-1.5 px-2 py-1 rounded-md border text-[11px] font-medium transition-all ${
                                      active
                                        ? 'border-accent bg-accent-tint text-ink'
                                        : 'border-hairline bg-paper text-ink-secondary hover:border-hairline-strong hover:text-ink'
                                    }`}
                                  >
                                    <span
                                      className="w-3 h-3 rounded-full border border-hairline-strong shrink-0"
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

                        <div className="space-y-1">
                          <div className="text-[10.5px] font-medium text-ink-muted">Typography</div>
                          <div className="grid grid-cols-2 gap-1 p-0.5 bg-paper border border-hairline rounded-md">
                            <button
                              type="button"
                              onClick={() => setFontStyle('serif')}
                              className={`py-1 text-[11.5px] font-medium rounded transition-all font-editorial ${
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
                              className={`py-1 text-[11.5px] font-medium rounded transition-all ${
                                fontStyle === 'sans'
                                  ? 'bg-elevated text-ink shadow-xs'
                                  : 'text-ink-muted hover:text-ink'
                              }`}
                            >
                              Swiss Sans
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <div className="space-y-1">
                            <div className="text-[10.5px] font-medium text-ink-muted">Text Size</div>
                            <div className="grid grid-cols-3 gap-0.5 p-0.5 bg-paper border border-hairline rounded-md">
                              {(['compact', 'standard', 'large'] as const).map((sz) => (
                                <button
                                  key={sz}
                                  type="button"
                                  onClick={() => setTextScale(sz)}
                                  className={`py-1 text-[10.5px] font-medium rounded transition-all ${
                                    textScale === sz
                                      ? 'bg-elevated text-ink shadow-xs'
                                      : 'text-ink-muted hover:text-ink'
                                  }`}
                                >
                                  {sz === 'compact' ? 'S' : sz === 'standard' ? 'M' : 'L'}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="space-y-1">
                            <div className="text-[10.5px] font-medium text-ink-muted">Width</div>
                            <div className="grid grid-cols-3 gap-0.5 p-0.5 bg-paper border border-hairline rounded-md">
                              {(['focused', 'wide', 'full'] as const).map((w) => (
                                <button
                                  key={w}
                                  type="button"
                                  onClick={() => setWidthMeasure(w)}
                                  className={`py-1 text-[10.5px] font-medium rounded capitalize transition-all ${
                                    widthMeasure === w
                                      ? 'bg-elevated text-ink shadow-xs'
                                      : 'text-ink-muted hover:text-ink'
                                  }`}
                                >
                                  {w === 'focused' ? 'Std' : w === 'wide' ? 'Wide' : 'Full'}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <button
              type="button"
              onClick={() => onChangeLayoutSize(layoutSize === 'full' ? 'split' : 'full')}
              aria-label={layoutSize === 'full' ? 'Restore split view' : 'Expand report full width'}
              title={layoutSize === 'full' ? 'Restore split view' : 'Expand report full width'}
              className="hidden lg:inline-flex p-1.5 text-ink-secondary hover:text-ink hover:bg-recessed rounded-lg transition-colors"
            >
              {layoutSize === 'full' ? (
                <Minimize2 className="w-4 h-4" />
              ) : (
                <Maximize2 className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>
      )}

      <AnimatePresence>
        {epistemicToast && (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={COUNCIL_MOTION.springSnappy}
            role="status"
            className="print-hide shrink-0 border-b border-hairline bg-paper px-4 py-2 flex items-center justify-between gap-2 text-[12px] text-ink"
          >
            <span>{epistemicToast}</span>
            <button
              type="button"
              onClick={() => setEpistemicToast(null)}
              aria-label="Dismiss notification"
              className="text-ink-muted hover:text-ink"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {pendingRemoteUpdate && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={COUNCIL_MOTION.springSnappy}
            role="status"
            data-testid="pending-remote-update-banner"
            className="print-hide shrink-0 border-b border-warn-border bg-warn-tint px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-[12px]"
          >
            <div className="flex items-center gap-2 text-ink min-w-0">
              <AlertCircle className="w-3.5 h-3.5 text-signal-warn shrink-0" aria-hidden="true" />
              <span className="font-medium">
                New council revision (Rev {pendingRemoteUpdate.revision}) available — your unsaved draft was preserved.
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                data-testid="apply-remote-update-btn"
                onClick={handleApplyRemoteUpdate}
                className="btn-ink px-2.5 py-1 text-[11.5px] font-medium rounded-md"
              >
                Apply Update
              </button>
              <button
                type="button"
                data-testid="keep-my-draft-btn"
                onClick={handleKeepMyDraft}
                className="btn-subtle px-2.5 py-1 text-[11.5px] font-medium rounded-md"
              >
                Keep My Draft
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {session.report.truncated && (
        <div
          role="alert"
          data-testid="report-truncated-banner"
          className="print-hide shrink-0 border-b border-warn-border bg-warn-tint px-4 py-2 flex items-center gap-2 text-[12px] text-signal-warn"
        >
          <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>
            {session.report.truncationWarning ||
              'This report reached the model output limit and may be incomplete.'}
          </span>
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
                        <span
                          className={`font-medium ${
                            verifiedCitations === session.citations.length && verifiedCitations > 0
                              ? 'text-signal-done'
                              : verifiedCitations > 0
                                ? 'text-signal-warn'
                                : 'text-ink-muted'
                          }`}
                        >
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
                  revision={syncedRevision}
                  markdown={draftMarkdown}
                  evidence={session.evidence}
                  verdictMap={verdictMap}
                  citationMap={citationMap}
                  activeEvidenceId={inspectedEvidenceId}
                  fontStyle={fontStyle}
                  textScale={textScale}
                  hideToolbar={readingMode}
                  scopedDocIds={scopedDocIds}
                  onChangeMarkdown={setDraftMarkdown}
                  onInspectEvidence={(id) => setInspectedEvidenceId(id)}
                  onSaveShortcut={handleSave}
                  onRequestInsertMatrix={handleBuildMatrixMarkdownForSlash}
                  onAskChatWithExcerpt={onAskChatWithExcerpt}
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
                        const statusDisplay = getCitationStatusDisplay(verdict, true);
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
                                    <span
                                      className={`inline-flex items-center gap-1 font-mono text-[10.5px] font-medium ${statusDisplay.tone}`}
                                    >
                                      {statusDisplay.icon === 'verified' ? (
                                        <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                                      ) : statusDisplay.icon === 'partial' ? (
                                        <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                                      ) : statusDisplay.icon === 'alert' ? (
                                        <AlertCircle className="w-3 h-3" aria-hidden="true" />
                                      ) : (
                                        <Info className="w-3 h-3" aria-hidden="true" />
                                      )}
                                      <span>{statusDisplay.shortLabel}</span>
                                    </span>
                                    {(() => {
                                      const tier = getEpistemicTierDisplay(ev.epistemicTier);
                                      return tier ? (
                                        <span
                                          title={ev.epistemicTierReason || tier.label}
                                          className={`px-1.5 py-0.5 rounded border font-mono text-[9.5px] font-medium ${tier.bg}`}
                                        >
                                          {tier.label}
                                        </span>
                                      ) : null;
                                    })()}
                                    {ev.citationStance &&
                                      (ev.citationStance.supporting > 0 ||
                                        ev.citationStance.contrasting > 0) && (
                                        <span className="inline-flex items-center gap-1 font-mono text-[9.5px] tabular-nums">
                                          {ev.citationStance.supporting > 0 && (
                                            <span className="text-signal-done">
                                              +{ev.citationStance.supporting} support
                                            </span>
                                          )}
                                          {ev.citationStance.contrasting > 0 && (
                                            <span className="text-signal-error">
                                              -{ev.citationStance.contrasting} contrast
                                            </span>
                                          )}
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
              onOpenLibraryPassage={onOpenLibraryPassage}
              onInsertTableIntoManuscript={handleInsertTableIntoManuscript}
              onSessionUpdated={onSessionUpdated}
            />
          ) : surfaceMode === 'review' ? (
            <StormRoundtablePanel
              session={session}
              models={models}
              onInspectEvidence={(id) => setInspectedEvidenceId(id)}
              onApplyManuscriptPatch={handleApplyStormPatch}
              onSessionUpdated={onSessionUpdated}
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
            {showHistoryDrawer && (
              <RevisionHistoryDrawer
                councilId={session.id}
                currentMarkdown={draftMarkdown}
                onClose={() => setShowHistoryDrawer(false)}
                onRestored={(nextSession, snap) => {
                  setDraftMarkdown(snap.markdown);
                  setBaseMarkdown(snap.markdown);
                  setSyncedRevision(nextSession.report.revision);
                  setPendingRemoteUpdate(null);
                  onSessionUpdated?.(nextSession);
                  setEpistemicToast(`Restored "${snap.label}" (Rev ${snap.revision}).`);
                  setTimeout(() => setEpistemicToast(null), 3200);
                }}
              />
            )}
          </AnimatePresence>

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
                      {(() => {
                        const dossierStatus = getCitationStatusDisplay(
                          verdictMap.get(inspectedEvidence.id),
                          true,
                        );
                        return (
                          <span
                            data-testid="dossier-verdict-badge"
                            className={`inline-flex items-center gap-1 font-medium ${dossierStatus.tone}`}
                          >
                            {dossierStatus.icon === 'verified' ? (
                              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                            ) : dossierStatus.icon === 'partial' ? (
                              <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                            ) : dossierStatus.icon === 'alert' ? (
                              <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
                            ) : (
                              <Info className="w-3.5 h-3.5" aria-hidden="true" />
                            )}
                            {dossierStatus.label}
                          </span>
                        );
                      })()}
                    </div>

                    {(() => {
                      const tierDisplay = getEpistemicTierDisplay(inspectedEvidence.epistemicTier);
                      const stance = inspectedEvidence.citationStance;
                      if (
                        !tierDisplay &&
                        !inspectedEvidence.tierBlocked &&
                        !inspectedEvidence.isRetracted &&
                        !(stance && (stance.supporting > 0 || stance.contrasting > 0))
                      ) {
                        return null;
                      }
                      return (
                        <div
                          data-testid="dossier-epistemic-badges"
                          className="flex flex-wrap items-center gap-1.5"
                        >
                          {tierDisplay && (
                            <span
                              title={inspectedEvidence.epistemicTierReason || tierDisplay.label}
                              className={`inline-flex items-center px-2 py-0.5 rounded-md border font-mono text-[10.5px] font-medium ${tierDisplay.bg}`}
                            >
                              {tierDisplay.label}
                            </span>
                          )}
                          {inspectedEvidence.tierBlocked && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md border bg-error-tint border-error-border text-signal-error font-mono text-[10.5px] font-medium">
                              Blocked in Scholarly Mode
                            </span>
                          )}
                          {stance && stance.supporting > 0 && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md border bg-done-tint border-done-border text-signal-done font-mono text-[10.5px] tabular-nums">
                              +{stance.supporting} support
                            </span>
                          )}
                          {stance && stance.contrasting > 0 && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md border bg-error-tint border-error-border text-signal-error font-mono text-[10.5px] tabular-nums">
                              -{stance.contrasting} contrast
                            </span>
                          )}
                        </div>
                      );
                    })()}

                    <h3 className="font-editorial text-[18px] font-semibold text-ink leading-snug">
                      {inspectedEvidence.title}
                    </h3>

                    {inspectedEvidence.vaultDocId && onOpenLibraryPassage && (
                      <div className="pt-1">
                        <button
                          type="button"
                          data-testid="open-pdf-passage-btn"
                          onClick={() =>
                            onOpenLibraryPassage({
                              docId: inspectedEvidence.vaultDocId!,
                              page: inspectedEvidence.vaultPageNumber ?? 1,
                              bboxes: inspectedEvidence.vaultBboxes,
                              text:
                                inspectedEvidence.rawSnippet ||
                                inspectedEvidence.fullTextExcerpt ||
                                undefined,
                              title: inspectedEvidence.title,
                            })
                          }
                          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/45 text-[12px] font-medium text-ink transition-colors"
                        >
                          <BookOpen className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                          <span>
                            Open Highlighted Passage in PDF Reader
                            {inspectedEvidence.vaultPageNumber
                              ? ` · p.${inspectedEvidence.vaultPageNumber}`
                              : ''}
                          </span>
                        </button>
                      </div>
                    )}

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

                    {(() => {
                      const dossierStatus = getCitationStatusDisplay(
                        verdictMap.get(inspectedEvidence.id),
                        true,
                      );
                      const note = citationMap.get(inspectedEvidence.id)?.auditorNote;
                      if (!note && dossierStatus.isVerified) return null;
                      return (
                        <div
                          className={`rounded-xl border px-3.5 py-2.5 text-[12px] leading-relaxed ${dossierStatus.bg}`}
                        >
                          <span className="font-semibold">
                            {note ? 'Auditor review: ' : 'Audit status: '}
                          </span>
                          {note || dossierStatus.summary}
                        </div>
                      );
                    })()}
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
