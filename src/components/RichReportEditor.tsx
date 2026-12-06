import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import Placeholder from '@tiptap/extension-placeholder';
import Typography from '@tiptap/extension-typography';
import { AnimatePresence, motion } from 'motion/react';
import {
  Bold,
  BookMarked,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  Redo2,
  Sigma,
  Table2,
  Undo2,
  X,
} from 'lucide-react';
import type { CitationCheck, CitationVerdict, EvidenceRecord } from '../council/types';
import {
  extractCitationOrdinal,
  extractSourceLabel,
  markdownToTiptapHtml,
  tiptapJsonToMarkdown,
  type TiptapNodeJSON,
} from '../council/markdownBridge';
import { isSafeExternalUrl } from '../council/protocol';
import { COUNCIL_MOTION } from '../design/motion';
import {
  EvidenceCitationExtension,
  EvidenceRegistryContext,
} from './EvidenceCitationExtension';
import {
  CouncilChartExtension,
  CouncilDiagramExtension,
  CouncilFigureExtension,
  CouncilVisualExtension,
} from './ReportVisualExtensions';
import {
  ReportBlockMath,
  ReportCalloutBlockquote,
  ReportInlineMath,
} from './ReportMathExtension';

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
  onChangeMarkdown: (nextMarkdown: string) => void;
  onInspectEvidence: (evId: string) => void;
  onSaveShortcut: () => void;
  editorContainerRef?: React.RefObject<HTMLDivElement | null>;
}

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
  onChangeMarkdown,
  onInspectEvidence,
  onSaveShortcut,
  editorContainerRef,
}: RichReportEditorProps) {
  const [showCitePicker, setShowCitePicker] = useState(false);
  const [bubbleState, setBubbleState] = useState<{
    visible: boolean;
    top: number;
    left: number;
  }>({ visible: false, top: 0, left: 0 });
  const [showLinkInput, setShowLinkInput] = useState(false);
  const [linkDraft, setLinkDraft] = useState('');

  const lastEmittedMarkdownRef = useRef<string>(markdown);
  const baselineSerializedRef = useRef<string | null>(null);
  const lastSyncKeyRef = useRef<string>(`${sessionId}:${revision}`);
  const onChangeRef = useRef(onChangeMarkdown);
  const onSaveRef = useRef(onSaveShortcut);
  const wrapperRef = useRef<HTMLDivElement>(null);

  onChangeRef.current = onChangeMarkdown;
  onSaveRef.current = onSaveShortcut;

  const evidenceMap = useMemo(
    () => new Map(evidence.map((e) => [e.id, e])),
    [evidence],
  );

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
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
        placeholder: 'Click anywhere to begin writing or refining your report…',
      }),
      Typography,
      EvidenceCitationExtension,
      CouncilVisualExtension,
      CouncilChartExtension,
      CouncilDiagramExtension,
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
      if (serialized === baselineSerializedRef.current) {
        return;
      }
      baselineSerializedRef.current = null;
      lastEmittedMarkdownRef.current = serialized;
      onChangeRef.current(serialized);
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
        ed.isActive('councilChart') ||
        ed.isActive('councilDiagram') ||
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

      const barHalf = 160;
      const clampedLeft = Math.max(
        barHalf + 12,
        Math.min(window.innerWidth - barHalf - 12, rect.left + rect.width / 2),
      );
      const top = Math.max(68, rect.top - 12);
      setBubbleState({ visible: true, top, left: clampedLeft });
    },
    onBlur: ({ event }) => {
      const related = event.relatedTarget as HTMLElement | null;
      if (related && related.closest('[data-bubble-toolbar="true"]')) return;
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

  return (
    <EvidenceRegistryContext.Provider value={registryValue}>
      <div ref={wrapperRef} className="relative">
        {!hideToolbar && (
          <div
            aria-label="Direct formatting tools"
            className="print-hide mb-6 pb-3 border-b border-hairline flex flex-wrap items-center justify-between gap-2"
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
                    type="button"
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

                  <AnimatePresence>
                    {showCitePicker && (
                      <motion.div
                        initial={COUNCIL_MOTION.popoverSpring.initial}
                        animate={COUNCIL_MOTION.popoverSpring.animate}
                        exit={COUNCIL_MOTION.popoverSpring.exit}
                        transition={COUNCIL_MOTION.popoverSpring.transition}
                        className="absolute right-0 top-9 z-40 w-80 max-h-72 overflow-y-auto popover-surface rounded-xl p-1.5 space-y-0.5"
                      >
                        <div className="px-2.5 py-1.5 flex items-center justify-between text-[11px] font-medium text-ink-muted">
                          <span>Insert inline citation at cursor</span>
                          <button
                            type="button"
                            onClick={() => setShowCitePicker(false)}
                            aria-label="Close citation picker"
                            className="hover:text-ink"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        {evidence.map((ev) => {
                          const label = extractSourceLabel(ev.url, ev.title, ev.provider);
                          const num = extractCitationOrdinal(ev.id);
                          return (
                            <button
                              key={ev.id}
                              type="button"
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
                        })}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              )}
              <span className="hidden sm:inline text-[11px] text-ink-faint whitespace-nowrap">
                Click any text to edit
              </span>
            </div>
          </div>
        )}

        <div
          ref={editorContainerRef}
          className={`council-prose ${fontStyle === 'sans' ? 'prose-sans' : 'prose-serif'} ${proseSizeClass}`}
          style={proseFontStyle}
        >
          <EditorContent editor={editor} />
        </div>

        <AnimatePresence>
          {bubbleState.visible && (
            <motion.div
              data-bubble-toolbar="true"
              initial={{ opacity: 0, y: 6, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 4, scale: 0.96 }}
              transition={COUNCIL_MOTION.springSnappy}
              style={{
                position: 'fixed',
                top: bubbleState.top,
                left: bubbleState.left,
                transform: 'translate(-50%, -100%)',
              }}
              className="z-50 bg-ink text-paper rounded-xl px-1.5 py-1 shadow-[var(--shadow-popover)] border border-paper/15 flex items-center gap-0.5"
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
                  <span className="w-px h-4 bg-paper/20 mx-0.5" aria-hidden="true" />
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
                </>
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
