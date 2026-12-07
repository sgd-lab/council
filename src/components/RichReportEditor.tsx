import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EditorContent, useEditor } from '@tiptap/react';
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
  Link2,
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
  Sigma,
  Sparkles,
  Table2,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type {
  CitationCheck,
  CitationVerdict,
  CopilotActionKind,
  EvidenceRecord,
} from '../council/types';
import {
  extractCitationOrdinal,
  extractSourceLabel,
  markdownToTiptapHtml,
  tiptapJsonToMarkdown,
  type TiptapNodeJSON,
} from '../council/markdownBridge';
import { councilClient, type LibraryHit } from '../council/client';
import { isSafeExternalUrl } from '../council/protocol';
import { COUNCIL_MOTION } from '../design/motion';
import {
  EvidenceCitationExtension,
  EvidenceRegistryContext,
} from './EvidenceCitationExtension';
import {
  CouncilFigureExtension,
  CouncilVisualExtension,
} from './ReportVisualExtensions';
import {
  ReportBlockMath,
  ReportCalloutBlockquote,
  ReportInlineMath,
} from './ReportMathExtension';
import { InlineDiffBanner, type InlineDiffProposal } from './InlineDiffBanner';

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
  verdictMap: Map<string, CitationVerdict>;
  citationMap: Map<string, CitationCheck>;
  activeEvidenceId: string | null;
  fontStyle: 'serif' | 'sans';
  textScale: 'compact' | 'standard' | 'large';
  hideToolbar?: boolean;
  scopedDocIds?: string[];
  onChangeMarkdown: (nextMarkdown: string) => void;
  onInspectEvidence: (evId: string) => void;
  onSaveShortcut: () => void;
  onRequestInsertMatrix?: () => string | null;
  onAskChatWithExcerpt?: (payload: ReportExcerptPayload) => void;
  editorContainerRef?: React.RefObject<HTMLDivElement | null>;
}

const REPORT_CHAT_QUICK_ACTIONS: Array<{
  mode: Exclude<ReportExcerptActionMode, 'ask'>;
  label: string;
}> = [
  { mode: 'explain', label: 'Explain' },
  { mode: 'verify', label: 'Verify' },
  { mode: 'simplify', label: 'Simplify' },
  { mode: 'challenge', label: 'Challenge' },
];

const COPILOT_ACTIONS: Array<{ id: CopilotActionKind; label: string }> = [
  { id: 'verify_claim', label: 'Verify' },
  { id: 'find_citations', label: 'Cite' },
  { id: 'tighten', label: 'Tighten' },
  { id: 'academic_tone', label: 'Academic' },
  { id: 'check_units_scope', label: 'Units' },
  { id: 'counter_argument', label: 'Counter-Evidence' },
];

function findNearestPrecedingHeading(
  doc: {
    nodesBetween: (
      from: number,
      to: number,
      f: (node: { type: { name: string }; attrs?: Record<string, unknown>; textContent: string }) => boolean | void,
    ) => void;
  },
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

type SlashCommandId = 'cite' | 'matrix' | 'figure' | 'equation' | 'callout';

const SLASH_COMMANDS: Array<{
  id: SlashCommandId;
  command: string;
  label: string;
  desc: string;
}> = [
  {
    id: 'cite',
    command: '/cite',
    label: 'Cite Source',
    desc: 'Fuzzy search session evidence, DOI, or Global Library',
  },
  {
    id: 'matrix',
    command: '/matrix',
    label: 'Extraction Matrix',
    desc: 'Insert structured Extraction Matrix table',
  },
  {
    id: 'figure',
    command: '/figure',
    label: 'Data-Bound Figure',
    desc: 'Insert ECharts publication chart template',
  },
  {
    id: 'equation',
    command: '/equation',
    label: 'KaTeX Equation',
    desc: 'Insert display mathematical formula block',
  },
  {
    id: 'callout',
    command: '/callout',
    label: 'Archival Callout',
    desc: 'Insert editorial note or methodological callout',
  },
];

export const RichReportEditor = memo(function RichReportEditor({
  sessionId,
  revision,
  markdown,
  evidence,
  verdictMap,
  citationMap,
  activeEvidenceId,
  fontStyle,
  textScale,
  hideToolbar = false,
  scopedDocIds,
  onChangeMarkdown,
  onInspectEvidence,
  onSaveShortcut,
  onRequestInsertMatrix,
  onAskChatWithExcerpt,
  editorContainerRef,
}: RichReportEditorProps) {
  const [showCitePicker, setShowCitePicker] = useState(false);
  const [citePickerQuery, setCitePickerQuery] = useState('');
  const [citePopoverPos, setCitePopoverPos] = useState<{
    left: number;
    top: number;
    width: number;
    flipAbove: boolean;
  } | null>(null);
  const [bubbleState, setBubbleState] = useState<{
    visible: boolean;
    top: number;
    left: number;
    flipBelow: boolean;
    from: number;
    to: number;
    selectedText: string;
    sectionHeading?: string;
  }>({
    visible: false,
    top: 0,
    left: 0,
    flipBelow: false,
    from: 0,
    to: 0,
    selectedText: '',
  });
  const [showLinkInput, setShowLinkInput] = useState(false);
  const [linkDraft, setLinkDraft] = useState('');

  // Copilot state
  const [copilotBusyAction, setCopilotBusyAction] = useState<CopilotActionKind | null>(null);
  const [copilotError, setCopilotError] = useState<string | null>(null);
  const [copilotDiff, setCopilotDiff] = useState<{
    proposal: InlineDiffProposal;
    from: number;
    to: number;
  } | null>(null);

  // Slash command menu state
  const [slashMenu, setSlashMenu] = useState<{
    open: boolean;
    top: number;
    left: number;
    query: string;
    rangeFrom: number;
    rangeTo: number;
    selectedIndex: number;
    mode: 'commands' | 'cite';
  }>({
    open: false,
    top: 0,
    left: 0,
    query: '',
    rangeFrom: 0,
    rangeTo: 0,
    selectedIndex: 0,
    mode: 'commands',
  });
  const [citeSearch, setCiteSearch] = useState('');
  const [libraryHits, setLibraryHits] = useState<LibraryHit[]>([]);
  const [searchingLibrary, setSearchingLibrary] = useState(false);

  const lastEmittedMarkdownRef = useRef<string>(markdown);
  const baselineSerializedRef = useRef<string | null>(null);
  const lastSyncKeyRef = useRef<string>(`${sessionId}:${revision}`);
  const onChangeRef = useRef(onChangeMarkdown);
  const onSaveRef = useRef(onSaveShortcut);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const citeBtnRef = useRef<HTMLButtonElement>(null);
  const citePopoverRef = useRef<HTMLDivElement>(null);
  const citeFilterInputRef = useRef<HTMLInputElement>(null);

  onChangeRef.current = onChangeMarkdown;
  onSaveRef.current = onSaveShortcut;

  const evidenceMap = useMemo(
    () => new Map(evidence.map((e) => [e.id, e])),
    [evidence],
  );

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        blockquote: false,
        code: {
          HTMLAttributes: {
            spellcheck: 'false',
          },
        },
        codeBlock: {
          HTMLAttributes: {
            spellcheck: 'false',
          },
        },
        link: {
          openOnClick: false,
          HTMLAttributes: {
            rel: 'noopener noreferrer',
            target: '_blank',
          },
        },
      }),
      ReportCalloutBlockquote,
      ReportBlockMath,
      ReportInlineMath,
      TableKit.configure({
        table: { resizable: false },
      }),
      Placeholder.configure({
        placeholder: 'Click anywhere to begin writing, or type / for commands…',
      }),
      Typography,
      EvidenceCitationExtension,
      CouncilVisualExtension,
      CouncilFigureExtension,
    ],
    content: markdownToTiptapHtml(markdown),
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': 'Formatted research report editor',
        spellcheck: 'true',
      },
      handleKeyDown: (_view, event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
          event.preventDefault();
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
      const serialized = tiptapJsonToMarkdown(ed.getJSON() as TiptapNodeJSON);
      if (serialized !== baselineSerializedRef.current) {
        baselineSerializedRef.current = null;
        lastEmittedMarkdownRef.current = serialized;
        onChangeRef.current(serialized);
      }

      // Detect `/` slash command trigger at caret
      const { from, empty } = ed.state.selection;
      if (empty && !ed.isActive('codeBlock')) {
        const $pos = ed.state.doc.resolve(from);
        const textBefore = $pos.parent.textBetween(0, $pos.parentOffset, undefined, '\ufffc');
        const match = textBefore.match(/(?:^|\s)(\/[a-zA-Z0-9_-]*)$/);
        if (match) {
          const token = match[1];
          const rangeFrom = from - token.length;
          const coords = ed.view.coordsAtPos(from);
          const menuWidth = 300;
          const left = Math.max(16, Math.min(window.innerWidth - menuWidth - 16, coords.left));
          const top = Math.min(window.innerHeight - 280, coords.bottom + 6);
          setSlashMenu((prev) => ({
            open: true,
            top,
            left,
            query: token.slice(1).toLowerCase(),
            rangeFrom,
            rangeTo: from,
            selectedIndex: 0,
            mode: prev.mode === 'cite' && token.toLowerCase().startsWith('/cite') ? 'cite' : 'commands',
          }));
          return;
        }
      }
      setSlashMenu((prev) => (prev.open ? { ...prev, open: false, mode: 'commands' } : prev));
    },
    onSelectionUpdate: ({ editor: ed }) => {
      const { from, to, empty } = ed.state.selection;
      const selectedText = empty ? '' : ed.state.doc.textBetween(from, to, ' ').trim();
      if (
        empty ||
        !selectedText ||
        ed.isActive('codeBlock') ||
        ed.isActive('evidenceCitation') ||
        ed.isActive('reportBlockMath') ||
        ed.isActive('reportInlineMath') ||
        ed.isActive('councilVisual') ||
        ed.isActive('councilFigure')
      ) {
        setBubbleState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        setShowLinkInput(false);
        return;
      }
      const domSel = window.getSelection();
      if (!domSel || domSel.rangeCount === 0) return;
      const range = domSel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      const barHalf = Math.min(310, (window.innerWidth - 24) / 2);
      const clampedLeft = Math.max(
        barHalf + 12,
        Math.min(window.innerWidth - barHalf - 12, rect.left + rect.width / 2),
      );
      const flipBelow = rect.top < 120;
      const top = flipBelow
        ? Math.min(window.innerHeight - 108, rect.bottom + 10)
        : Math.max(12, rect.top - 10);
      const sectionHeading = findNearestPrecedingHeading(ed.state.doc, from);
      setBubbleState({
        visible: true,
        top,
        left: clampedLeft,
        flipBelow,
        from,
        to,
        selectedText,
        sectionHeading,
      });
    },
    onBlur: ({ event }) => {
      const related = event.relatedTarget as HTMLElement | null;
      if (related && related.closest('[data-bubble-toolbar="true"]')) return;
      if (related && related.closest('[data-slash-menu="true"]')) return;
      setBubbleState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
    },
  });

  useEffect(() => {
    if (!editor) return;
    const nextSyncKey = `${sessionId}:${revision}`;
    const externalChanged =
      nextSyncKey !== lastSyncKeyRef.current || markdown !== lastEmittedMarkdownRef.current;

    if (externalChanged) {
      lastSyncKeyRef.current = nextSyncKey;
      lastEmittedMarkdownRef.current = markdown;
      editor.commands.setContent(markdownToTiptapHtml(markdown), { emitUpdate: false });
      baselineSerializedRef.current = tiptapJsonToMarkdown(editor.getJSON() as TiptapNodeJSON);
    }
  }, [editor, sessionId, revision, markdown]);

  // Portal-anchored viewport positioning + outside-click / Escape dismissal for Cite source popover
  const updateCitePopoverPosition = useCallback(() => {
    const btn = citeBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - 24);
    const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.left));
    const spaceBelow = window.innerHeight - rect.bottom;
    const flipAbove = spaceBelow < 280 && rect.top > spaceBelow;
    const top = flipAbove ? rect.top - 6 : rect.bottom + 6;
    setCitePopoverPos({ left, top, width, flipAbove });
  }, []);

  useEffect(() => {
    if (!showCitePicker) {
      setCitePopoverPos(null);
      return;
    }
    setCitePickerQuery('');
    updateCitePopoverPosition();
    const rafId = window.requestAnimationFrame(() => {
      citeFilterInputRef.current?.focus();
    });

    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (citePopoverRef.current?.contains(target)) return;
      if (citeBtnRef.current?.contains(target)) return;
      setShowCitePicker(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowCitePicker(false);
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
    if (!q) return evidence;
    return evidence.filter((ev) => {
      const ordinal = String(extractCitationOrdinal(ev.id)).toLowerCase();
      return (
        ev.title.toLowerCase().includes(q) ||
        ev.url.toLowerCase().includes(q) ||
        ev.provider.toLowerCase().includes(q) ||
        ev.id.toLowerCase().includes(q) ||
        ordinal.includes(q) ||
        (ev.doi?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [evidence, citePickerQuery]);

  // Fuzzy library search when `/cite` sub-mode is active
  useEffect(() => {
    if (!slashMenu.open || slashMenu.mode !== 'cite') return;
    const q = citeSearch.trim();
    if (q.length < 2) {
      setLibraryHits([]);
      return;
    }
    let cancelled = false;
    setSearchingLibrary(true);
    const timer = window.setTimeout(() => {
      councilClient
        .searchLibrary({ query: q, topK: 5, scopedDocIds, councilId: sessionId })
        .then((res) => {
          if (!cancelled) setLibraryHits(res.hits ?? []);
        })
        .catch(() => {
          if (!cancelled) setLibraryHits([]);
        })
        .finally(() => {
          if (!cancelled) setSearchingLibrary(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [slashMenu.open, slashMenu.mode, citeSearch, scopedDocIds, sessionId]);

  const filteredSlashCommands = useMemo(() => {
    const q = slashMenu.query.trim().toLowerCase();
    if (!q) return SLASH_COMMANDS;
    return SLASH_COMMANDS.filter(
      (c) =>
        c.id.includes(q) ||
        c.command.includes(q) ||
        c.label.toLowerCase().includes(q),
    );
  }, [slashMenu.query]);

  const filteredCiteEvidence = useMemo(() => {
    const q = citeSearch.trim().toLowerCase();
    if (!q) return evidence.slice(0, 8);
    return evidence
      .filter(
        (ev) =>
          ev.title.toLowerCase().includes(q) ||
          ev.id.toLowerCase().includes(q) ||
          (ev.doi?.toLowerCase().includes(q) ?? false) ||
          (ev.authors?.some((a) => a.toLowerCase().includes(q)) ?? false),
      )
      .slice(0, 8);
  }, [evidence, citeSearch]);

  const clearSlashRange = () => {
    if (!editor) return;
    editor
      .chain()
      .focus()
      .deleteRange({ from: slashMenu.rangeFrom, to: slashMenu.rangeTo })
      .run();
  };

  const executeSlashCommand = (cmdId: SlashCommandId) => {
    if (!editor) return;
    if (cmdId === 'cite') {
      setCiteSearch('');
      setSlashMenu((prev) => ({ ...prev, mode: 'cite' }));
      return;
    }
    clearSlashRange();
    setSlashMenu((prev) => ({ ...prev, open: false, mode: 'commands' }));

    if (cmdId === 'equation') {
      editor
        .chain()
        .focus()
        .insertContent({
          type: 'reportBlockMath',
          attrs: { latex: '\\Delta E = \\sum_{i=1}^{n} w_i x_i' },
        })
        .run();
      return;
    }

    if (cmdId === 'callout') {
      editor
        .chain()
        .focus()
        .insertContent(
          '<blockquote><p><strong>Methodological Note:</strong> Summarize key boundary conditions, scope caveats, or primary evidence constraints here.</p></blockquote>',
        )
        .run();
      return;
    }

    if (cmdId === 'matrix') {
      const matrixMd = onRequestInsertMatrix?.();
      if (matrixMd) {
        editor.chain().focus().insertContent(markdownToTiptapHtml(matrixMd)).run();
      } else {
        editor.chain().focus().insertTable({ rows: 3, cols: 4, withHeaderRow: true }).run();
      }
      return;
    }

    if (cmdId === 'figure') {
      const sampleIds = evidence.slice(0, 2).map((e) => e.id);
      const spec = {
        kind: 'echarts',
        title: 'Evidence-Bound Quantitative Comparison',
        subtitle: 'Replace series values with verified table/matrix observations',
        sourceIds: sampleIds,
        option: {
          xAxis: { type: 'category', data: ['Baseline', '2026', '2028'] },
          yAxis: { type: 'value' },
          series: [{ name: 'Primary Metric', type: 'bar', data: [10, 18, 27] }],
        },
      };
      const blockMd = `\n\n\`\`\`council-visual\n${JSON.stringify(spec, null, 2)}\n\`\`\`\n\n`;
      editor.chain().focus().insertContent(markdownToTiptapHtml(blockMd)).run();
    }
  };

  const insertSlashCitation = (evId: string) => {
    if (!editor) return;
    editor
      .chain()
      .focus()
      .deleteRange({ from: slashMenu.rangeFrom, to: slashMenu.rangeTo })
      .insertContent([
        { type: 'evidenceCitation', attrs: { evId } },
        { type: 'text', text: ' ' },
      ])
      .run();
    setSlashMenu((prev) => ({ ...prev, open: false, mode: 'commands' }));
  };

  const insertLibraryHitQuote = (hit: LibraryHit) => {
    if (!editor) return;
    const excerpt = hit.text.slice(0, 180).trim();
    const label = hit.docTitle || hit.docId;
    const pageTag = hit.pageNumber ?? hit.page;
    editor
      .chain()
      .focus()
      .deleteRange({ from: slashMenu.rangeFrom, to: slashMenu.rangeTo })
      .insertContent(
        ` “${excerpt}” (${label}${pageTag ? `, p.${pageTag}` : ''}) `,
      )
      .run();
    setSlashMenu((prev) => ({ ...prev, open: false, mode: 'commands' }));
  };

  const insertCitation = (evId: string) => {
    if (!editor) return;
    editor
      .chain()
      .focus()
      .insertContent([
        { type: 'text', text: ' ' },
        { type: 'evidenceCitation', attrs: { evId } },
      ])
      .run();
    setShowCitePicker(false);
  };

  const applyLink = () => {
    if (!editor) return;
    const trimmed = linkDraft.trim();
    if (!trimmed) {
      editor.chain().focus().unsetLink().run();
    } else if (isSafeExternalUrl(trimmed)) {
      editor.chain().focus().extendMarkRange('link').setLink({ href: trimmed }).run();
    }
    setShowLinkInput(false);
    setLinkDraft('');
  };

  const handleAskChatAction = (mode: ReportExcerptActionMode) => {
    if (!bubbleState.selectedText) return;
    const payload: ReportExcerptPayload = {
      text: bubbleState.selectedText,
      sectionHeading: bubbleState.sectionHeading,
      mode,
    };
    setBubbleState((prev) => ({ ...prev, visible: false }));
    setShowLinkInput(false);
    onAskChatWithExcerpt?.(payload);
  };

  const handleCopilotAction = async (action: CopilotActionKind) => {
    if (!editor || copilotBusyAction || !bubbleState.selectedText) return;
    const { from, to, selectedText } = bubbleState;
    const surroundingContext = editor.state.doc
      .textBetween(Math.max(0, from - 360), Math.min(editor.state.doc.content.size, to + 360), '\n')
      .trim();

    setCopilotBusyAction(action);
    setCopilotError(null);
    setBubbleState((prev) => ({ ...prev, visible: false }));
    try {
      const res = await councilClient.runCopilotAssist(sessionId, {
        action,
        selectedText,
        surroundingContext,
        scopedDocIds: scopedDocIds && scopedDocIds.length > 0 ? scopedDocIds : undefined,
      });
      const r = res.result;
      const actionLabel =
        COPILOT_ACTIONS.find((a) => a.id === action)?.label ?? 'Writing Copilot';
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
      setCopilotError(
        err instanceof Error ? err.message : 'Writing copilot request failed.',
      );
    } finally {
      setCopilotBusyAction(null);
    }
  };

  const handleAcceptCopilotDiff = (proposal: InlineDiffProposal) => {
    if (!editor || !copilotDiff) return;
    const html = markdownToTiptapHtml(proposal.proposedText).replace(/^<p>([\s\S]*)<\/p>$/i, '$1');
    editor
      .chain()
      .focus()
      .setTextSelection({ from: copilotDiff.from, to: copilotDiff.to })
      .insertContent(html)
      .run();
    setCopilotDiff(null);
  };

  const proseSizeClass =
    textScale === 'compact'
      ? 'text-[14.5px] leading-[1.68]'
      : textScale === 'large'
        ? 'text-[17px] leading-[1.82]'
        : 'text-[15.5px] leading-[1.76]';

  const proseFontStyle =
    fontStyle === 'serif'
      ? { fontFamily: 'var(--font-serif)' }
      : { fontFamily: 'var(--font-sans)' };

  const registryValue = useMemo(
    () => ({
      evidenceMap,
      verdictMap,
      citationMap,
      activeEvidenceId,
      onInspectEvidence,
    }),
    [evidenceMap, verdictMap, citationMap, activeEvidenceId, onInspectEvidence],
  );

  if (!editor) return null;

  const inTable = editor.isActive('table');

  return (
    <EvidenceRegistryContext.Provider value={registryValue}>
      <div ref={wrapperRef} className="relative">
        {!hideToolbar && (
          <div
            aria-label="Direct formatting tools"
            className="print-hide mb-4 pb-3 border-b border-hairline flex flex-wrap items-center justify-between gap-2"
          >
            <div className="flex flex-wrap items-center gap-0.5">
              <ToolbarBtn
                active={editor.isFocused && editor.isActive('heading', { level: 1 })}
                onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
                label="Title (H1)"
              >
                <Heading1 className="w-3.5 h-3.5" />
              </ToolbarBtn>
              <ToolbarBtn
                active={editor.isFocused && editor.isActive('heading', { level: 2 })}
                onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
                label="Section Heading (H2)"
              >
                <Heading2 className="w-3.5 h-3.5" />
              </ToolbarBtn>
              <ToolbarBtn
                active={editor.isFocused && editor.isActive('heading', { level: 3 })}
                onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
                label="Subheading (H3)"
              >
                <Heading3 className="w-3.5 h-3.5" />
              </ToolbarBtn>

              <span className="w-px h-4 bg-hairline-strong mx-1.5" aria-hidden="true" />

              <ToolbarBtn
                active={editor.isFocused && editor.isActive('bold')}
                onClick={() => editor.chain().focus().toggleBold().run()}
                label="Bold"
              >
                <Bold className="w-3.5 h-3.5" />
              </ToolbarBtn>
              <ToolbarBtn
                active={editor.isFocused && editor.isActive('italic')}
                onClick={() => editor.chain().focus().toggleItalic().run()}
                label="Italic"
              >
                <Italic className="w-3.5 h-3.5" />
              </ToolbarBtn>
              <ToolbarBtn
                active={editor.isFocused && editor.isActive('code')}
                onClick={() => editor.chain().focus().toggleCode().run()}
                label="Inline code"
              >
                <Code className="w-3.5 h-3.5" />
              </ToolbarBtn>

              <span className="w-px h-4 bg-hairline-strong mx-1.5" aria-hidden="true" />

              <ToolbarBtn
                active={editor.isFocused && editor.isActive('bulletList')}
                onClick={() => editor.chain().focus().toggleBulletList().run()}
                label="Bullet list"
              >
                <List className="w-3.5 h-3.5" />
              </ToolbarBtn>
              <ToolbarBtn
                active={editor.isFocused && editor.isActive('orderedList')}
                onClick={() => editor.chain().focus().toggleOrderedList().run()}
                label="Numbered list"
              >
                <ListOrdered className="w-3.5 h-3.5" />
              </ToolbarBtn>
              <ToolbarBtn
                active={editor.isFocused && editor.isActive('blockquote')}
                onClick={() => editor.chain().focus().toggleBlockquote().run()}
                label="Pull quote"
              >
                <Quote className="w-3.5 h-3.5" />
              </ToolbarBtn>
              <ToolbarBtn
                active={editor.isFocused && editor.isActive('table')}
                onClick={() =>
                  editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
                }
                label="Insert table"
              >
                <Table2 className="w-3.5 h-3.5" />
              </ToolbarBtn>
              <ToolbarBtn
                active={editor.isFocused && editor.isActive('reportBlockMath')}
                onClick={() =>
                  editor
                    .chain()
                    .focus()
                    .insertContent({
                      type: 'reportBlockMath',
                      attrs: { latex: 'E = mc^2' },
                    })
                    .run()
                }
                label="Insert equation"
              >
                <Sigma className="w-3.5 h-3.5" />
              </ToolbarBtn>

              <span className="w-px h-4 bg-hairline-strong mx-1.5" aria-hidden="true" />

              <ToolbarBtn
                active={false}
                disabled={!editor.can().undo()}
                onClick={() => editor.chain().focus().undo().run()}
                label="Undo"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </ToolbarBtn>
              <ToolbarBtn
                active={false}
                disabled={!editor.can().redo()}
                onClick={() => editor.chain().focus().redo().run()}
                label="Redo"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </ToolbarBtn>
            </div>

            <div className="flex items-center gap-2">
              {evidence.length > 0 && (
                <div className="relative">
                  <button
                    ref={citeBtnRef}
                    type="button"
                    data-testid="cite-source-trigger"
                    onClick={() => setShowCitePicker((v) => !v)}
                    aria-expanded={showCitePicker}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-medium border transition-colors whitespace-nowrap ${
                      showCitePicker
                        ? 'bg-ink text-paper border-ink'
                        : 'bg-recessed text-ink-secondary border-hairline hover:bg-elevated hover:border-hairline-strong hover:text-ink'
                    }`}
                  >
                    <BookMarked className="w-3.5 h-3.5" aria-hidden="true" />
                    Cite source
                  </button>
                </div>
              )}
              <span className="hidden sm:inline text-[11px] text-ink-faint whitespace-nowrap">
                Select text to Ask AI or Edit · Type <kbd className="kbd-keycap">/</kbd>
              </span>
            </div>
          </div>
        )}

        {/* Tiptap Table Editing Micro-Bar */}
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
              <span className="font-mono text-[10.5px] uppercase tracking-[0.05em] text-ink-muted mr-1">
                Table
              </span>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().addRowAfter().run()}
                className="btn-subtle inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px]"
              >
                <Rows2 className="w-3 h-3" aria-hidden="true" />
                <Plus className="w-2.5 h-2.5" aria-hidden="true" />
                Row
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().deleteRow().run()}
                className="btn-subtle inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px]"
              >
                <Minus className="w-2.5 h-2.5" aria-hidden="true" />
                Row
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().addColumnAfter().run()}
                className="btn-subtle inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px]"
              >
                <Columns2 className="w-3 h-3" aria-hidden="true" />
                <Plus className="w-2.5 h-2.5" aria-hidden="true" />
                Col
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().deleteColumn().run()}
                className="btn-subtle inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px]"
              >
                <Minus className="w-2.5 h-2.5" aria-hidden="true" />
                Col
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().deleteTable().run()}
                className="ml-auto inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] text-signal-error hover:bg-error-tint transition-colors"
              >
                <Trash2 className="w-3 h-3" aria-hidden="true" />
                Delete Table
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Copilot Loading / Error / Tracked Diff Banner */}
        <AnimatePresence>
          {copilotBusyAction && (
            <motion.div
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              className="print-hide mb-4 rounded-xl border border-hairline bg-desk px-3.5 py-2.5 flex items-center gap-2 text-[12px] text-ink-secondary"
            >
              <Loader2 className="w-3.5 h-3.5 animate-spin text-accent shrink-0" aria-hidden="true" />
              <span>
                Running grounded Copilot ({COPILOT_ACTIONS.find((a) => a.id === copilotBusyAction)?.label})…
              </span>
            </motion.div>
          )}
        </AnimatePresence>

        {copilotError && (
          <div
            role="alert"
            className="print-hide mb-4 rounded-xl border border-error-border bg-error-tint px-3.5 py-2 text-[12px] text-signal-error flex items-center justify-between gap-2"
          >
            <span>{copilotError}</span>
            <button type="button" onClick={() => setCopilotError(null)} aria-label="Dismiss error">
              <X className="w-3.5 h-3.5" />
            </button>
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
          className={`council-prose ${fontStyle === 'sans' ? 'prose-sans' : 'prose-serif'} ${proseSizeClass}`}
          style={proseFontStyle}
        >
          <EditorContent editor={editor} />
        </div>

        {/* Portal-rendered Cite Source Popover (viewport-clamped, never clips left/right/bottom) */}
        {typeof document !== 'undefined' &&
          createPortal(
            <AnimatePresence>
              {showCitePicker && citePopoverPos && (
                <div
                  ref={citePopoverRef}
                  data-testid="cite-source-popover"
                  style={{
                    position: 'fixed',
                    left: citePopoverPos.left,
                    top: citePopoverPos.top,
                    width: citePopoverPos.width,
                    transform: citePopoverPos.flipAbove ? 'translateY(-100%)' : undefined,
                    zIndex: 60,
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
                      <span>Insert inline citation</span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[10px] tabular-nums text-ink-faint">
                          {filteredCitePickerEvidence.length} of {evidence.length} sources
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowCitePicker(false)}
                          aria-label="Close citation picker"
                          className="p-0.5 rounded hover:text-ink hover:bg-recessed transition-colors"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="px-1 pb-0.5">
                      <div className="relative">
                        <Search
                          className="w-3.5 h-3.5 text-ink-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                          aria-hidden="true"
                        />
                        <input
                          ref={citeFilterInputRef}
                          type="text"
                          value={citePickerQuery}
                          onChange={(e) => setCitePickerQuery(e.target.value)}
                          placeholder="Search sources…"
                          aria-label="Search sources"
                          data-testid="cite-source-search-input"
                          className="w-full pl-8 pr-7 py-1.5 text-[12px] bg-desk border border-hairline rounded-lg text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent transition-colors"
                        />
                        {citePickerQuery && (
                          <button
                            type="button"
                            onClick={() => setCitePickerQuery('')}
                            aria-label="Clear source filter"
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-faint hover:text-ink"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="max-h-60 overflow-y-auto space-y-0.5">
                      {filteredCitePickerEvidence.length === 0 ? (
                        <div className="px-2.5 py-4 text-center text-[11.5px] text-ink-muted">
                          No sources match &ldquo;{citePickerQuery.trim()}&rdquo;.
                        </div>
                      ) : (
                        filteredCitePickerEvidence.map((ev) => {
                          const label = extractSourceLabel(ev.url, ev.title, ev.provider);
                          const num = extractCitationOrdinal(ev.id);
                          return (
                            <button
                              key={ev.id}
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => insertCitation(ev.id)}
                              className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-recessed transition-colors flex items-start gap-2.5"
                            >
                              <span className="font-mono text-[10.5px] tabular-nums px-1.5 py-0.5 rounded bg-desk border border-hairline text-ink shrink-0 mt-0.5">
                                {num}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="text-[12px] font-medium text-ink line-clamp-1">
                                  {ev.title}
                                </div>
                                <div className="text-[11px] text-ink-muted truncate">
                                  {label} · {ev.provider}
                                </div>
                              </div>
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

        {/* Notion-Grade 2-Tier Selection Bubble Menu: Row 1 Ask Council AI + Formatting, Row 2 Inline Edit Copilot */}
        <AnimatePresence>
          {bubbleState.visible && (
            <div
              data-bubble-toolbar="true"
              style={{
                position: 'fixed',
                top: bubbleState.top,
                left: bubbleState.left,
                transform: bubbleState.flipBelow
                  ? 'translate(-50%, 0%)'
                  : 'translate(-50%, -100%)',
                zIndex: 50,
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
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          applyLink();
                        }
                        if (e.key === 'Escape') {
                          setShowLinkInput(false);
                        }
                      }}
                      placeholder="https://..."
                      autoFocus
                      className="w-44 bg-paper/10 text-paper placeholder:text-paper/50 text-[12px] px-2 py-1 rounded-md focus:outline-none"
                    />
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={applyLink}
                      className="px-2 py-1 text-[11.5px] font-medium bg-paper text-ink rounded-md"
                    >
                      Apply
                    </button>
                  </div>
                ) : (
                  <>
                    {/* Row 1: Ask Council AI (Hero Action) + 1-Click Research Actions + Compact Formatting */}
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
                          {onAskChatWithExcerpt && (
                            <span className="w-px h-4 bg-paper/20 mx-0.5" aria-hidden="true" />
                          )}
                          <div className="flex items-center gap-0.5">
                            <BubbleBtn
                              active={editor.isActive('bold')}
                              onClick={() => editor.chain().focus().toggleBold().run()}
                              label="Bold"
                            >
                              <Bold className="w-3.5 h-3.5" />
                            </BubbleBtn>
                            <BubbleBtn
                              active={editor.isActive('italic')}
                              onClick={() => editor.chain().focus().toggleItalic().run()}
                              label="Italic"
                            >
                              <Italic className="w-3.5 h-3.5" />
                            </BubbleBtn>
                            <BubbleBtn
                              active={editor.isActive('code')}
                              onClick={() => editor.chain().focus().toggleCode().run()}
                              label="Inline code"
                            >
                              <Code className="w-3.5 h-3.5" />
                            </BubbleBtn>
                            <BubbleBtn
                              active={editor.isActive('heading', { level: 2 })}
                              onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
                              label="Heading 2"
                            >
                              <Heading2 className="w-3.5 h-3.5" />
                            </BubbleBtn>
                            <BubbleBtn
                              active={editor.isActive('blockquote')}
                              onClick={() => editor.chain().focus().toggleBlockquote().run()}
                              label="Quote"
                            >
                              <Quote className="w-3.5 h-3.5" />
                            </BubbleBtn>
                            <BubbleBtn
                              active={editor.isActive('link')}
                              onClick={() => {
                                const prev = editor.getAttributes('link').href ?? '';
                                setLinkDraft(typeof prev === 'string' ? prev : '');
                                setShowLinkInput(true);
                              }}
                              label="Add link"
                            >
                              <Link2 className="w-3.5 h-3.5" />
                            </BubbleBtn>
                          </div>
                        </>
                      )}
                    </div>

                    {/* Row 2: Inline Document Edit (Copilot Diff Actions) */}
                    <div className="pt-1 border-t border-paper/15 flex flex-wrap items-center gap-1">
                      <span className="inline-flex items-center gap-1 px-1 text-[10px] font-mono uppercase tracking-[0.05em] text-paper/65 whitespace-nowrap">
                        <Sparkles className="w-3 h-3" aria-hidden="true" />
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

        {/* `/` Slash Command Menu */}
        <AnimatePresence>
          {slashMenu.open && (
            <motion.div
              data-slash-menu="true"
              data-testid="tiptap-slash-menu"
              initial={{ opacity: 0, y: 4, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 4, scale: 0.98 }}
              transition={COUNCIL_MOTION.springSnappy}
              style={{
                position: 'fixed',
                top: slashMenu.top,
                left: slashMenu.left,
                width: 316,
              }}
              className="z-50 popover-surface rounded-xl border border-hairline-strong p-1.5 space-y-1"
            >
              {slashMenu.mode === 'commands' ? (
                <>
                  <div className="px-2.5 py-1 flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                    <span>Insert Block</span>
                    <button
                      type="button"
                      onClick={() => setSlashMenu((p) => ({ ...p, open: false }))}
                      aria-label="Close slash menu"
                      className="hover:text-ink"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                  {filteredSlashCommands.length === 0 ? (
                    <div className="px-2.5 py-2 text-[12px] text-ink-muted">
                      No matching slash commands.
                    </div>
                  ) : (
                    filteredSlashCommands.map((cmd, idx) => (
                      <button
                        key={cmd.id}
                        type="button"
                        data-testid={`slash-cmd-${cmd.id}`}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => executeSlashCommand(cmd.id)}
                        className={`w-full text-left px-2.5 py-2 rounded-lg transition-colors flex items-start gap-2.5 ${
                          idx === slashMenu.selectedIndex
                            ? 'bg-accent-tint text-ink'
                            : 'hover:bg-recessed text-ink-secondary'
                        }`}
                      >
                        <span className="mt-0.5 text-accent shrink-0">
                          {cmd.id === 'cite' ? (
                            <BookMarked className="w-3.5 h-3.5" />
                          ) : cmd.id === 'matrix' ? (
                            <Table2 className="w-3.5 h-3.5" />
                          ) : cmd.id === 'figure' ? (
                            <BarChart3 className="w-3.5 h-3.5" />
                          ) : cmd.id === 'equation' ? (
                            <Sigma className="w-3.5 h-3.5" />
                          ) : (
                            <MessageSquareQuote className="w-3.5 h-3.5" />
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] font-semibold text-ink">{cmd.label}</span>
                            <span className="font-mono text-[10px] text-ink-muted">
                              {cmd.command}
                            </span>
                          </div>
                          <div className="text-[11px] text-ink-muted truncate">{cmd.desc}</div>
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
                            setSlashMenu((p) => ({ ...p, open: false, mode: 'commands' }));
                          }
                        }}
                        className="w-full pl-7 pr-2 py-1 text-[12px] bg-desk border border-hairline rounded-lg text-ink focus:outline-none focus:border-accent"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setSlashMenu((p) => ({ ...p, open: false, mode: 'commands' }))}
                      aria-label="Close cite search"
                      className="p-1 text-ink-muted hover:text-ink"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="max-h-56 overflow-y-auto space-y-0.5">
                    {filteredCiteEvidence.map((ev) => (
                      <button
                        key={ev.id}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => insertSlashCitation(ev.id)}
                        className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-recessed flex items-start gap-2"
                      >
                        <span className="font-mono text-[10px] px-1 py-0.5 rounded bg-desk border border-hairline text-ink shrink-0">
                          {extractCitationOrdinal(ev.id)}
                        </span>
                        <div className="min-w-0">
                          <div className="text-[11.5px] font-medium text-ink line-clamp-1">
                            {ev.title}
                          </div>
                          <div className="text-[10.5px] text-ink-muted truncate">
                            {ev.doi ? `doi:${ev.doi}` : ev.provider}
                          </div>
                        </div>
                      </button>
                    ))}

                    {searchingLibrary && (
                      <div className="px-2 py-1.5 text-[11px] text-ink-muted flex items-center gap-1.5">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        Searching Global Library…
                      </div>
                    )}

                    {libraryHits.length > 0 && (
                      <>
                        <div className="px-2 pt-1.5 text-[10px] font-mono uppercase tracking-[0.05em] text-ink-faint">
                          Global Library Passages
                        </div>
                        {libraryHits.map((hit, idx) => (
                          <button
                            key={`${hit.docId}-${idx}`}
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => insertLibraryHitQuote(hit)}
                            className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-recessed space-y-0.5"
                          >
                            <div className="text-[11.5px] font-medium text-ink truncate">
                              {hit.docTitle || hit.docId}
                              {(hit.pageNumber ?? hit.page)
                                ? ` · p.${hit.pageNumber ?? hit.page}`
                                : ''}
                            </div>
                            <div className="text-[10.5px] text-ink-muted line-clamp-2">
                              {hit.text}
                            </div>
                          </button>
                        ))}
                      </>
                    )}
                  </div>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </EvidenceRegistryContext.Provider>
  );
});

function ToolbarBtn({
  active,
  disabled,
  onClick,
  label,
  children,
}: {
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={`p-1.5 rounded-md transition-colors disabled:opacity-35 ${
        active
          ? 'bg-ink text-paper'
          : 'text-ink-secondary hover:text-ink hover:bg-recessed'
      }`}
    >
      {children}
    </button>
  );
}

function BubbleBtn({
  active,
  onClick,
  label,
  children,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`p-1.5 rounded-lg transition-colors ${
        active ? 'bg-paper text-ink' : 'text-paper/80 hover:text-paper hover:bg-paper/15'
      }`}
    >
      {children}
    </button>
  );
}
