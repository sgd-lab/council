import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import Placeholder from '@tiptap/extension-placeholder';
import Typography from '@tiptap/extension-typography';
import { AnimatePresence, motion } from 'motion/react';
import {
  BarChart3,
  Bold,
  BookMarked,
  Code,
  Columns2,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Loader2,
  MessageSquarePlus,
  MessageSquareQuote,
  Minus,
  Plus,
  Quote,
  Redo2,
  Rows2,
  Search,
  Superscript,
  Table2,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { BrainResearchIcon, BridgeIcon, MathFunctionIcon } from './icons';
import type { CitationCheck, CitationVerdict, CopilotActionKind, CslStyleId, EvidenceRecord } from '../council/types';
import { extractCitationOrdinal, extractSourceLabel, markdownToTiptapHtml, tiptapJsonToMarkdown, type TiptapNodeJSON } from '../council/markdownBridge';
import {
  allocateNextFootnoteId,
  allocateNextObjectLabel,
  buildScholarlyRegistry,
  composeMarkdownWithFootnotes,
  removeFootnoteFromMarkdown,
  splitFootnoteDefinitions,
  upsertFootnoteDefinitionInMarkdown,
} from '../council/scholarlyNodes';
import { councilClient, type LibraryDocument, type LibraryHit } from '../council/client';
import { detectAtCiteTrigger, rankCiteCandidates, type CiteCandidate } from '../council/liveBibliography';
import { isSafeExternalUrl } from '../council/protocol';
import { openExternalUrlInNewTab } from '../council/referenceVisibility';
import { COUNCIL_MOTION } from '../design/motion';
import { EvidenceCitationExtension, EvidenceRegistryContext } from './EvidenceCitationExtension';
import {
  CrossRefExtension,
  FootnoteRefExtension,
  ScholarlyRegistryContext,
} from './editor/ScholarlyNodesExtension';
import { StudioFootnoteTray } from './studio/StudioFootnoteTray';
import { CouncilFigureExtension, CouncilVisualExtension } from './ReportVisualExtensions';
import { ReportBlockMath, ReportCalloutBlockquote, ReportInlineMath } from './ReportMathExtension';
import { ReportHeadingExtension } from './ReportHeadingExtension';
import { InlineDiffBanner, type InlineDiffProposal } from './InlineDiffBanner';
import type { LibraryPassageFocus } from './KnowledgeVaultView';
import type { TermDriftWarning, TrackedTermWithSources } from '../council/termDriftTypes';
import { scanDraftForTermDrift } from '../council/termDriftScanner';
import {
  addIgnoredTermDriftKey,
  dispatchTermDriftWarnings,
  loadIgnoredTermDriftKeys,
  resolveWarningRangesInDoc,
  TERM_DRIFT_CHANGED_EVENT,
  TERM_DRIFT_JUMP_EVENT,
  TermDriftExtension,
  type TermDriftChangedDetail,
  type TermDriftJumpDetail,
} from './editor/TermDriftExtension';
import { TermDriftPopover } from './editor/TermDriftPopover';
import type { AlteredQuoteHit, BorrowedWordingHit, QuoteGuardSettings } from '../council/quoteGuardTypes';
import {
  addDismissedQuoteGuardKey,
  buildIncrementalScanPlan,
  computeQuoteGuardDismissKey,
  dispatchQuoteGuardHits,
  IncrementalQuoteGuardCache,
  loadDismissedQuoteGuardKeys,
  loadQuoteGuardSettings,
  mergeIncrementalScanResults,
  publishQuoteGuardResult,
  QUOTE_GUARD_FORCE_SCAN_EVENT,
  QUOTE_GUARD_JUMP_EVENT,
  QUOTE_GUARD_SETTINGS_EVENT,
  QuoteGuardExtension,
  resolveAlteredQuoteRangesInDoc,
  resolveBorrowedWordingRangesInDoc,
  type QuoteGuardForceScanDetail,
  type QuoteGuardJumpEventDetail,
  type QuoteGuardSettingsEventDetail,
} from './editor/QuoteGuardExtension';
import { QuoteGuardPopover, type QuoteGuardPopoverTarget } from './editor/QuoteGuardPopover';
import {
  COHERENCE_JUMP_EVENT,
  consumePendingCoherenceJump,
  type CoherenceJumpTarget,
} from './coherence/coherenceJumpBus';
import {
  WRITING_RECORD_ORIGIN_META,
  WritingRecordExtension,
} from './editor/WritingRecordExtension';

export type ReportExcerptActionMode = 'ask' | 'explain' | 'verify' | 'simplify' | 'challenge';

export interface ReportExcerptPayload {
  text: string;
  sectionHeading?: string;
  mode: ReportExcerptActionMode;
}

interface RichReportEditorProps {
  sessionId: string;
  revision: number;
  markdown: string;
  evidence: EvidenceRecord[];
  cslStyle?: CslStyleId;
  libraryDocuments?: LibraryDocument[];
  onLinkLibraryDoc?: (docId: string) => Promise<EvidenceRecord | null>;
  verdictMap: Map<string, CitationVerdict>;
  citationMap: Map<string, CitationCheck>;
  activeEvidenceId: string | null;
  fontStyle: 'serif' | 'sans';
  textScale: 'compact' | 'standard' | 'large';
  hideToolbar?: boolean;
  pinnedFormatBar?: boolean;
  hideInlineCitations?: boolean;
  scopedDocIds?: string[];
  onChangeMarkdown: (nextMarkdown: string) => void;
  onInspectEvidence: (evId: string) => void;
  onOpenLibraryPassage?: (focus: LibraryPassageFocus) => void;
  onSaveShortcut: () => void;
  onRequestInsertMatrix?: () => string | null;
  onAskChatWithExcerpt?: (payload: ReportExcerptPayload) => void;
  editorContainerRef?: React.RefObject<HTMLDivElement | null>;
}

type IconComp = ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
type SlashCommandId = 'cite' | 'footnote' | 'table-caption' | 'figure-caption' | 'matrix' | 'figure' | 'equation' | 'callout';

interface EvidenceEntry {
  ev: EvidenceRecord;
  num: number | string;
  label: string;
  pickerHay: string;
  slashHay: string;
}

const REPORT_CHAT_QUICK_ACTIONS: ReadonlyArray<{ mode: Exclude<ReportExcerptActionMode, 'ask'>; label: string }> = [
  { mode: 'explain', label: 'Explain' },
  { mode: 'verify', label: 'Verify' },
  { mode: 'simplify', label: 'Simplify' },
  { mode: 'challenge', label: 'Challenge' },
];

const COPILOT_ACTIONS: ReadonlyArray<{ id: CopilotActionKind; label: string }> = [
  { id: 'verify_claim', label: 'Verify' },
  { id: 'find_citations', label: 'Cite' },
  { id: 'tighten', label: 'Tighten' },
  { id: 'academic_tone', label: 'Academic' },
  { id: 'check_units_scope', label: 'Units' },
  { id: 'counter_argument', label: 'Counter-Evidence' },
];

const SLASH_COMMANDS: ReadonlyArray<{ id: SlashCommandId; command: string; label: string; desc: string; Icon: IconComp }> = [
  { id: 'cite', command: '/cite', label: 'Cite Source', desc: 'Fuzzy search session evidence, DOI, or Global Library', Icon: BookMarked },
  { id: 'footnote', command: '/footnote', label: 'Insert Footnote', desc: 'Insert superscript footnote synced to bottom footnote tray', Icon: Superscript },
  { id: 'table-caption', command: '/table-caption', label: 'Captioned Table', desc: 'Insert table with auto-numbered caption anchor {#tbl:...}', Icon: Table2 },
  { id: 'figure-caption', command: '/figure-caption', label: 'Captioned Figure', desc: 'Insert figure block with auto-numbered caption anchor {#fig:...}', Icon: BarChart3 },
  { id: 'matrix', command: '/matrix', label: 'Extraction Matrix', desc: 'Insert structured Extraction Matrix table', Icon: Table2 },
  { id: 'figure', command: '/figure', label: 'Data-Bound Figure', desc: 'Insert ECharts publication chart template', Icon: BarChart3 },
  { id: 'equation', command: '/equation', label: 'KaTeX Equation', desc: 'Insert display mathematical formula block', Icon: MathFunctionIcon },
  { id: 'callout', command: '/callout', label: 'Archival Callout', desc: 'Insert editorial note or methodological callout', Icon: MessageSquareQuote },
];

const TOOLBAR_GROUPS: ReadonlyArray<ReadonlyArray<{
  label: string;
  Icon: IconComp;
  isActive: (ed: Editor) => boolean;
  isDisabled?: (ed: Editor) => boolean;
  run: (ed: Editor) => void;
}>> = [
  [
    { label: 'Title (H1)', Icon: Heading1, isActive: (e) => e.isFocused && e.isActive('heading', { level: 1 }), run: (e) => e.chain().focus().toggleHeading({ level: 1 }).run() },
    { label: 'Section Heading (H2)', Icon: Heading2, isActive: (e) => e.isFocused && e.isActive('heading', { level: 2 }), run: (e) => e.chain().focus().toggleHeading({ level: 2 }).run() },
    { label: 'Subheading (H3)', Icon: Heading3, isActive: (e) => e.isFocused && e.isActive('heading', { level: 3 }), run: (e) => e.chain().focus().toggleHeading({ level: 3 }).run() },
  ],
  [
    { label: 'Bold', Icon: Bold, isActive: (e) => e.isFocused && e.isActive('bold'), run: (e) => e.chain().focus().toggleBold().run() },
    { label: 'Italic', Icon: Italic, isActive: (e) => e.isFocused && e.isActive('italic'), run: (e) => e.chain().focus().toggleItalic().run() },
    { label: 'Inline code', Icon: Code, isActive: (e) => e.isFocused && e.isActive('code'), run: (e) => e.chain().focus().toggleCode().run() },
  ],
  [
    { label: 'Bullet list', Icon: List, isActive: (e) => e.isFocused && e.isActive('bulletList'), run: (e) => e.chain().focus().toggleBulletList().run() },
    { label: 'Numbered list', Icon: ListOrdered, isActive: (e) => e.isFocused && e.isActive('orderedList'), run: (e) => e.chain().focus().toggleOrderedList().run() },
    { label: 'Pull quote', Icon: Quote, isActive: (e) => e.isFocused && e.isActive('blockquote'), run: (e) => e.chain().focus().toggleBlockquote().run() },
    { label: 'Insert table', Icon: Table2, isActive: (e) => e.isFocused && e.isActive('table'), run: (e) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
    { label: 'Insert equation', Icon: MathFunctionIcon, isActive: (e) => e.isFocused && e.isActive('reportBlockMath'), run: (e) => e.chain().focus().insertContent({ type: 'reportBlockMath', attrs: { latex: 'E = mc^2' } }).run() },
  ],
  [
    { label: 'Undo', Icon: Undo2, isActive: () => false, isDisabled: (e) => !e.can().undo(), run: (e) => e.chain().focus().undo().run() },
    { label: 'Redo', Icon: Redo2, isActive: () => false, isDisabled: (e) => !e.can().redo(), run: (e) => e.chain().focus().redo().run() },
  ],
];

const TABLE_ACTIONS: ReadonlyArray<{
  key: string;
  label: string;
  PrimaryIcon?: IconComp;
  SubIcon: IconComp;
  danger?: boolean;
  run: (ed: Editor) => void;
}> = [
  { key: 'add-row', label: 'Row', PrimaryIcon: Rows2, SubIcon: Plus, run: (e) => e.chain().focus().addRowAfter().run() },
  { key: 'del-row', label: 'Row', SubIcon: Minus, run: (e) => e.chain().focus().deleteRow().run() },
  { key: 'add-col', label: 'Col', PrimaryIcon: Columns2, SubIcon: Plus, run: (e) => e.chain().focus().addColumnAfter().run() },
  { key: 'del-col', label: 'Col', SubIcon: Minus, run: (e) => e.chain().focus().deleteColumn().run() },
  { key: 'del-tbl', label: 'Delete Table', SubIcon: Trash2, danger: true, run: (e) => e.chain().focus().deleteTable().run() },
];

const BUBBLE_FORMAT_BTNS: ReadonlyArray<{
  label: string;
  Icon: IconComp;
  isActive: (ed: Editor) => boolean;
  run: (ed: Editor, openLink: () => void) => void;
}> = [
  { label: 'Bold', Icon: Bold, isActive: (e) => e.isActive('bold'), run: (e) => e.chain().focus().toggleBold().run() },
  { label: 'Italic', Icon: Italic, isActive: (e) => e.isActive('italic'), run: (e) => e.chain().focus().toggleItalic().run() },
  { label: 'Inline code', Icon: Code, isActive: (e) => e.isActive('code'), run: (e) => e.chain().focus().toggleCode().run() },
  { label: 'Heading 2', Icon: Heading2, isActive: (e) => e.isActive('heading', { level: 2 }), run: (e) => e.chain().focus().toggleHeading({ level: 2 }).run() },
  { label: 'Quote', Icon: Quote, isActive: (e) => e.isActive('blockquote'), run: (e) => e.chain().focus().toggleBlockquote().run() },
  { label: 'Add link', Icon: BridgeIcon, isActive: (e) => e.isActive('link'), run: (_e, openLink) => openLink() },
];

const PROSE_SCALE_CLASSES: Record<'compact' | 'standard' | 'large', string> = {
  compact: 'text-[14.5px] leading-[1.68]',
  standard: 'text-[15.5px] leading-[1.76]',
  large: 'text-[17px] leading-[1.82]',
};

const HIDDEN_BUBBLE_NODES = ['codeBlock', 'evidenceCitation', 'footnoteRef', 'crossRef', 'reportBlockMath', 'reportInlineMath', 'councilVisual', 'councilFigure'] as const;

function findNearestPrecedingHeading(
  doc: { nodesBetween: (from: number, to: number, f: (node: { type: { name: string }; attrs?: Record<string, unknown>; textContent: string }) => boolean | void) => void },
  pos: number,
): string | undefined {
  let heading: string | undefined;
  doc.nodesBetween(0, Math.max(0, pos), (node) => {
    if (node.type.name === 'heading') {
      const level = Number(node.attrs?.level ?? 0);
      if (level >= 1 && level <= 3) {
        const text = node.textContent.trim();
        if (text) heading = text;
      }
    }
    return true;
  });
  return heading;
}

const IconBtn = memo(function IconBtn({
  variant, active, disabled, onClick, label, children,
}: {
  variant: 'toolbar' | 'bubble';
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  label: string;
  children: ReactNode;
}) {
  const cls =
    variant === 'toolbar'
      ? `p-1.5 rounded-md transition-colors disabled:opacity-35 ${active ? 'bg-ink text-paper' : 'text-ink-secondary hover:text-ink hover:bg-recessed'}`
      : `p-1.5 rounded-lg transition-colors ${active ? 'bg-paper text-ink' : 'text-paper/80 hover:text-paper hover:bg-paper/15'}`;
  return (
    <button
      type="button"
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={variant === 'toolbar' ? active : undefined}
      className={cls}
    >
      {children}
    </button>
  );
});

const CiteSourceRow = memo(function CiteSourceRow({ entry, onSelect }: { entry: EvidenceEntry; onSelect: (evId: string) => void }) {
  return (
    <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => onSelect(entry.ev.id)} className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-recessed transition-colors flex items-start gap-2.5">
      <span className="font-mono text-[10.5px] tabular-nums px-1.5 py-0.5 rounded bg-desk border border-hairline text-ink shrink-0 mt-0.5">{entry.num}</span>
      <div className="min-w-0 flex-1">
        <div className="text-[12px] font-medium text-ink line-clamp-1">{entry.ev.title}</div>
        <div className="text-[11px] text-ink-muted truncate">{entry.label} · {entry.ev.provider}</div>
      </div>
    </button>
  );
});

const SlashEvidenceRow = memo(function SlashEvidenceRow({ entry, onSelect }: { entry: EvidenceEntry; onSelect: (evId: string) => void }) {
  return (
    <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => onSelect(entry.ev.id)} className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-recessed flex items-start gap-2">
      <span className="font-mono text-[10px] px-1 py-0.5 rounded bg-desk border border-hairline text-ink shrink-0">{entry.num}</span>
      <div className="min-w-0">
        <div className="text-[11.5px] font-medium text-ink line-clamp-1">{entry.ev.title}</div>
        <div className="text-[10.5px] text-ink-muted truncate">{entry.ev.doi ? `doi:${entry.ev.doi}` : entry.ev.provider}</div>
      </div>
    </button>
  );
});

const SlashLibraryHitRow = memo(function SlashLibraryHitRow({ hit, onSelect }: { hit: LibraryHit; onSelect: (hit: LibraryHit) => void }) {
  const pageTag = hit.pageNumber ?? hit.page;
  return (
    <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => onSelect(hit)} className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-recessed space-y-0.5">
      <div className="text-[11.5px] font-medium text-ink truncate">
        {hit.docTitle || hit.docId}{pageTag ? ` · p.${pageTag}` : ''}
      </div>
      <div className="text-[10.5px] text-ink-muted line-clamp-2">{hit.text}</div>
    </button>
  );
});

export const RichReportEditor = memo(function RichReportEditor({
  sessionId, revision, markdown, evidence, cslStyle = 'apa', libraryDocuments, onLinkLibraryDoc, verdictMap, citationMap, activeEvidenceId,
  fontStyle, textScale, hideToolbar = false, pinnedFormatBar = false, hideInlineCitations = false, scopedDocIds, onChangeMarkdown,
  onInspectEvidence, onOpenLibraryPassage, onSaveShortcut, onRequestInsertMatrix, onAskChatWithExcerpt, editorContainerRef,
}: RichReportEditorProps) {
  const [showCitePicker, setShowCitePicker] = useState(false);
  const [citePickerQuery, setCitePickerQuery] = useState('');
  const [citePopoverPos, setCitePopoverPos] = useState<{ left: number; top: number; width: number; flipAbove: boolean } | null>(null);
  const [cachedLibraryDocs, setCachedLibraryDocs] = useState<LibraryDocument[]>([]);
  const [linkingCandidateKey, setLinkingCandidateKey] = useState<string | null>(null);
  const [atCiteError, setAtCiteError] = useState<string | null>(null);
  const [atCiteMenu, setAtCiteMenu] = useState<{
    open: boolean; top: number; left: number; query: string; rangeFrom: number; rangeTo: number; selectedIndex: number;
  }>({ open: false, top: 0, left: 0, query: '', rangeFrom: 0, rangeTo: 0, selectedIndex: 0 });
  const [bubbleState, setBubbleState] = useState<{
    visible: boolean; top: number; left: number; flipBelow: boolean; from: number; to: number; selectedText: string; sectionHeading?: string;
  }>({ visible: false, top: 0, left: 0, flipBelow: false, from: 0, to: 0, selectedText: '' });
  const [showLinkInput, setShowLinkInput] = useState(false);
  const [linkDraft, setLinkDraft] = useState('');

  const [copilotBusyAction, setCopilotBusyAction] = useState<CopilotActionKind | null>(null);
  const [copilotError, setCopilotError] = useState<string | null>(null);
  const [copilotDiff, setCopilotDiff] = useState<{ proposal: InlineDiffProposal; from: number; to: number } | null>(null);

  const [slashMenu, setSlashMenu] = useState<{
    open: boolean; top: number; left: number; query: string; rangeFrom: number; rangeTo: number; selectedIndex: number; mode: 'commands' | 'cite';
  }>({ open: false, top: 0, left: 0, query: '', rangeFrom: 0, rangeTo: 0, selectedIndex: 0, mode: 'commands' });
  const [citeSearch, setCiteSearch] = useState('');
  const [libraryHits, setLibraryHits] = useState<LibraryHit[]>([]);
  const [searchingLibrary, setSearchingLibrary] = useState(false);

  const resolvedLibraryDocs = libraryDocuments ?? cachedLibraryDocs;
  const atCiteCandidates = useMemo(
    () => rankCiteCandidates(atCiteMenu.query, evidence, resolvedLibraryDocs, cslStyle, 14),
    [atCiteMenu.query, evidence, resolvedLibraryDocs, cslStyle],
  );
  const toolbarCiteCandidates = useMemo(
    () => rankCiteCandidates(citePickerQuery, evidence, resolvedLibraryDocs, cslStyle, 24),
    [citePickerQuery, evidence, resolvedLibraryDocs, cslStyle],
  );
  const atCiteMenuRef = useRef(atCiteMenu);
  atCiteMenuRef.current = atCiteMenu;
  const atCiteCandidatesRef = useRef(atCiteCandidates);
  atCiteCandidatesRef.current = atCiteCandidates;
  const selectAtCiteCandidateRef = useRef<(candidate: CiteCandidate) => void>(() => {});
  const slashMenuRef = useRef(slashMenu);
  slashMenuRef.current = slashMenu;
  const filteredSlashCommandsRef = useRef<typeof SLASH_COMMANDS>(SLASH_COMMANDS);
  const executeSlashCommandRef = useRef<(cmdId: SlashCommandId) => void>(() => {});

  useEffect(() => {
    if (libraryDocuments !== undefined) return;
    if (!atCiteMenu.open && !showCitePicker) return;
    const controller = new AbortController();
    councilClient
      .getLibrary()
      .then((snap) => {
        if (!controller.signal.aborted && Array.isArray(snap?.documents)) {
          setCachedLibraryDocs(snap.documents);
        }
      })
      .catch(() => {
        // Non-fatal: session evidence remains searchable
      });
    return () => controller.abort();
  }, [libraryDocuments, atCiteMenu.open, showCitePicker]);

  // Feature 3: Same Word, Different Meaning — tracked terms + live drift popover state
  const [trackedTerms, setTrackedTerms] = useState<TrackedTermWithSources[]>([]);
  const [ignoredDriftKeys, setIgnoredDriftKeys] = useState<string[]>(() =>
    loadIgnoredTermDriftKeys(sessionId),
  );
  const [activeDriftPopover, setActiveDriftPopover] = useState<{
    warning: TermDriftWarning;
    anchorRect: DOMRect;
    pinned: boolean;
  } | null>(null);
  const driftHoverCloseTimerRef = useRef<number | null>(null);
  const driftScanTimerRef = useRef<number | null>(null);
  const driftWarningsRef = useRef<TermDriftWarning[]>([]);

  // Feature 5: Quote & Borrowed-Wording Guard — zero-LLM live scanner + inline diff popover
  const [quoteGuardSettings, setQuoteGuardSettings] = useState<QuoteGuardSettings>(() =>
    loadQuoteGuardSettings(),
  );
  const [dismissedQuoteGuardKeys, setDismissedQuoteGuardKeys] = useState<string[]>(() =>
    loadDismissedQuoteGuardKeys(sessionId),
  );
  const [activeQuoteGuardPopover, setActiveQuoteGuardPopover] =
    useState<QuoteGuardPopoverTarget | null>(null);
  const [quoteGuardForceTick, setQuoteGuardForceTick] = useState(0);
  const quoteGuardScanTimerRef = useRef<number | null>(null);
  const quoteGuardAbortRef = useRef<AbortController | null>(null);
  const quoteGuardCacheRef = useRef<IncrementalQuoteGuardCache>(new IncrementalQuoteGuardCache());
  const quoteGuardHitsRef = useRef<{
    alteredQuotes: AlteredQuoteHit[];
    borrowedSpans: BorrowedWordingHit[];
  }>({ alteredQuotes: [], borrowedSpans: [] });
  const quoteGuardFirstScanForSessionRef = useRef<string | null>(null);

  const initialSplit = useMemo(() => splitFootnoteDefinitions(markdown), [markdown]);
  const scholarlyRegistry = useMemo(() => buildScholarlyRegistry(markdown), [markdown]);
  const footnoteDefsRef = useRef<Map<string, string>>(initialSplit.definitions);
  footnoteDefsRef.current = initialSplit.definitions;
  const markdownRef = useRef<string>(markdown);
  markdownRef.current = markdown;

  const [activeFootnoteId, setActiveFootnoteId] = useState<string | null>(null);
  const [footnoteFocusSeq, setFootnoteFocusSeq] = useState(0);
  const [showXrefPopover, setShowXrefPopover] = useState(false);
  const xrefPopoverRef = useRef<HTMLDivElement>(null);

  const lastEmittedMarkdownRef = useRef<string>(markdown);
  const lastEmittedBodyRef = useRef<string>(initialSplit.bodyMarkdown);
  const baselineSerializedRef = useRef<string | null>(null);
  const lastSyncKeyRef = useRef<string>(`${sessionId}:${revision}`);
  const pendingEmitTimerRef = useRef<number | null>(null);
  const pendingEditorRef = useRef<Editor | null>(null);
  const onChangeRef = useRef(onChangeMarkdown);
  const onSaveRef = useRef(onSaveShortcut);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const citeBtnRef = useRef<HTMLButtonElement>(null);
  const citePopoverRef = useRef<HTMLDivElement>(null);
  const citeFilterInputRef = useRef<HTMLInputElement>(null);
  const slashRangeRef = useRef({ from: 0, to: 0 });
  const copilotSeqRef = useRef(0);
  useEffect(() => {
    copilotSeqRef.current += 1;
    setCopilotBusyAction(null);
    setCopilotDiff(null);
    setCopilotError(null);
    setShowXrefPopover(false);
    return () => {
      copilotSeqRef.current += 1;
    };
  }, [sessionId]);
  slashRangeRef.current = { from: slashMenu.rangeFrom, to: slashMenu.rangeTo };
  onChangeRef.current = onChangeMarkdown;
  onSaveRef.current = onSaveShortcut;

  useEffect(() => {
    if (!showXrefPopover) return;
    const onDown = (e: MouseEvent) => {
      if (xrefPopoverRef.current && !xrefPopoverRef.current.contains(e.target as Node)) {
        setShowXrefPopover(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowXrefPopover(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [showXrefPopover]);

  const flushPendingMarkdownEmit = useCallback((ed?: Editor | null) => {
    if (pendingEmitTimerRef.current !== null) {
      window.clearTimeout(pendingEmitTimerRef.current);
      pendingEmitTimerRef.current = null;
    }
    const target = ed ?? pendingEditorRef.current;
    pendingEditorRef.current = null;
    if (!target || target.isDestroyed) return;
    const serializedBody = tiptapJsonToMarkdown(target.getJSON() as TiptapNodeJSON);
    if (serializedBody !== baselineSerializedRef.current) {
      baselineSerializedRef.current = null;
      const fullMarkdown = composeMarkdownWithFootnotes(serializedBody, footnoteDefsRef.current);
      lastEmittedBodyRef.current = serializedBody;
      if (fullMarkdown !== lastEmittedMarkdownRef.current) {
        lastEmittedMarkdownRef.current = fullMarkdown;
        onChangeRef.current(fullMarkdown);
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      flushPendingMarkdownEmit();
    };
  }, [flushPendingMarkdownEmit]);

  const evidenceMap = useMemo(() => new Map(evidence.map((e) => [e.id, e])), [evidence]);

  const evidenceIndex = useMemo<EvidenceEntry[]>(
    () => evidence.map((ev) => {
      const num = extractCitationOrdinal(ev.id);
      const label = extractSourceLabel(ev.url, ev.title, ev.provider);
      const titleL = ev.title.toLowerCase();
      const idL = ev.id.toLowerCase();
      const doiL = ev.doi?.toLowerCase() ?? '';
      return {
        ev,
        num,
        label,
        pickerHay: `${titleL}\n${ev.url.toLowerCase()}\n${ev.provider.toLowerCase()}\n${idL}\n${String(num).toLowerCase()}\n${doiL}`,
        slashHay: `${titleL}\n${idL}\n${doiL}\n${(ev.authors ?? []).join(' ').toLowerCase()}`,
      };
    }),
    [evidence],
  );

  // Lazy-init TipTap HTML once on mount: strip bottom footnote definitions so they live cleanly in StudioFootnoteTray.
  const [initialContent] = useState(() => markdownToTiptapHtml(splitFootnoteDefinitions(markdown).bodyMarkdown));

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        heading: false,
        blockquote: false,
        code: { HTMLAttributes: { spellcheck: 'false' } },
        codeBlock: { HTMLAttributes: { spellcheck: 'false' } },
        link: { openOnClick: false, HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' } },
      }),
      ReportHeadingExtension.configure({ levels: [1, 2, 3, 4, 5, 6] }),
      ReportCalloutBlockquote,
      ReportBlockMath,
      ReportInlineMath,
      TableKit.configure({ table: { resizable: false } }),
      Placeholder.configure({ placeholder: 'Click anywhere to begin writing, or type / for commands…' }),
      Typography,
      EvidenceCitationExtension,
      FootnoteRefExtension,
      CrossRefExtension,
      CouncilVisualExtension,
      CouncilFigureExtension,
      TermDriftExtension.configure({
        onSelectWarning: (warning, anchorRect) => {
          if (driftHoverCloseTimerRef.current !== null) {
            window.clearTimeout(driftHoverCloseTimerRef.current);
            driftHoverCloseTimerRef.current = null;
          }
          setActiveDriftPopover({ warning, anchorRect, pinned: true });
        },
        onHoverWarning: (warning, anchorRect) => {
          if (driftHoverCloseTimerRef.current !== null) {
            window.clearTimeout(driftHoverCloseTimerRef.current);
            driftHoverCloseTimerRef.current = null;
          }
          setActiveDriftPopover((prev) => {
            if (prev?.pinned && prev.warning.id !== warning.id) return prev;
            return { warning, anchorRect, pinned: prev?.pinned ?? false };
          });
        },
      }),
      QuoteGuardExtension.configure({
        onSelectAlteredQuote: (hit, anchorRect) => {
          setActiveDriftPopover(null);
          setActiveQuoteGuardPopover({ kind: 'altered', hit, anchorRect });
        },
        onSelectBorrowedWording: (hit, anchorRect) => {
          setActiveDriftPopover(null);
          setActiveQuoteGuardPopover({ kind: 'borrowed', hit, anchorRect });
        },
      }),
      WritingRecordExtension.configure({
        sessionId,
      }),
    ],
    [],
  );

  const editor = useEditor({
    extensions,
    content: initialContent,
    editorProps: {
      attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Formatted research report editor', spellcheck: 'true' },
      handleClick: (_view, _pos, event) => {
        const target = event.target as HTMLElement | null;
        const anchor = target?.closest('a[href]') as HTMLAnchorElement | null;
        if (!anchor) return false;
        const href = anchor.getAttribute('href') ?? '';
        if (!href || !isSafeExternalUrl(href)) return false;
        event.preventDefault();
        event.stopPropagation();
        return openExternalUrlInNewTab(href);
      },
      handleKeyDown: (_view, event) => {
        if (atCiteMenuRef.current.open) {
          const items = atCiteCandidatesRef.current;
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            event.stopPropagation();
            setAtCiteMenu((prev) => ({
              ...prev,
              selectedIndex: items.length > 0 ? (prev.selectedIndex + 1) % items.length : 0,
            }));
            return true;
          }
          if (event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            setAtCiteMenu((prev) => ({
              ...prev,
              selectedIndex: items.length > 0 ? (prev.selectedIndex - 1 + items.length) % items.length : 0,
            }));
            return true;
          }
          if (event.key === 'Enter' || event.key === 'Tab') {
            const chosen = items[atCiteMenuRef.current.selectedIndex] ?? items[0];
            if (chosen) {
              event.preventDefault();
              event.stopPropagation();
              selectAtCiteCandidateRef.current(chosen);
              return true;
            }
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setAtCiteMenu((prev) => ({ ...prev, open: false }));
            setAtCiteError(null);
            return true;
          }
        }
        if (slashMenuRef.current.open && slashMenuRef.current.mode === 'commands') {
          const cmds = filteredSlashCommandsRef.current;
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            event.stopPropagation();
            setSlashMenu((prev) => ({
              ...prev,
              selectedIndex: cmds.length > 0 ? (prev.selectedIndex + 1) % cmds.length : 0,
            }));
            return true;
          }
          if (event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            setSlashMenu((prev) => ({
              ...prev,
              selectedIndex: cmds.length > 0 ? (prev.selectedIndex - 1 + cmds.length) % cmds.length : 0,
            }));
            return true;
          }
          if (event.key === 'Enter' || event.key === 'Tab') {
            const chosen = cmds[slashMenuRef.current.selectedIndex] ?? cmds[0];
            if (chosen) {
              event.preventDefault();
              event.stopPropagation();
              executeSlashCommandRef.current(chosen.id);
              return true;
            }
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setSlashMenu((prev) => ({ ...prev, open: false, mode: 'commands' }));
            return true;
          }
        } else if (event.key === 'Escape' && slashMenuRef.current.open) {
          event.preventDefault();
          event.stopPropagation();
          setSlashMenu((prev) => ({ ...prev, open: false, mode: 'commands' }));
          return true;
        }
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
          event.preventDefault();
          flushPendingMarkdownEmit();
          onSaveRef.current();
          return true;
        }
        return false;
      },
    },
    onCreate: ({ editor: ed }) => {
      baselineSerializedRef.current = tiptapJsonToMarkdown(ed.getJSON() as TiptapNodeJSON);
    },
    onUpdate: ({ editor: ed }) => {
      pendingEditorRef.current = ed;
      if (pendingEmitTimerRef.current !== null) {
        window.clearTimeout(pendingEmitTimerRef.current);
      }
      pendingEmitTimerRef.current = window.setTimeout(() => {
        flushPendingMarkdownEmit(ed);
      }, 150);

      const { from, empty } = ed.state.selection;
      if (empty && !ed.isActive('codeBlock')) {
        const $pos = ed.state.doc.resolve(from);
        const textBefore = $pos.parent.textBetween(0, $pos.parentOffset, undefined, '\ufffc');
        const atMatch = detectAtCiteTrigger(textBefore);
        if (atMatch) {
          const coords = ed.view.coordsAtPos(from);
          setAtCiteError(null);
          setAtCiteMenu({
            open: true,
            top: Math.min(window.innerHeight - 310, coords.bottom + 6),
            left: Math.max(16, Math.min(window.innerWidth - 364, coords.left)),
            query: atMatch.query,
            rangeFrom: from - atMatch.tokenLength,
            rangeTo: from,
            selectedIndex: 0,
          });
          setSlashMenu((prev) => (prev.open ? { ...prev, open: false, mode: 'commands' } : prev));
          return;
        }
        const match = textBefore.match(/(?:^|\s)(\/[a-zA-Z0-9_-]*)$/);
        if (match) {
          const token = match[1];
          const coords = ed.view.coordsAtPos(from);
          setAtCiteMenu((prev) => (prev.open ? { ...prev, open: false } : prev));
          const menuHeight = 300;
          const menuWidth = 316;
          const clampedTop = Math.max(
            12,
            Math.min(window.innerHeight - menuHeight - 12, coords.bottom + 6),
          );
          const clampedLeft = Math.max(
            12,
            Math.min(window.innerWidth - menuWidth - 12, coords.left),
          );
          setSlashMenu((prev) => ({
            open: true,
            top: clampedTop,
            left: clampedLeft,
            query: token.slice(1).toLowerCase(),
            rangeFrom: from - token.length,
            rangeTo: from,
            selectedIndex: 0,
            mode: prev.mode === 'cite' && token.toLowerCase().startsWith('/cite') ? 'cite' : 'commands',
          }));
          return;
        }
      }
      setAtCiteMenu((prev) => (prev.open ? { ...prev, open: false } : prev));
      setSlashMenu((prev) => (prev.open ? { ...prev, open: false, mode: 'commands' } : prev));
    },
    onSelectionUpdate: ({ editor: ed }) => {
      const { from, to, empty } = ed.state.selection;
      const selectedText = empty ? '' : ed.state.doc.textBetween(from, to, ' ').trim();
      if (empty || !selectedText || HIDDEN_BUBBLE_NODES.some((n) => ed.isActive(n))) {
        setBubbleState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        setShowLinkInput(false);
        return;
      }
      const domSel = window.getSelection();
      if (!domSel || domSel.rangeCount === 0) return;
      const rect = domSel.getRangeAt(0).getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      const paneEl =
        (ed.view.dom.closest('[data-testid="report-studio-view"]') as HTMLElement | null) ??
        ed.view.dom.parentElement;
      const paneRect = paneEl?.getBoundingClientRect();
      const boundsLeft = paneRect ? Math.max(12, paneRect.left + 12) : 12;
      const boundsRight = paneRect ? Math.min(window.innerWidth - 12, paneRect.right - 12) : window.innerWidth - 12;
      const boundsTop = paneRect ? Math.max(52, paneRect.top + 12) : 52;
      const availableWidth = Math.max(240, boundsRight - boundsLeft);
      const barHalf = Math.min(265, availableWidth / 2);
      const flipBelow = rect.top - boundsTop < 135;
      const rawCenter = rect.left + rect.width / 2;
      const minCenter = boundsLeft + barHalf;
      const maxCenter = Math.max(minCenter, boundsRight - barHalf);
      setBubbleState({
        visible: true,
        top: flipBelow ? Math.min(window.innerHeight - 108, rect.bottom + 12) : Math.max(boundsTop, rect.top - 12),
        left: Math.min(maxCenter, Math.max(minCenter, rawCenter)),
        flipBelow,
        from,
        to,
        selectedText,
        sectionHeading: findNearestPrecedingHeading(ed.state.doc, from),
      });
    },
    onBlur: ({ editor: ed, event }) => {
      flushPendingMarkdownEmit(ed);
      if ((event.relatedTarget as HTMLElement | null)?.closest('[data-bubble-toolbar="true"], [data-slash-menu="true"], [data-at-cite-menu="true"]')) return;
      setBubbleState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      setSlashMenu((prev) => (prev.open ? { ...prev, open: false, mode: 'commands' } : prev));
      setAtCiteMenu((prev) => (prev.open ? { ...prev, open: false } : prev));
    },
  });

  useEffect(() => {
    if (!editor) return;
    const wrExt = editor.extensionManager.extensions.find((ext) => ext.name === 'writingRecord');
    if (wrExt && wrExt.options) {
      (wrExt.options as { sessionId: string }).sessionId = sessionId;
    }
    const nextSyncKey = `${sessionId}:${revision}`;
    if (nextSyncKey !== lastSyncKeyRef.current || markdown !== lastEmittedMarkdownRef.current) {
      const splitNext = splitFootnoteDefinitions(markdown);
      footnoteDefsRef.current = splitNext.definitions;
      const bodyChanged =
        nextSyncKey !== lastSyncKeyRef.current || splitNext.bodyMarkdown !== lastEmittedBodyRef.current;
      lastSyncKeyRef.current = nextSyncKey;
      lastEmittedMarkdownRef.current = markdown;
      if (bodyChanged) {
        if (pendingEmitTimerRef.current !== null) {
          window.clearTimeout(pendingEmitTimerRef.current);
          pendingEmitTimerRef.current = null;
        }
        pendingEditorRef.current = null;
        lastEmittedBodyRef.current = splitNext.bodyMarkdown;
        editor.commands.setContent(markdownToTiptapHtml(splitNext.bodyMarkdown), { emitUpdate: false });
        baselineSerializedRef.current = tiptapJsonToMarkdown(editor.getJSON() as TiptapNodeJSON);
      }
    }
  }, [editor, sessionId, revision, markdown]);

  // Fetch tracked terms for this session and refresh whenever TermDriftPanel mutates them
  useEffect(() => {
    setIgnoredDriftKeys(loadIgnoredTermDriftKeys(sessionId));
    setActiveDriftPopover(null);
    let cancelled = false;
    let activeController: AbortController | null = null;

    const loadTerms = () => {
      activeController?.abort();
      const ctrl = new AbortController();
      activeController = ctrl;
      void councilClient
        .listTrackedTerms(sessionId, ctrl.signal)
        .then((res) => {
          if (!cancelled) {
            setTrackedTerms(res.terms ?? []);
          }
        })
        .catch(() => {
          // Ignore abort or offline failures cleanly
        });
    };

    loadTerms();

    const onTermsChanged = (evt: Event) => {
      const custom = evt as CustomEvent<TermDriftChangedDetail>;
      if (custom.detail?.sessionId && custom.detail.sessionId !== sessionId) return;
      setIgnoredDriftKeys(loadIgnoredTermDriftKeys(sessionId));
      loadTerms();
    };

    window.addEventListener(TERM_DRIFT_CHANGED_EVENT, onTermsChanged);
    return () => {
      cancelled = true;
      activeController?.abort();
      window.removeEventListener(TERM_DRIFT_CHANGED_EVENT, onTermsChanged);
    };
  }, [sessionId]);

  // Debounced zero-LLM deterministic draft drift scan -> ProseMirror DecorationSet metadata
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (driftScanTimerRef.current !== null) {
      window.clearTimeout(driftScanTimerRef.current);
    }

    if (trackedTerms.length === 0) {
      driftWarningsRef.current = [];
      dispatchTermDriftWarnings(editor, []);
      return;
    }

    driftScanTimerRef.current = window.setTimeout(() => {
      driftScanTimerRef.current = null;
      if (editor.isDestroyed) return;
      const flatTerms = trackedTerms.map(({ sourceDefinitions: _omit, ...t }) => t);
      const flatSources = trackedTerms.flatMap((t) => t.sourceDefinitions);
      const nextWarnings = scanDraftForTermDrift(markdown, flatTerms, flatSources, {
        evidence,
        ignoredSentenceKeys: ignoredDriftKeys,
      });
      driftWarningsRef.current = nextWarnings;
      dispatchTermDriftWarnings(editor, nextWarnings);
      setActiveDriftPopover((prev) => {
        if (!prev) return null;
        const stillPresent = nextWarnings.find((w) => w.id === prev.warning.id);
        return stillPresent ? { ...prev, warning: stillPresent } : null;
      });
    }, 180);

    return () => {
      if (driftScanTimerRef.current !== null) {
        window.clearTimeout(driftScanTimerRef.current);
        driftScanTimerRef.current = null;
      }
    };
  }, [editor, markdown, trackedTerms, evidence, ignoredDriftKeys]);

  // Listen for "Jump to warning" clicks coming from TermDriftPanel
  useEffect(() => {
    if (!editor) return;
    let jumpTimer: number | null = null;
    const onJump = (evt: Event) => {
      const custom = evt as CustomEvent<TermDriftJumpDetail>;
      if (!custom.detail || custom.detail.sessionId !== sessionId) return;
      const warning = driftWarningsRef.current.find((w) => w.id === custom.detail.warningId);
      if (!warning || editor.isDestroyed) return;

      const el = editor.view.dom.querySelector<HTMLElement>(
        `[data-term-drift-id="${CSS.escape(warning.id)}"]`,
      );
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (jumpTimer !== null) window.clearTimeout(jumpTimer);
        jumpTimer = window.setTimeout(() => {
          jumpTimer = null;
          if (editor.isDestroyed || !el.isConnected) return;
          setActiveDriftPopover({
            warning,
            anchorRect: el.getBoundingClientRect(),
            pinned: true,
          });
        }, 220);
      }
    };

    window.addEventListener(TERM_DRIFT_JUMP_EVENT, onJump);
    return () => {
      window.removeEventListener(TERM_DRIFT_JUMP_EVENT, onJump);
      if (jumpTimer !== null) {
        window.clearTimeout(jumpTimer);
        jumpTimer = null;
      }
    };
  }, [editor, sessionId]);

  useEffect(() => {
    return () => {
      if (driftHoverCloseTimerRef.current !== null) {
        window.clearTimeout(driftHoverCloseTimerRef.current);
      }
    };
  }, []);

  const handleInsertDriftQualifier = useCallback(
    (warning: TermDriftWarning) => {
      if (!editor || editor.isDestroyed) return;
      const resolved = resolveWarningRangesInDoc(editor.state.doc, [warning]);
      const match = resolved[0];
      if (!match) {
        setActiveDriftPopover(null);
        return;
      }
      const insertPos = Math.max(0, Math.min(match.insertAfterPos, editor.state.doc.content.size));
      editor
        .chain()
        .focus()
        .insertContentAt(insertPos, warning.suggestedClarifyingPhrase)
        .run();
      setActiveDriftPopover(null);
    },
    [editor],
  );

  const handleIgnoreDriftSentence = useCallback(
    (warning: TermDriftWarning) => {
      const next = addIgnoredTermDriftKey(sessionId, warning.sentenceKey);
      setIgnoredDriftKeys(next);
      setActiveDriftPopover(null);
    },
    [sessionId],
  );

  const handleOpenDriftSourcePdf = useCallback(
    (warning: TermDriftWarning) => {
      setActiveDriftPopover(null);
      const linkedEvidence = evidence.find(
        (ev) => ev.id === warning.docId || ev.vaultDocId === warning.docId,
      );
      const vaultDocId = linkedEvidence?.vaultDocId ?? (warning.docId.startsWith('ev-') ? undefined : warning.docId);
      if (vaultDocId && onOpenLibraryPassage) {
        onOpenLibraryPassage({
          docId: vaultDocId,
          page: warning.sourcePage ?? linkedEvidence?.vaultPageNumber,
          text: warning.sourceQuote || warning.sourceDefinition,
          title: warning.citationLabel,
        });
        return;
      }
      if (linkedEvidence) {
        onInspectEvidence(linkedEvidence.id);
      }
    },
    [evidence, onOpenLibraryPassage, onInspectEvidence],
  );

  // Feature 5: Quote & Borrowed-Wording Guard — sync settings & force-scan events from QuoteGuardPanel
  useEffect(() => {
    setDismissedQuoteGuardKeys(loadDismissedQuoteGuardKeys(sessionId));
    setActiveQuoteGuardPopover(null);
    quoteGuardFirstScanForSessionRef.current = null;

    const onSettingsChanged = (evt: Event) => {
      const custom = evt as CustomEvent<QuoteGuardSettingsEventDetail>;
      if (custom.detail?.settings) {
        setQuoteGuardSettings(custom.detail.settings);
      }
    };

    const onForceScan = (evt: Event) => {
      const custom = evt as CustomEvent<QuoteGuardForceScanDetail>;
      if (custom.detail?.sessionId && custom.detail.sessionId !== sessionId) return;
      if (custom.detail?.clearCache) {
        quoteGuardCacheRef.current.clearForSession(sessionId);
      }
      setDismissedQuoteGuardKeys(loadDismissedQuoteGuardKeys(sessionId));
      setQuoteGuardForceTick((n) => n + 1);
    };

    window.addEventListener(QUOTE_GUARD_SETTINGS_EVENT, onSettingsChanged);
    window.addEventListener(QUOTE_GUARD_FORCE_SCAN_EVENT, onForceScan);
    return () => {
      window.removeEventListener(QUOTE_GUARD_SETTINGS_EVENT, onSettingsChanged);
      window.removeEventListener(QUOTE_GUARD_FORCE_SCAN_EVENT, onForceScan);
    };
  }, [sessionId]);

  // Feature 5: 1,200ms debounced incremental paragraph-hash Quote Guard scanner (0 LLM tokens)
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (quoteGuardScanTimerRef.current !== null) {
      window.clearTimeout(quoteGuardScanTimerRef.current);
      quoteGuardScanTimerRef.current = null;
    }

    if (!quoteGuardSettings.enabled || !markdown.trim()) {
      quoteGuardAbortRef.current?.abort();
      quoteGuardHitsRef.current = { alteredQuotes: [], borrowedSpans: [] };
      dispatchQuoteGuardHits(editor, [], []);
      publishQuoteGuardResult({
        sessionId,
        result: {
          alteredQuotes: [],
          borrowedSpans: [],
          durationMs: 0,
          indexedDocCount: 0,
          scannedWordCount: 0,
          quotedSpanCount: 0,
        },
        scanning: false,
        error: null,
      });
      return;
    }

    const isInitialSessionScan = quoteGuardFirstScanForSessionRef.current !== sessionId;
    const debounceMs = isInitialSessionScan ? 250 : 1_200;

    quoteGuardScanTimerRef.current = window.setTimeout(() => {
      quoteGuardScanTimerRef.current = null;
      if (editor.isDestroyed) return;
      quoteGuardFirstScanForSessionRef.current = sessionId;

      const cache = quoteGuardCacheRef.current;
      const plan = buildIncrementalScanPlan(markdown, sessionId, quoteGuardSettings, cache);
      // Precompute word count synchronously so the full `markdown` string is not retained across async fetch
      const scannedWordCount = plan.paragraphs.reduce((acc, p) => {
        const trimmed = p.text.trim();
        return acc + (trimmed ? trimmed.split(/\s+/).length : 0);
      }, 0);
      const dismissedSet = new Set(dismissedQuoteGuardKeys);

      // Fast path: all paragraphs unchanged -> reuse cached results immediately without hitting network
      if (plan.dirtyParagraphs.length === 0) {
        const merged = mergeIncrementalScanResults(
          plan,
          null,
          sessionId,
          quoteGuardSettings,
          cache,
          dismissedSet,
        );
        quoteGuardHitsRef.current = merged;
        dispatchQuoteGuardHits(editor, merged.alteredQuotes, merged.borrowedSpans);
        publishQuoteGuardResult({
          sessionId,
          result: {
            alteredQuotes: merged.alteredQuotes,
            borrowedSpans: merged.borrowedSpans,
            durationMs: 0,
            indexedDocCount: 0,
            scannedWordCount,
            quotedSpanCount: merged.alteredQuotes.length,
          },
          scanning: false,
          error: null,
        });
        return;
      }

      quoteGuardAbortRef.current?.abort();
      const ctrl = new AbortController();
      quoteGuardAbortRef.current = ctrl;

      void councilClient
        .scanQuoteGuard(
          {
            sessionId,
            draftText: plan.dirtyBatchText,
            minBorrowedWords: quoteGuardSettings.minBorrowedWords,
            jaccardThreshold: quoteGuardSettings.jaccardThreshold,
          },
          ctrl.signal,
        )
        .then((res) => {
          if (ctrl.signal.aborted || editor.isDestroyed) return;
          const merged = mergeIncrementalScanResults(
            plan,
            res,
            sessionId,
            quoteGuardSettings,
            cache,
            dismissedSet,
          );
          quoteGuardHitsRef.current = merged;
          dispatchQuoteGuardHits(editor, merged.alteredQuotes, merged.borrowedSpans);
          publishQuoteGuardResult({
            sessionId,
            result: {
              ...res,
              alteredQuotes: merged.alteredQuotes,
              borrowedSpans: merged.borrowedSpans,
              scannedWordCount,
            },
            scanning: false,
            error: null,
          });
          setActiveQuoteGuardPopover((prev) => {
            if (!prev) return null;
            if (prev.kind === 'altered') {
              const still = merged.alteredQuotes.find((h) => h.id === prev.hit.id);
              return still ? { ...prev, hit: still } : null;
            }
            const still = merged.borrowedSpans.find((h) => h.id === prev.hit.id);
            return still ? { ...prev, hit: still } : null;
          });
        })
        .catch((err: unknown) => {
          if ((err as Error)?.name === 'AbortError') return;
          // Non-fatal: keep editor smooth at 60fps
        });
    }, debounceMs);

    return () => {
      if (quoteGuardScanTimerRef.current !== null) {
        window.clearTimeout(quoteGuardScanTimerRef.current);
        quoteGuardScanTimerRef.current = null;
      }
    };
  }, [
    editor,
    markdown,
    sessionId,
    quoteGuardSettings,
    dismissedQuoteGuardKeys,
    quoteGuardForceTick,
  ]);

  // Feature 5: Listen for "Jump to Draft" clicks from QuoteGuardPanel
  useEffect(() => {
    if (!editor) return;
    let jumpTimer: number | null = null;
    const onJump = (evt: Event) => {
      const custom = evt as CustomEvent<QuoteGuardJumpEventDetail>;
      if (!custom.detail || custom.detail.sessionId !== sessionId || editor.isDestroyed) return;
      const { kind, hitId } = custom.detail;
      const el = editor.view.dom.querySelector<HTMLElement>(
        `[data-quote-guard-kind="${kind}"][data-quote-guard-id="${CSS.escape(hitId)}"]`,
      );
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (jumpTimer !== null) window.clearTimeout(jumpTimer);
      jumpTimer = window.setTimeout(() => {
        jumpTimer = null;
        if (editor.isDestroyed || !el.isConnected) return;
        const rect = el.getBoundingClientRect();
        if (kind === 'altered') {
          const hit = quoteGuardHitsRef.current.alteredQuotes.find((h) => h.id === hitId);
          if (hit) setActiveQuoteGuardPopover({ kind: 'altered', hit, anchorRect: rect });
        } else {
          const hit = quoteGuardHitsRef.current.borrowedSpans.find((h) => h.id === hitId);
          if (hit) setActiveQuoteGuardPopover({ kind: 'borrowed', hit, anchorRect: rect });
        }
      }, 220);
    };

    window.addEventListener(QUOTE_GUARD_JUMP_EVENT, onJump);
    return () => {
      window.removeEventListener(QUOTE_GUARD_JUMP_EVENT, onJump);
      if (jumpTimer !== null) {
        window.clearTimeout(jumpTimer);
        jumpTimer = null;
      }
    };
  }, [editor, sessionId]);

  // Feature 6: Listen for cross-chapter paragraph jumps from ArgumentCoherencePanel
  useEffect(() => {
    if (!editor || !sessionId) return;
    let highlightTimer: number | null = null;
    let highlightedEl: HTMLElement | null = null;
    let prevOutline = '';
    let prevRadius = '';

    const clearHighlight = () => {
      if (highlightedEl) {
        highlightedEl.style.outline = prevOutline;
        highlightedEl.style.borderRadius = prevRadius;
        highlightedEl = null;
      }
      if (highlightTimer !== null) {
        window.clearTimeout(highlightTimer);
        highlightTimer = null;
      }
    };

    const normalizeForMatch = (raw: string): string =>
      raw
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const scrollToTarget = (target: CoherenceJumpTarget) => {
      if (editor.isDestroyed) return;
      const root = editor.view.dom;
      const blocks = Array.from(
        root.querySelectorAll<HTMLElement>('p, li, blockquote, h1, h2, h3, h4, h5, h6'),
      );
      if (blocks.length === 0) return;

      let matched: HTMLElement | null = null;
      const excerptNorm = target.excerpt ? normalizeForMatch(target.excerpt) : '';
      if (excerptNorm.length >= 12) {
        const probeLong = excerptNorm.slice(0, Math.min(56, excerptNorm.length));
        const probeShort = excerptNorm.slice(0, Math.min(24, excerptNorm.length));
        matched =
          blocks.find((el) => normalizeForMatch(el.textContent ?? '').includes(probeLong)) ??
          blocks.find((el) => normalizeForMatch(el.textContent ?? '').includes(probeShort)) ??
          null;
      }

      if (!matched && target.sectionHeading) {
        const headingNorm = normalizeForMatch(target.sectionHeading);
        if (headingNorm.length >= 2) {
          const headings = Array.from(root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6'));
          matched =
            headings.find((el) => normalizeForMatch(el.textContent ?? '').includes(headingNorm)) ??
            null;
        }
      }

      if (!matched) return;
      clearHighlight();
      matched.scrollIntoView({ behavior: 'smooth', block: 'center' });
      highlightedEl = matched;
      prevOutline = matched.style.outline;
      prevRadius = matched.style.borderRadius;
      matched.style.outline = '2px solid rgba(180, 83, 9, 0.55)';
      matched.style.borderRadius = '4px';
      highlightTimer = window.setTimeout(() => {
        clearHighlight();
      }, 2400);
    };

    const pending = consumePendingCoherenceJump(sessionId);
    let pendingTimer: number | null = null;
    if (pending) {
      pendingTimer = window.setTimeout(() => scrollToTarget(pending), 140);
    }

    const onCoherenceJump = (evt: Event) => {
      const custom = evt as CustomEvent<CoherenceJumpTarget>;
      if (!custom.detail || custom.detail.sessionId !== sessionId) return;
      consumePendingCoherenceJump(sessionId);
      scrollToTarget(custom.detail);
    };

    window.addEventListener(COHERENCE_JUMP_EVENT, onCoherenceJump);
    return () => {
      window.removeEventListener(COHERENCE_JUMP_EVENT, onCoherenceJump);
      if (pendingTimer !== null) window.clearTimeout(pendingTimer);
      clearHighlight();
    };
  }, [editor, sessionId, markdown]);

  useEffect(() => {
    const cache = quoteGuardCacheRef.current;
    return () => {
      quoteGuardAbortRef.current?.abort();
      cache.clear();
    };
  }, []);

  const handleRestoreExactQuote = useCallback(
    (hit: AlteredQuoteHit) => {
      if (!editor || editor.isDestroyed) return;
      const resolved = resolveAlteredQuoteRangesInDoc(editor.state.doc, [hit]);
      const match = resolved[0];
      if (!match) {
        setActiveQuoteGuardPopover(null);
        return;
      }
      editor
        .chain()
        .focus()
        .insertContentAt({ from: match.from, to: match.to }, hit.sourceVerbatim)
        .run();
      quoteGuardCacheRef.current.clearForSession(sessionId);
      setActiveQuoteGuardPopover(null);
      setQuoteGuardForceTick((n) => n + 1);
    },
    [editor, sessionId],
  );

  const handleConvertToParaphrase = useCallback(
    (hit: AlteredQuoteHit) => {
      if (!editor || editor.isDestroyed) return;
      const resolved = resolveAlteredQuoteRangesInDoc(editor.state.doc, [hit]);
      const match = resolved[0];
      if (match && (match.outerFrom < match.from || match.outerTo > match.to)) {
        editor
          .chain()
          .focus()
          .insertContentAt({ from: match.outerFrom, to: match.outerTo }, hit.draftQuote)
          .run();
      }
      const key = computeQuoteGuardDismissKey('altered', hit.docId, hit.draftQuote);
      setDismissedQuoteGuardKeys(addDismissedQuoteGuardKey(sessionId, key));
      quoteGuardCacheRef.current.clearForSession(sessionId);
      setActiveQuoteGuardPopover(null);
      setQuoteGuardForceTick((n) => n + 1);
    },
    [editor, sessionId],
  );

  const handleWrapInQuotesAndCite = useCallback(
    (hit: BorrowedWordingHit) => {
      if (!editor || editor.isDestroyed) return;
      const resolved = resolveBorrowedWordingRangesInDoc(editor.state.doc, [hit]);
      const match = resolved[0];
      if (!match) {
        setActiveQuoteGuardPopover(null);
        return;
      }
      const pageSuffix = hit.page ? `, p. ${hit.page}` : '';
      const wrapped = `"${hit.draftExcerpt}" (${hit.citationLabel}${pageSuffix})`;
      editor
        .chain()
        .focus()
        .insertContentAt({ from: match.from, to: match.to }, wrapped)
        .run();
      quoteGuardCacheRef.current.clearForSession(sessionId);
      setActiveQuoteGuardPopover(null);
      setQuoteGuardForceTick((n) => n + 1);
    },
    [editor, sessionId],
  );

  const handleDismissQuoteGuardHit = useCallback(
    (kind: 'altered' | 'borrowed', docId: string, excerpt: string) => {
      const key = computeQuoteGuardDismissKey(kind, docId, excerpt);
      setDismissedQuoteGuardKeys(addDismissedQuoteGuardKey(sessionId, key));
      setActiveQuoteGuardPopover(null);
    },
    [sessionId],
  );

  const handleOpenQuoteGuardSourcePdf = useCallback(
    (docId: string, page: number | null, quoteText: string, title: string) => {
      setActiveQuoteGuardPopover(null);
      if (onOpenLibraryPassage) {
        onOpenLibraryPassage({
          docId,
          page: page ?? undefined,
          text: quoteText,
          title,
        });
      }
    },
    [onOpenLibraryPassage],
  );

  const updateCitePopoverPosition = useCallback(() => {
    const btn = citeBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - 24);
    const spaceBelow = window.innerHeight - rect.bottom;
    const flipAbove = spaceBelow < 280 && rect.top > spaceBelow;
    setCitePopoverPos({
      left: Math.max(12, Math.min(window.innerWidth - width - 12, rect.left)),
      top: flipAbove ? rect.top - 6 : rect.bottom + 6,
      width,
      flipAbove,
    });
  }, []);

  useEffect(() => {
    if (!showCitePicker) { setCitePopoverPos(null); return; }
    setCitePickerQuery('');
    updateCitePopoverPosition();
    const rafId = window.requestAnimationFrame(() => citeFilterInputRef.current?.focus());
    const handleOutside = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!citePopoverRef.current?.contains(t) && !citeBtnRef.current?.contains(t)) setShowCitePicker(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        setShowCitePicker(false);
      }
    };
    window.addEventListener('resize', updateCitePopoverPosition);
    window.addEventListener('scroll', updateCitePopoverPosition, true);
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', updateCitePopoverPosition);
      window.removeEventListener('scroll', updateCitePopoverPosition, true);
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [showCitePicker, updateCitePopoverPosition]);

  const filteredCitePickerEvidence = useMemo(() => {
    const q = citePickerQuery.trim().toLowerCase();
    return q ? evidenceIndex.filter((e) => e.pickerHay.includes(q)) : evidenceIndex;
  }, [evidenceIndex, citePickerQuery]);

  useEffect(() => {
    if (!slashMenu.open || slashMenu.mode !== 'cite') {
      setSearchingLibrary(false);
      return;
    }
    const q = citeSearch.trim();
    if (q.length < 2) {
      setLibraryHits([]);
      setSearchingLibrary(false);
      return;
    }
    let cancelled = false;
    setSearchingLibrary(true);
    const timer = window.setTimeout(() => {
      councilClient.searchLibrary({ query: q, topK: 5, scopedDocIds, councilId: sessionId })
        .then((res) => { if (!cancelled) setLibraryHits(res.hits ?? []); })
        .catch(() => { if (!cancelled) setLibraryHits([]); })
        .finally(() => { if (!cancelled) setSearchingLibrary(false); });
    }, 180);
    return () => { cancelled = true; window.clearTimeout(timer); setSearchingLibrary(false); };
  }, [slashMenu.open, slashMenu.mode, citeSearch, scopedDocIds, sessionId]);

  const filteredSlashCommands = useMemo(() => {
    const q = slashMenu.query.trim().toLowerCase();
    return q ? SLASH_COMMANDS.filter((c) => c.id.includes(q) || c.command.includes(q) || c.label.toLowerCase().includes(q)) : SLASH_COMMANDS;
  }, [slashMenu.query]);
  filteredSlashCommandsRef.current = filteredSlashCommands;

  const filteredCiteEvidence = useMemo(() => {
    const q = citeSearch.trim().toLowerCase();
    return (q ? evidenceIndex.filter((e) => e.slashHay.includes(q)) : evidenceIndex).slice(0, 8);
  }, [evidenceIndex, citeSearch]);

  const insertFootnoteAtCursor = useCallback(
    (deleteRange?: { from: number; to: number }) => {
      if (!editor) return;
      const nextId = allocateNextFootnoteId(markdownRef.current);
      const nextDefs = new Map(footnoteDefsRef.current);
      nextDefs.set(nextId, '');
      footnoteDefsRef.current = nextDefs;

      const chain = editor.chain().focus();
      if (deleteRange) {
        chain.deleteRange(deleteRange);
      }
      chain.insertContent({ type: 'footnoteRef', attrs: { footnoteId: nextId } }).run();
      flushPendingMarkdownEmit(editor);
      setActiveFootnoteId(nextId);
      setFootnoteFocusSeq((n) => n + 1);
    },
    [editor, flushPendingMarkdownEmit],
  );

  const handleUpdateFootnoteText = useCallback((footnoteId: string, nextText: string) => {
    const updated = upsertFootnoteDefinitionInMarkdown(markdownRef.current, footnoteId, nextText);
    const splitUpdated = splitFootnoteDefinitions(updated);
    footnoteDefsRef.current = splitUpdated.definitions;
    lastEmittedMarkdownRef.current = updated;
    onChangeRef.current(updated);
  }, []);

  const handleDeleteFootnote = useCallback((footnoteId: string) => {
    const updated = removeFootnoteFromMarkdown(markdownRef.current, footnoteId);
    const splitUpdated = splitFootnoteDefinitions(updated);
    footnoteDefsRef.current = splitUpdated.definitions;
    setActiveFootnoteId((prev) => (prev === footnoteId ? null : prev));
    onChangeRef.current(updated);
  }, []);

  const handleJumpToFootnoteRef = useCallback((footnoteId: string) => {
    setActiveFootnoteId(footnoteId);
    const el = wrapperRef.current?.querySelector(
      `[data-footnote-ref-anchor="${CSS.escape(footnoteId)}"]`,
    ) as HTMLElement | null;
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, []);

  const handleInspectFootnote = useCallback((footnoteId: string) => {
    setActiveFootnoteId(footnoteId);
    setFootnoteFocusSeq((n) => n + 1);
  }, []);

  const handleInspectObject = useCallback((refLabel: string) => {
    const root = wrapperRef.current;
    if (!root) return;
    const token = `{#${refLabel}}`;
    const candidates = root.querySelectorAll('p, figcaption, h2, h3, h4, blockquote');
    for (const el of Array.from(candidates)) {
      if (el.textContent?.includes(token)) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
    }
  }, []);

  const insertCaptionedTable = useCallback(
    (deleteRange?: { from: number; to: number }) => {
      if (!editor) return;
      const label = allocateNextObjectLabel(markdownRef.current, 'tbl', 'summary');
      const md = `\n\n| Variable | Baseline | Treatment |\n| :--- | :--- | :--- |\n| Metric A | 1.00 | 1.24 |\n| Metric B | 0.82 | 0.95 |\n\n*Table: Comparison of primary empirical outcomes. {#${label}}*\n\n`;
      const chain = editor.chain().focus();
      if (deleteRange) chain.deleteRange(deleteRange);
      chain.insertContent(markdownToTiptapHtml(md)).run();
      flushPendingMarkdownEmit(editor);
      setShowXrefPopover(false);
    },
    [editor, flushPendingMarkdownEmit],
  );

  const insertCaptionedFigure = useCallback(
    (deleteRange?: { from: number; to: number }) => {
      if (!editor) return;
      const label = allocateNextObjectLabel(markdownRef.current, 'fig', 'diagram');
      const spec = {
        kind: 'echarts',
        title: 'Primary Quantitative Comparison',
        subtitle: 'Edit series values directly in Markdown or visual editor',
        sourceIds: evidence.slice(0, 2).map((e) => e.id),
        option: {
          xAxis: { type: 'category', data: ['Baseline', 'Phase 1', 'Phase 2'] },
          yAxis: { type: 'value' },
          series: [{ name: 'Observed Metric', type: 'bar', data: [12, 21, 31] }],
        },
      };
      const md = `\n\n\`\`\`council-visual\n${JSON.stringify(spec, null, 2)}\n\`\`\`\n\n*Figure: Quantitative comparison across evaluation phases. {#${label}}*\n\n`;
      const chain = editor.chain().focus();
      if (deleteRange) chain.deleteRange(deleteRange);
      chain.insertContent(markdownToTiptapHtml(md)).run();
      flushPendingMarkdownEmit(editor);
      setShowXrefPopover(false);
    },
    [editor, evidence, flushPendingMarkdownEmit],
  );

  const insertCrossRefAtCursor = useCallback(
    (refLabel: string) => {
      if (!editor) return;
      editor
        .chain()
        .focus()
        .insertContent([
          { type: 'crossRef', attrs: { refLabel } },
          { type: 'text', text: ' ' },
        ])
        .run();
      flushPendingMarkdownEmit(editor);
      setShowXrefPopover(false);
    },
    [editor, flushPendingMarkdownEmit],
  );

  const executeSlashCommand = (cmdId: SlashCommandId) => {
    if (!editor) return;
    if (cmdId === 'cite') {
      setCiteSearch('');
      setSlashMenu((prev) => ({ ...prev, mode: 'cite' }));
      return;
    }
    const range = slashRangeRef.current;
    setSlashMenu((prev) => ({ ...prev, open: false, mode: 'commands' }));
    if (cmdId === 'footnote') {
      insertFootnoteAtCursor(range);
      return;
    }
    if (cmdId === 'table-caption') {
      insertCaptionedTable(range);
      return;
    }
    if (cmdId === 'figure-caption') {
      insertCaptionedFigure(range);
      return;
    }
    const chain = editor.chain().focus().deleteRange(range);
    if (cmdId === 'equation') {
      chain.insertContent({ type: 'reportBlockMath', attrs: { latex: '\\Delta E = \\sum_{i=1}^{n} w_i x_i' } }).run();
    } else if (cmdId === 'callout') {
      chain.insertContent('<blockquote><p><strong>Methodological Note:</strong> Summarize key boundary conditions, scope caveats, or primary evidence constraints here.</p></blockquote>').run();
    } else if (cmdId === 'matrix') {
      const matrixMd = onRequestInsertMatrix?.();
      if (matrixMd) chain.insertContent(markdownToTiptapHtml(matrixMd)).run();
      else chain.insertTable({ rows: 3, cols: 4, withHeaderRow: true }).run();
    } else if (cmdId === 'figure') {
      const spec = {
        kind: 'echarts',
        title: 'Evidence-Bound Quantitative Comparison',
        subtitle: 'Replace series values with verified table/matrix observations',
        sourceIds: evidence.slice(0, 2).map((e) => e.id),
        option: {
          xAxis: { type: 'category', data: ['Baseline', '2026', '2028'] },
          yAxis: { type: 'value' },
          series: [{ name: 'Primary Metric', type: 'bar', data: [10, 18, 27] }],
        },
      };
      chain.insertContent(markdownToTiptapHtml(`\n\n\`\`\`council-visual\n${JSON.stringify(spec, null, 2)}\n\`\`\`\n\n`)).run();
    }
  };

  executeSlashCommandRef.current = executeSlashCommand;

  const insertSlashCitation = useCallback((evId: string) => {
    if (!editor) return;
    editor.chain().focus().deleteRange(slashRangeRef.current)
      .insertContent([{ type: 'evidenceCitation', attrs: { evId } }, { type: 'text', text: ' ' }]).run();
    setSlashMenu((prev) => ({ ...prev, open: false, mode: 'commands' }));
  }, [editor]);

  const insertLibraryHitQuote = useCallback((hit: LibraryHit) => {
    if (!editor) return;
    const pageTag = hit.pageNumber ?? hit.page;
    editor.chain().focus().deleteRange(slashRangeRef.current)
      .insertContent(` “${hit.text.slice(0, 180).trim()}” (${hit.docTitle || hit.docId}${pageTag ? `, p.${pageTag}` : ''}) `).run();
    setSlashMenu((prev) => ({ ...prev, open: false, mode: 'commands' }));
  }, [editor]);

  const insertCitation = useCallback((evId: string) => {
    if (!editor) return;
    editor.chain().focus().insertContent([{ type: 'text', text: ' ' }, { type: 'evidenceCitation', attrs: { evId } }]).run();
    setShowCitePicker(false);
  }, [editor]);

  const resolveAndInsertCandidate = useCallback(
    async (candidate: CiteCandidate, replaceRange?: { from: number; to: number }) => {
      if (!editor) return;
      setAtCiteError(null);
      let targetEvId = candidate.evidenceId;

      if (candidate.sourceKind === 'library' && candidate.docId) {
        setLinkingCandidateKey(candidate.key);
        try {
          let linked: EvidenceRecord | null = null;
          if (onLinkLibraryDoc) {
            linked = await onLinkLibraryDoc(candidate.docId);
          } else {
            const res = await councilClient.linkLibraryDocToEvidence(sessionId, {
              docId: candidate.docId,
            });
            linked = res.evidence;
          }
          if (!linked) {
            setAtCiteError('Could not link Library paper to this manuscript.');
            return;
          }
          targetEvId = linked.id;
        } catch (err) {
          setAtCiteError(err instanceof Error ? err.message : 'Unable to link Library paper.');
          return;
        } finally {
          setLinkingCandidateKey(null);
        }
      }

      if (!targetEvId) return;

      const chain = editor.chain().focus();
      if (replaceRange) {
        const docSize = editor.state.doc.content.size;
        const safeFrom = Math.max(0, Math.min(replaceRange.from, docSize));
        const safeTo = Math.max(safeFrom, Math.min(replaceRange.to, docSize));
        chain
          .deleteRange({ from: safeFrom, to: safeTo })
          .insertContent([
            { type: 'evidenceCitation', attrs: { evId: targetEvId } },
            { type: 'text', text: ' ' },
          ])
          .run();
        setAtCiteMenu((prev) => ({ ...prev, open: false }));
      } else {
        chain
          .insertContent([
            { type: 'text', text: ' ' },
            { type: 'evidenceCitation', attrs: { evId: targetEvId } },
            { type: 'text', text: ' ' },
          ])
          .run();
        setShowCitePicker(false);
      }
      flushPendingMarkdownEmit(editor);
    },
    [editor, onLinkLibraryDoc, sessionId, flushPendingMarkdownEmit],
  );

  selectAtCiteCandidateRef.current = (candidate: CiteCandidate) => {
    void resolveAndInsertCandidate(candidate, {
      from: atCiteMenuRef.current.rangeFrom,
      to: atCiteMenuRef.current.rangeTo,
    });
  };

  const applyLink = () => {
    if (!editor) return;
    const trimmed = linkDraft.trim();
    if (!trimmed) editor.chain().focus().unsetLink().run();
    else if (isSafeExternalUrl(trimmed)) editor.chain().focus().extendMarkRange('link').setLink({ href: trimmed }).run();
    setShowLinkInput(false);
    setLinkDraft('');
  };

  const handleAskChatAction = (mode: ReportExcerptActionMode) => {
    if (!bubbleState.selectedText) return;
    setBubbleState((prev) => ({ ...prev, visible: false }));
    setShowLinkInput(false);
    onAskChatWithExcerpt?.({ text: bubbleState.selectedText, sectionHeading: bubbleState.sectionHeading, mode });
  };

  const handleCopilotAction = async (action: CopilotActionKind) => {
    if (!editor || copilotBusyAction || !bubbleState.selectedText) return;
    const { from, to, selectedText } = bubbleState;
    const surroundingContext = editor.state.doc.textBetween(Math.max(0, from - 360), Math.min(editor.state.doc.content.size, to + 360), '\n').trim();
    const seq = ++copilotSeqRef.current;
    setCopilotBusyAction(action);
    setCopilotError(null);
    setBubbleState((prev) => ({ ...prev, visible: false }));
    try {
      const res = await councilClient.runCopilotAssist(sessionId, {
        action,
        selectedText,
        surroundingContext,
        scopedDocIds: scopedDocIds?.length ? scopedDocIds : undefined,
      });
      if (seq !== copilotSeqRef.current) return;
      const r = res.result;
      const actionLabel = COPILOT_ACTIONS.find((a) => a.id === action)?.label ?? 'Writing Copilot';
      setCopilotDiff({
        from,
        to,
        proposal: {
          source: 'copilot',
          title: `Copilot · ${actionLabel}`,
          originalText: r.originalText || selectedText,
          proposedText: r.proposedText,
          rationale: r.rationale,
          citationsUsed: r.citationsUsed,
          verdict: r.verdict,
          supportingQuotes: r.supportingQuotes,
        },
      });
    } catch (err) {
      if (seq !== copilotSeqRef.current) return;
      setCopilotError(err instanceof Error ? err.message : 'Writing copilot request failed.');
    } finally {
      if (seq === copilotSeqRef.current) {
        setCopilotBusyAction(null);
      }
    }
  };

  const handleAcceptCopilotDiff = (proposal: InlineDiffProposal) => {
    if (!editor || !copilotDiff) return;
    const docSize = editor.state.doc.content.size;
    const from = Math.max(0, Math.min(copilotDiff.from, docSize));
    const to = Math.max(from, Math.min(copilotDiff.to, docSize));
    const currentSlice = editor.state.doc.textBetween(from, to, '\n').trim();
    const expectedOriginal = (proposal.originalText ?? '').trim();
    if (expectedOriginal && currentSlice !== expectedOriginal) {
      setCopilotError('The selected passage changed before accepting. Re-select the text and run Copilot again.');
      setCopilotDiff(null);
      return;
    }
    const html = markdownToTiptapHtml(proposal.proposedText).replace(/^<p>((?:(?!<\/p>)[\s\S])*)<\/p>$/i, '$1');
    const sectionHeading = findNearestPrecedingHeading(editor.state.doc, from);
    editor
      .chain()
      .focus()
      .command(({ tr }) => {
        tr.setMeta(WRITING_RECORD_ORIGIN_META, {
          origin: 'ai_edited',
          promptSummary: proposal.title || 'Writing Copilot revision',
          sectionHeading,
        });
        return true;
      })
      .setTextSelection({ from, to })
      .insertContent(html)
      .run();
    setCopilotDiff(null);
  };

  const openBubbleLink = useCallback(() => {
    if (!editor) return;
    const prev = editor.getAttributes('link').href ?? '';
    setLinkDraft(typeof prev === 'string' ? prev : '');
    setShowLinkInput(true);
  }, [editor]);

  const proseFontStyle = useMemo(
    () => ({ fontFamily: fontStyle === 'serif' ? 'var(--font-serif)' : 'var(--font-sans)' }),
    [fontStyle],
  );
  const registryValue = useMemo(
    () => ({
      evidenceMap,
      verdictMap,
      citationMap,
      activeEvidenceId,
      hideCitations: hideInlineCitations,
      onInspectEvidence,
    }),
    [evidenceMap, verdictMap, citationMap, activeEvidenceId, hideInlineCitations, onInspectEvidence],
  );

  const scholarlyContextValue = useMemo(
    () => ({
      registry: scholarlyRegistry,
      activeFootnoteId,
      onInspectFootnote: handleInspectFootnote,
      onInspectObject: handleInspectObject,
    }),
    [scholarlyRegistry, activeFootnoteId, handleInspectFootnote, handleInspectObject],
  );

  if (!editor) return null;

  const inTable = editor.isActive('table');

  return (
    <EvidenceRegistryContext.Provider value={registryValue}>
      <ScholarlyRegistryContext.Provider value={scholarlyContextValue}>
      <div ref={wrapperRef} className="relative">
        {!hideToolbar && pinnedFormatBar && (
          <div aria-label="Direct formatting tools" data-testid="editor-pinned-format-bar" className="print-hide mb-4 pb-3 border-b border-hairline flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-0.5">
              {TOOLBAR_GROUPS.map((group, gi) => (
                <div key={gi} className="contents">
                  {gi > 0 && <span className="w-px h-4 bg-hairline-strong mx-1.5" aria-hidden="true" />}
                  {group.map(({ label, Icon, isActive, isDisabled, run }) => (
                    <IconBtn key={label} variant="toolbar" active={isActive(editor)} disabled={isDisabled?.(editor)} onClick={() => run(editor)} label={label}>
                      <Icon className="w-3.5 h-3.5" />
                    </IconBtn>
                  ))}
                </div>
              ))}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                data-testid="editor-insert-footnote-btn"
                onClick={() => insertFootnoteAtCursor()}
                title="Insert inline footnote (synced to bottom footnote tray)"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11.5px] font-medium border border-hairline bg-recessed text-ink-secondary hover:bg-elevated hover:border-hairline-strong hover:text-ink transition-colors whitespace-nowrap"
              >
                <Superscript className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Footnote</span>
              </button>

              <div className="relative" ref={xrefPopoverRef}>
                <button
                  type="button"
                  data-testid="editor-insert-xref-btn"
                  aria-expanded={showXrefPopover}
                  onClick={() => setShowXrefPopover((v) => !v)}
                  title="Insert captioned Figure/Table or auto-numbered cross-reference"
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11.5px] font-medium border transition-colors whitespace-nowrap ${
                    showXrefPopover
                      ? 'bg-ink text-paper border-ink'
                      : 'bg-recessed text-ink-secondary border-hairline hover:bg-elevated hover:border-hairline-strong hover:text-ink'
                  }`}
                >
                  <Table2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Fig / Table</span>
                </button>

                {showXrefPopover && (
                  <div
                    data-testid="editor-xref-popover"
                    className="popover-surface absolute right-0 top-full mt-1.5 z-50 w-72 rounded-xl border border-hairline-strong p-2 shadow-xl space-y-2"
                  >
                    <div className="px-1 text-[10px] font-semibold uppercase tracking-[0.1em] text-ink-muted">
                      Insert Captioned Object
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        data-testid="insert-captioned-table-btn"
                        onClick={() => insertCaptionedTable()}
                        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-hairline bg-desk hover:bg-recessed text-[11.5px] font-medium text-ink transition-colors"
                      >
                        <Table2 className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                        <span>Table</span>
                      </button>
                      <button
                        type="button"
                        data-testid="insert-captioned-figure-btn"
                        onClick={() => insertCaptionedFigure()}
                        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-hairline bg-desk hover:bg-recessed text-[11.5px] font-medium text-ink transition-colors"
                      >
                        <BarChart3 className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                        <span>Figure</span>
                      </button>
                    </div>

                    <div className="pt-1.5 border-t border-hairline">
                      {(() => {
                        const allObjects = [...scholarlyRegistry.figures, ...scholarlyRegistry.tables].sort(
                          (a, b) => a.lineIndex - b.lineIndex,
                        );
                        return (
                          <>
                            <div className="px-1 mb-1 text-[10px] font-semibold uppercase tracking-[0.1em] text-ink-muted">
                              Cross-Reference ({allObjects.length})
                            </div>
                            {allObjects.length === 0 ? (
                              <p className="px-1.5 py-2 text-[11.5px] text-ink-faint leading-snug">
                                Insert a captioned figure or table above, then click it here to insert an auto-numbered reference.
                              </p>
                            ) : (
                              <div className="max-h-44 overflow-y-auto space-y-0.5">
                                {allObjects.map((obj) => (
                                  <button
                                    key={obj.label}
                                    type="button"
                                    data-testid={`xref-pick-${obj.label}`}
                                    onClick={() => insertCrossRefAtCursor(obj.label)}
                                    className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-recessed transition-colors flex items-baseline gap-2"
                                  >
                                    <span className="shrink-0 font-mono text-[11px] font-semibold text-accent tabular-nums">
                                      {obj.kind === 'fig' ? `Figure ${obj.number}` : `Table ${obj.number}`}
                                    </span>
                                    <span className="truncate text-[11.5px] text-ink-secondary">
                                      {obj.caption}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </>
                        );
                      })()}
                    </div>
                  </div>
                )}
              </div>

              <div className="relative">
                <button
                  ref={citeBtnRef}
                  type="button"
                  data-testid="cite-source-trigger"
                  onClick={() => setShowCitePicker((v) => !v)}
                  aria-expanded={showCitePicker}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-medium border transition-colors whitespace-nowrap ${
                    showCitePicker ? 'bg-ink text-paper border-ink' : 'bg-recessed text-ink-secondary border-hairline hover:bg-elevated hover:border-hairline-strong hover:text-ink'
                  }`}
                >
                  <BookMarked className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Cite</span>
                  <kbd className="font-mono text-[10px] opacity-75">@</kbd>
                </button>
              </div>
              <span className="hidden lg:inline text-[11px] text-ink-faint whitespace-nowrap">
                <kbd className="kbd-keycap">@</kbd> cite · <kbd className="kbd-keycap">/</kbd> blocks
              </span>
            </div>
          </div>
        )}

        <AnimatePresence>
          {!hideToolbar && inTable && (
            <motion.div
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={COUNCIL_MOTION.springSnappy}
              data-testid="tiptap-table-microbar"
              className="print-hide mb-4 px-3 py-1.5 rounded-xl border border-hairline bg-desk flex flex-wrap items-center gap-1.5 text-[11.5px]"
            >
              <span className="font-mono text-[10.5px] uppercase tracking-[0.05em] text-ink-muted mr-1">Table</span>
              {TABLE_ACTIONS.map(({ key, label, PrimaryIcon, SubIcon, danger, run }) => (
                <button
                  key={key}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => run(editor)}
                  className={danger
                    ? 'ml-auto inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] text-signal-error hover:bg-error-tint transition-colors'
                    : 'surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px]'}
                >
                  {PrimaryIcon && <PrimaryIcon className="w-3 h-3" aria-hidden="true" />}
                  <SubIcon className={danger ? 'w-3 h-3' : 'w-2.5 h-2.5'} aria-hidden="true" />
                  {label}
                </button>
              ))}
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {copilotBusyAction && (
            <motion.div
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              className="print-hide mb-4 rounded-xl border border-hairline bg-desk px-3.5 py-2.5 flex items-center gap-2 text-[12px] text-ink-secondary"
            >
              <Loader2 className="w-3.5 h-3.5 council-spinner-step text-accent shrink-0" aria-hidden="true" />
              <span>Running grounded Copilot ({COPILOT_ACTIONS.find((a) => a.id === copilotBusyAction)?.label})…</span>
            </motion.div>
          )}
        </AnimatePresence>

        {copilotError && (
          <div role="alert" className="print-hide mb-4 rounded-xl border border-error-border bg-error-tint px-3.5 py-2 text-[12px] text-signal-error flex items-center justify-between gap-2">
            <span>{copilotError}</span>
            <button type="button" onClick={() => setCopilotError(null)} aria-label="Dismiss error"><X className="w-3.5 h-3.5" /></button>
          </div>
        )}

        <AnimatePresence>
          {copilotDiff && (
            <div className="print-hide mb-5">
              <InlineDiffBanner
                proposal={copilotDiff.proposal}
                onAccept={handleAcceptCopilotDiff}
                onReject={() => setCopilotDiff(null)}
                onInspectEvidence={onInspectEvidence}
                acceptLabel="Accept Diff"
              />
            </div>
          )}
        </AnimatePresence>

        <div
          ref={editorContainerRef}
          data-hide-citations={hideInlineCitations ? 'true' : 'false'}
          className={`council-prose ${hideInlineCitations ? 'council-hide-citations' : ''} ${fontStyle === 'sans' ? 'prose-sans' : 'prose-serif'} ${PROSE_SCALE_CLASSES[textScale]}`}
          style={proseFontStyle}
        >
          <EditorContent editor={editor} />
        </div>

        <StudioFootnoteTray
          footnotes={scholarlyRegistry.footnotes}
          activeFootnoteId={activeFootnoteId}
          focusRequestId={footnoteFocusSeq}
          onUpdateFootnote={handleUpdateFootnoteText}
          onDeleteFootnote={handleDeleteFootnote}
          onJumpToReference={handleJumpToFootnoteRef}
          onInsertNewFootnote={() => insertFootnoteAtCursor()}
        />

        {typeof document !== 'undefined' && createPortal(
          <AnimatePresence>
            {showCitePicker && citePopoverPos && (
              <div
                ref={citePopoverRef}
                data-testid="cite-source-popover"
                style={{
                  position: 'fixed', left: citePopoverPos.left, top: citePopoverPos.top, width: citePopoverPos.width,
                  transform: citePopoverPos.flipAbove ? 'translateY(-100%)' : undefined, zIndex: 60,
                }}
              >
                <motion.div
                  initial={COUNCIL_MOTION.popoverSpring.initial}
                  animate={COUNCIL_MOTION.popoverSpring.animate}
                  exit={COUNCIL_MOTION.popoverSpring.exit}
                  transition={COUNCIL_MOTION.popoverSpring.transition}
                  className="popover-surface rounded-xl border border-hairline-strong p-1.5 flex flex-col gap-1"
                >
                  <div className="px-2 pt-1 pb-0.5 flex items-center justify-between gap-2 text-[11px] font-medium text-ink-muted">
                    <span>Cite from Draft &amp; Library</span>
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[10px] tabular-nums text-ink-faint">
                        {toolbarCiteCandidates.length} available
                      </span>
                      <button type="button" onClick={() => setShowCitePicker(false)} aria-label="Close citation picker" className="p-0.5 rounded hover:text-ink hover:bg-recessed transition-colors">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="px-1 pb-0.5">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-ink-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                      <input
                        ref={citeFilterInputRef}
                        type="text"
                        value={citePickerQuery}
                        onChange={(e) => setCitePickerQuery(e.target.value)}
                        placeholder="Search by author, title, year, or DOI…"
                        aria-label="Search sources and Library"
                        data-testid="cite-source-search-input"
                        className="w-full pl-8 pr-7 py-1.5 text-[12px] bg-desk border border-hairline rounded-lg text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent transition-colors"
                      />
                      {citePickerQuery && (
                        <button type="button" onClick={() => setCitePickerQuery('')} aria-label="Clear source filter" className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-faint hover:text-ink">
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {atCiteError && (
                    <div className="mx-1 px-2 py-1 rounded-md bg-error-tint border border-error-border text-[11px] text-signal-error">
                      {atCiteError}
                    </div>
                  )}

                  <div className="max-h-64 overflow-y-auto space-y-0.5">
                    {toolbarCiteCandidates.length === 0 ? (
                      <div className="px-2.5 py-4 text-center text-[11.5px] text-ink-muted">
                        {citePickerQuery.trim()
                          ? `No papers match "${citePickerQuery.trim()}".`
                          : 'Upload PDFs or DOIs to your Library to cite them here with @.'}
                      </div>
                    ) : (
                      toolbarCiteCandidates.map((cand) => {
                        const isLinking = linkingCandidateKey === cand.key;
                        return (
                          <button
                            key={cand.key}
                            type="button"
                            disabled={Boolean(linkingCandidateKey)}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => void resolveAndInsertCandidate(cand)}
                            className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-recessed transition-colors flex items-start justify-between gap-2 disabled:opacity-60"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="text-[12px] font-medium text-ink line-clamp-1">{cand.title}</div>
                              <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[10.5px] text-ink-muted">
                                {cand.authors.length > 0 && (
                                  <span className="truncate max-w-[160px]">{cand.authors.slice(0, 2).join(', ')}</span>
                                )}
                                {cand.year && <span className="font-mono tabular-nums">{cand.year}</span>}
                                <span className="font-mono text-[10px] text-accent">
                                  {cand.sourceKind === 'session' ? 'In Draft' : 'Library'}
                                </span>
                              </div>
                            </div>
                            <span className="font-mono text-[10.5px] text-ink-muted shrink-0 mt-0.5">
                              {isLinking ? 'Linking…' : cand.inlinePreview}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </motion.div>
              </div>
            )}
          </AnimatePresence>,
          document.body,
        )}

        {typeof document !== 'undefined' && createPortal(
          <AnimatePresence>
            {atCiteMenu.open && (
              <div
                data-at-cite-menu="true"
                data-testid="at-cite-popover"
                role="listbox"
                aria-label="Cite paper from draft or Library"
                style={{
                  position: 'fixed',
                  left: atCiteMenu.left,
                  top: atCiteMenu.top,
                  width: 348,
                  zIndex: 65,
                }}
              >
                <motion.div
                  initial={COUNCIL_MOTION.popoverSpring.initial}
                  animate={COUNCIL_MOTION.popoverSpring.animate}
                  exit={COUNCIL_MOTION.popoverSpring.exit}
                  transition={COUNCIL_MOTION.popoverSpring.transition}
                  className="popover-surface rounded-xl border border-hairline-strong p-1.5 flex flex-col gap-1"
                >
                  <div className="px-2 pt-1 pb-0.5 flex items-center justify-between gap-2 text-[11px] font-medium text-ink-muted">
                    <span className="inline-flex items-center gap-1.5">
                      <BookMarked className="w-3 h-3 text-accent" aria-hidden="true" />
                      <span>Cite paper{atCiteMenu.query ? ` matching “${atCiteMenu.query}”` : ''}</span>
                    </span>
                    <span className="font-mono text-[10px] text-ink-faint">↑↓ · Enter</span>
                  </div>

                  {atCiteError && (
                    <div className="mx-1 px-2 py-1 rounded-md bg-error-tint border border-error-border text-[11px] text-signal-error">
                      {atCiteError}
                    </div>
                  )}

                  <div className="max-h-60 overflow-y-auto space-y-0.5">
                    {atCiteCandidates.length === 0 ? (
                      <div className="px-2.5 py-3 text-[11.5px] text-ink-muted">
                        {atCiteMenu.query
                          ? `No sources or Library papers match "${atCiteMenu.query}".`
                          : 'Add papers to your Library or run research to cite with @.'}
                      </div>
                    ) : (
                      atCiteCandidates.map((cand, idx) => {
                        const isSelected = idx === atCiteMenu.selectedIndex;
                        const isLinking = linkingCandidateKey === cand.key;
                        return (
                          <button
                            key={cand.key}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            data-testid={`at-cite-option-${idx}`}
                            disabled={Boolean(linkingCandidateKey)}
                            onMouseDown={(e) => e.preventDefault()}
                            onMouseEnter={() => setAtCiteMenu((prev) => ({ ...prev, selectedIndex: idx }))}
                            onClick={() => void resolveAndInsertCandidate(cand, { from: atCiteMenu.rangeFrom, to: atCiteMenu.rangeTo })}
                            className={`w-full text-left px-2.5 py-2 rounded-lg transition-colors flex items-start justify-between gap-2 ${
                              isSelected ? 'bg-accent-tint text-ink' : 'hover:bg-recessed text-ink'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="text-[12px] font-medium text-ink line-clamp-1">{cand.title}</div>
                              <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[10.5px] text-ink-muted">
                                {cand.authors.length > 0 && (
                                  <span className="truncate max-w-[155px]">{cand.authors.slice(0, 2).join(', ')}</span>
                                )}
                                {cand.year && <span className="font-mono tabular-nums">{cand.year}</span>}
                                <span className="font-mono text-[10px] text-accent">
                                  {cand.sourceKind === 'session' ? 'Session' : 'Library'}
                                </span>
                              </div>
                            </div>
                            <span className="font-mono text-[10.5px] text-ink-muted shrink-0 mt-0.5">
                              {isLinking ? 'Linking…' : cand.inlinePreview}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </motion.div>
              </div>
            )}
          </AnimatePresence>,
          document.body,
        )}

        <AnimatePresence>
          {bubbleState.visible && (
            <div
              data-bubble-toolbar="true"
              style={{
                position: 'fixed', top: bubbleState.top, left: bubbleState.left, zIndex: 50,
                transform: bubbleState.flipBelow ? 'translate(-50%, 0%)' : 'translate(-50%, -100%)',
              }}
              className="max-w-[94vw]"
            >
              <motion.div
                data-testid="tiptap-bubble-menu"
                initial={{ opacity: 0, y: bubbleState.flipBelow ? -5 : 6, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: bubbleState.flipBelow ? -4 : 4, scale: 0.96 }}
                transition={COUNCIL_MOTION.springSnappy}
                className="bg-ink text-paper rounded-xl p-1.5 shadow-[var(--shadow-popover)] border border-paper/15 flex flex-col gap-1"
              >
                {showLinkInput ? (
                  <div className="flex items-center gap-1.5 px-1.5 py-0.5">
                    <input
                      type="url"
                      value={linkDraft}
                      onChange={(e) => setLinkDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') { e.preventDefault(); applyLink(); }
                        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setShowLinkInput(false); }
                      }}
                      placeholder="https://..."
                      autoFocus
                      className="w-44 bg-paper/10 text-paper placeholder:text-paper/50 text-[12px] px-2 py-1 rounded-md focus:outline-none"
                    />
                    <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={applyLink} className="px-2 py-1 text-[11.5px] font-medium bg-paper text-ink rounded-md">
                      Apply
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-1">
                      {onAskChatWithExcerpt && (
                        <>
                          <button
                            type="button"
                            data-testid="report-selection-ask-ai"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => handleAskChatAction('ask')}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-paper text-ink text-[11.5px] font-semibold hover:opacity-90 active:scale-[0.98] transition-all whitespace-nowrap cursor-pointer"
                          >
                            <MessageSquarePlus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>Ask AI</span>
                          </button>

                          {REPORT_CHAT_QUICK_ACTIONS.map((item) => (
                            <button
                              key={item.mode}
                              type="button"
                              data-testid={`report-selection-${item.mode}`}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => handleAskChatAction(item.mode)}
                              className="px-2 py-1 rounded-lg text-[11.5px] font-medium text-paper/85 hover:text-paper hover:bg-paper/15 transition-colors whitespace-nowrap cursor-pointer"
                            >
                              {item.label}
                            </button>
                          ))}
                        </>
                      )}

                      {!hideToolbar && (
                        <>
                          {onAskChatWithExcerpt && <span className="w-px h-4 bg-paper/20 mx-0.5" aria-hidden="true" />}
                          <div className="flex items-center gap-0.5">
                            {BUBBLE_FORMAT_BTNS.map(({ label, Icon, isActive, run }) => (
                              <IconBtn key={label} variant="bubble" active={isActive(editor)} onClick={() => run(editor, openBubbleLink)} label={label}>
                                <Icon className="w-3.5 h-3.5" />
                              </IconBtn>
                            ))}
                            <IconBtn
                              variant="bubble"
                              active={false}
                              onClick={() => insertFootnoteAtCursor()}
                              label="Insert Footnote"
                            >
                              <Superscript className="w-3.5 h-3.5" />
                            </IconBtn>
                            <IconBtn
                              variant="bubble"
                              active={showCitePicker}
                              onClick={() => {
                                setBubbleState((prev) => ({ ...prev, visible: false }));
                                editor.chain().focus().insertContent('@').run();
                              }}
                              label="Cite source (@)"
                            >
                              <BookMarked className="w-3.5 h-3.5" />
                            </IconBtn>
                          </div>
                        </>
                      )}
                    </div>

                    <div className="pt-1 border-t border-paper/15 flex flex-wrap items-center gap-1">
                      <span className="inline-flex items-center gap-1 px-1 text-[10px] font-mono uppercase tracking-[0.05em] text-paper/65 whitespace-nowrap">
                        <BrainResearchIcon className="w-3 h-3" aria-hidden="true" />
                        Edit inline
                      </span>
                      {COPILOT_ACTIONS.map((act) => (
                        <button
                          key={act.id}
                          type="button"
                          data-testid={`copilot-action-${act.id}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => void handleCopilotAction(act.id)}
                          className="px-2 py-0.5 rounded-md text-[11px] font-medium text-paper/90 hover:text-ink hover:bg-paper transition-colors whitespace-nowrap cursor-pointer"
                        >
                          {act.label}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {slashMenu.open && (
            <motion.div
              data-slash-menu="true"
              data-testid="tiptap-slash-menu"
              role="listbox"
              aria-label={slashMenu.mode === 'commands' ? 'Slash commands' : 'Insert citation'}
              initial={{ opacity: 0, y: 4, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 4, scale: 0.98 }}
              transition={COUNCIL_MOTION.springSnappy}
              style={{ position: 'fixed', top: slashMenu.top, left: slashMenu.left, width: 316, maxWidth: 'calc(100vw - 24px)' }}
              className="z-[100] popover-surface rounded-xl border border-hairline-strong p-1.5 space-y-1 shadow-xl"
            >
              {slashMenu.mode === 'commands' ? (
                <>
                  <div className="px-2.5 py-1 flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                    <span>Insert Block</span>
                    <button type="button" onClick={() => setSlashMenu((p) => ({ ...p, open: false }))} aria-label="Close slash menu" className="hover:text-ink">
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                  {filteredSlashCommands.length === 0 ? (
                    <div className="px-2.5 py-2 text-[12px] text-ink-muted">No matching slash commands.</div>
                  ) : (
                    filteredSlashCommands.map(({ id, command, label, desc, Icon }, idx) => (
                      <button
                        key={id}
                        type="button"
                        data-testid={`slash-cmd-${id}`}
                        role="option"
                        aria-selected={idx === slashMenu.selectedIndex}
                        onMouseEnter={() => setSlashMenu((p) => (p.selectedIndex === idx ? p : { ...p, selectedIndex: idx }))}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => executeSlashCommand(id)}
                        className={`w-full text-left px-2.5 py-2 rounded-lg transition-colors flex items-start gap-2.5 ${
                          idx === slashMenu.selectedIndex ? 'bg-accent-tint text-ink' : 'hover:bg-recessed text-ink-secondary'
                        }`}
                      >
                        <span className="mt-0.5 text-accent shrink-0"><Icon className="w-3.5 h-3.5" /></span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] font-semibold text-ink">{label}</span>
                            <span className="font-mono text-[10px] text-ink-muted">{command}</span>
                          </div>
                          <div className="text-[11px] text-ink-muted truncate">{desc}</div>
                        </div>
                      </button>
                    ))
                  )}
                </>
              ) : (
                <div className="space-y-1.5 p-1">
                  <div className="flex items-center gap-1.5">
                    <div className="relative flex-1">
                      <Search className="w-3 h-3 text-ink-faint absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={citeSearch}
                        onChange={(e) => setCiteSearch(e.target.value)}
                        placeholder="Search evidence, DOI, or library…"
                        autoFocus
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            setSlashMenu((p) => ({ ...p, open: false, mode: 'commands' }));
                          } else if (e.key === 'Enter' && filteredCiteEvidence.length > 0) {
                            e.preventDefault();
                            insertSlashCitation(filteredCiteEvidence[0].ev.id);
                          }
                        }}
                        className="w-full pl-7 pr-2 py-1 text-[12px] bg-desk border border-hairline rounded-lg text-ink focus:outline-none focus:border-accent"
                      />
                    </div>
                    <button type="button" onClick={() => setSlashMenu((p) => ({ ...p, open: false, mode: 'commands' }))} aria-label="Close cite search" className="p-1 text-ink-muted hover:text-ink">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="max-h-56 overflow-y-auto space-y-0.5">
                    {filteredCiteEvidence.map((entry) => <SlashEvidenceRow key={entry.ev.id} entry={entry} onSelect={insertSlashCitation} />)}

                    {searchingLibrary && (
                      <div className="px-2 py-1.5 text-[11px] text-ink-muted flex items-center gap-1.5">
                        <Loader2 className="w-3 h-3 council-spinner-step" />
                        Searching Global Library…
                      </div>
                    )}

                    {libraryHits.length > 0 && (
                      <>
                        <div className="px-2 pt-1.5 text-[10px] font-mono uppercase tracking-[0.05em] text-ink-faint">Global Library Passages</div>
                        {libraryHits.map((hit, idx) => <SlashLibraryHitRow key={`${hit.docId}-${idx}`} hit={hit} onSelect={insertLibraryHitQuote} />)}
                      </>
                    )}
                  </div>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
        )}

        {activeDriftPopover && (
          <TermDriftPopover
            warning={activeDriftPopover.warning}
            anchorRect={activeDriftPopover.anchorRect}
            onInsertQualifier={handleInsertDriftQualifier}
            onIgnoreSentence={handleIgnoreDriftSentence}
            onOpenSourcePdf={handleOpenDriftSourcePdf}
            onClose={() => setActiveDriftPopover(null)}
            onPointerEnterPopover={() => {
              if (driftHoverCloseTimerRef.current !== null) {
                window.clearTimeout(driftHoverCloseTimerRef.current);
                driftHoverCloseTimerRef.current = null;
              }
            }}
            onPointerLeavePopover={() => {
              if (activeDriftPopover.pinned) return;
              driftHoverCloseTimerRef.current = window.setTimeout(() => {
                setActiveDriftPopover(null);
                driftHoverCloseTimerRef.current = null;
              }, 220);
            }}
          />
        )}

        {activeQuoteGuardPopover && (
          <QuoteGuardPopover
            target={activeQuoteGuardPopover}
            onRestoreExactQuote={handleRestoreExactQuote}
            onConvertToParaphrase={handleConvertToParaphrase}
            onWrapInQuotesAndCite={handleWrapInQuotesAndCite}
            onDismiss={handleDismissQuoteGuardHit}
            onOpenSourcePdf={handleOpenQuoteGuardSourcePdf}
            onClose={() => setActiveQuoteGuardPopover(null)}
          />
        )}
      </div>
      </ScholarlyRegistryContext.Provider>
    </EvidenceRegistryContext.Provider>
  );
});
