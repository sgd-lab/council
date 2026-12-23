import { sanitizeDownloadSlug, triggerBlobDownload, triggerDataUrlDownload } from '../council/downloadHelper';
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Highlighter,
  Image as ImageIcon,
  Layers,
  MessageSquare,
  Pin,
  Quote,
  Search,
  Sparkles,
  StickyNote,
  X,
} from 'lucide-react';
import { councilClient, type LibraryDocumentDetail } from '../council/client';
import { useSafeTimeout } from '../hooks/useSafeTimeout';
import type { PdfBbox } from '../council/types';
import {
  buildNormalizedPageText,
  extractPdfTextItems,
  findPdfTextMatches,
  findTextBbox,
  stepFindIndex,
  type NormalizedBox,
  type PdfPageTextEntry,
} from './pdf/pdfPassageHelpers';
import {
  loadPdfjs,
  type PdfDocumentProxy,
  type PdfLoadingTask,
} from './pdf/pdfjsRuntime';
import {
  PdfPageCanvas,
  type PdfPageFindHighlight,
  type PdfPageSize,
} from './pdf/PdfPageCanvas';
import {
  createDocumentAnnotation,
  deleteDocumentAnnotation,
  exportDocumentAnnotationsFromApi,
  extractNormalizedSelectionRects,
  fetchDocumentAnnotations,
  formatAnnotationsAsMarkdown,
  formatAnnotationsAsZoteroJson,
  HIGHLIGHT_COLORS,
  updateDocumentAnnotation,
  type CitedPdfQuotePayload,
  type HighlightColor,
  type PdfAnnotationRecord,
} from './pdf/annotations';
import { AnnotationsSidebar } from './pdf/AnnotationsSidebar';
import { VoiceDictationControl } from './chat/VoiceInputPill';

export type { CitedPdfQuotePayload };

export type BboxInput = PdfBbox | [number, number, number, number];

export interface PdfHighlight {
  page: number;
  bbox?: BboxInput;
  bboxes?: PdfBbox[];
  text?: string;
}

function toBox(b: BboxInput): NormalizedBox {
  return Array.isArray(b) ? b : [b.x, b.y, b.w, b.h];
}

export interface PdfPassageViewerProps {
  docId: string;
  tabId?: string;
  fileUrl?: string;
  page?: number;
  highlight?: PdfHighlight | null;
  textFallback?: string;
  title?: string;
  onClose?: () => void;
  className?: string;
  docKind?: string;
  hasBinaryFile?: boolean;
  filename?: string;
  pages?: LibraryDocumentDetail['pages'];
  chunks?: LibraryDocumentDetail['chunks'];
  wordCount?: number;
  isScoped?: boolean;
  onToggleScope?: () => void;
  onChatWithDoc?: () => void;
  onAskAboutSelection?: (excerpt: string) => void;
  onInsertCitedQuote?: (quote: CitedPdfQuotePayload) => void;
}

type TextViewMode = 'formatted' | 'raw' | 'chunks';

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isSafeHref(href: string): boolean {
  const trimmed = href.trim().toLowerCase();
  return (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('#')
  );
}

function getFormatMeta(
  docKind?: string,
  filename?: string,
  isPdfRendered?: boolean,
): {
  label: string;
  isMarkdown: boolean;
  isRawText: boolean;
  icon: 'code' | 'sheet' | 'image' | 'text';
} {
  const k = (docKind || '').toLowerCase();
  const fn = (filename || '').toLowerCase();
  if (isPdfRendered) {
    return { label: 'PDF', isMarkdown: false, isRawText: false, icon: 'text' };
  }
  if (
    k === 'image' ||
    fn.endsWith('.png') ||
    fn.endsWith('.jpg') ||
    fn.endsWith('.jpeg') ||
    fn.endsWith('.webp') ||
    fn.endsWith('.gif')
  ) {
    return { label: 'Image', isMarkdown: false, isRawText: false, icon: 'image' };
  }
  if (k === 'md' || k === 'markdown' || fn.endsWith('.md') || fn.endsWith('.markdown')) {
    return { label: 'Markdown', isMarkdown: true, isRawText: true, icon: 'code' };
  }
  if (k === 'xlsx' || k === 'csv' || fn.endsWith('.xlsx') || fn.endsWith('.csv')) {
    return {
      label: 'Spreadsheet',
      isMarkdown: false,
      isRawText: k === 'csv' || fn.endsWith('.csv'),
      icon: 'sheet',
    };
  }
  if (k === 'docx' || k === 'pptx' || fn.endsWith('.docx') || fn.endsWith('.pptx')) {
    return { label: 'Document', isMarkdown: false, isRawText: false, icon: 'text' };
  }
  if (k === 'txt' || k === 'text' || fn.endsWith('.txt')) {
    return { label: 'Plain Text', isMarkdown: false, isRawText: true, icon: 'text' };
  }
  return { label: 'Extracted Text', isMarkdown: false, isRawText: false, icon: 'text' };
}

interface HighlightContext {
  findQuery: string;
  citationNeedle: string;
  activeFindIndex: number;
  findCounter: { current: number };
}

function renderHighlightedPlainText(text: string, ctx: HighlightContext): ReactNode {
  const { findQuery, citationNeedle, activeFindIndex, findCounter } = ctx;
  const fq = findQuery.trim();
  const cn = citationNeedle.trim();
  if (!fq && !cn) return text;

  const patterns: string[] = [];
  if (cn.length >= 4) patterns.push(escapeRegExp(cn));
  if (fq.length >= 1) patterns.push(escapeRegExp(fq));
  if (patterns.length === 0) return text;

  const regex = new RegExp(`(${patterns.join('|')})`, 'gi');
  const parts = text.split(regex);
  if (parts.length === 1) return text;

  const fqLower = fq.toLowerCase();
  const cnLower = cn.toLowerCase();

  return parts.map((part, i) => {
    if (!part) return null;
    const lower = part.toLowerCase();
    if (fq && lower === fqLower) {
      const idx = findCounter.current++;
      const isActive = idx === activeFindIndex;
      return (
        <mark
          key={i}
          data-find-match={idx}
          className={
            isActive
              ? 'bg-amber-400/80 text-ink px-0.5 rounded-xs ring-2 ring-amber-500 font-medium'
              : 'bg-yellow-300/60 text-ink px-0.5 rounded-xs'
          }
        >
          {part}
        </mark>
      );
    }
    if (cn.length >= 4 && lower === cnLower) {
      return (
        <mark
          key={i}
          data-citation-highlight="true"
          className="bg-amber-400/40 text-ink px-0.5 rounded-sm ring-1 ring-amber-500/60 pdf-pv-pulse"
        >
          {part}
        </mark>
      );
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
}

function renderInlineMarkdown(text: string, ctx: HighlightContext): ReactNode {
  const tokenRegex =
    /(`[^`\n]+`)|(\[([^\]\n]+)\]\(([^)\s]+)\))|(\*\*([^*\n]+)\*\*|__([^_\n]+)__)|(\*([^*\n]+)\*|_([^_\n]+)_)|(~~([^~\n]+)~~)/g;

  const out: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      out.push(
        <Fragment key={key++}>
          {renderHighlightedPlainText(text.slice(lastIndex, match.index), ctx)}
        </Fragment>,
      );
    }

    if (match[1]) {
      const code = match[1].slice(1, -1);
      out.push(
        <code
          key={key++}
          className="px-1.5 py-0.5 rounded bg-recessed border border-hairline font-mono text-[0.86em] text-ink"
        >
          {renderHighlightedPlainText(code, ctx)}
        </code>,
      );
    } else if (match[2]) {
      const label = match[3];
      const href = match[4];
      if (isSafeHref(href)) {
        out.push(
          <a
            key={key++}
            href={href}
            target={href.startsWith('#') ? undefined : '_blank'}
            rel={href.startsWith('#') ? undefined : 'noopener noreferrer'}
            className="text-accent underline decoration-accent/40 hover:decoration-accent underline-offset-2 transition-colors"
          >
            {renderHighlightedPlainText(label, ctx)}
          </a>,
        );
      } else {
        out.push(<Fragment key={key++}>{renderHighlightedPlainText(match[0], ctx)}</Fragment>);
      }
    } else if (match[5]) {
      const boldText = match[6] ?? match[7] ?? '';
      out.push(
        <strong key={key++} className="font-semibold text-ink">
          {renderHighlightedPlainText(boldText, ctx)}
        </strong>,
      );
    } else if (match[8]) {
      const italicText = match[9] ?? match[10] ?? '';
      out.push(
        <em key={key++} className="italic">
          {renderHighlightedPlainText(italicText, ctx)}
        </em>,
      );
    } else if (match[11]) {
      out.push(
        <del key={key++} className="line-through text-ink-muted">
          {renderHighlightedPlainText(match[12] ?? '', ctx)}
        </del>,
      );
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    out.push(
      <Fragment key={key++}>{renderHighlightedPlainText(text.slice(lastIndex), ctx)}</Fragment>,
    );
  }

  return out;
}

function CodeBlockView({
  language,
  code,
  ctx,
}: {
  language: string;
  code: string;
  ctx: HighlightContext;
}) {
  const [copied, setCopied] = useState(false);
  const { setSafeTimeout } = useSafeTimeout();

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setSafeTimeout(() => setCopied(false), 1600);
    } catch {
      return;
    }
  };

  return (
    <div className="my-3 rounded-xl border border-hairline bg-paper overflow-hidden">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-hairline bg-recessed/70">
        <span className="font-mono text-[10.5px] uppercase tracking-wider text-ink-muted">
          {language || 'code'}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono text-ink-muted hover:text-ink hover:bg-desk transition-colors"
        >
          {copied ? <Check className="w-3 h-3 text-signal-done" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="p-3.5 overflow-x-auto text-[12px] leading-relaxed font-mono text-ink">
        <code>{renderHighlightedPlainText(code, ctx)}</code>
      </pre>
    </div>
  );
}

type MdBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'code'; language: string; code: string }
  | { type: 'hr' }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'paragraph'; text: string };

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed);
}

function parseMarkdownBlocks(source: string): MdBlock[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})\s*([a-zA-Z0-9_+#.-]*)\s*$/);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const language = fenceMatch[2] || '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: 'code', language, code: codeLines.join('\n') });
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      blocks.push({ type: 'heading', level: headingMatch[1].length, text: headingMatch[2] });
      i++;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, '').trim());
        i++;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, '').trim());
        i++;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    const paraLines: string[] = [line];
    i++;
    while (i < lines.length) {
      const next = lines[i];
      const nextTrimmed = next.trim();
      if (
        !nextTrimmed ||
        /^(`{3,}|~{3,})/.test(nextTrimmed) ||
        /^#{1,4}\s+/.test(nextTrimmed) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(nextTrimmed) ||
        /^>\s?/.test(nextTrimmed) ||
        /^[-*+]\s+/.test(nextTrimmed) ||
        /^\d+\.\s+/.test(nextTrimmed) ||
        (next.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(next);
      i++;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

function FormattedMarkdownSection({
  markdown,
  ctx,
}: {
  markdown: string;
  ctx: HighlightContext;
}) {
  const blocks = useMemo(() => parseMarkdownBlocks(markdown), [markdown]);

  return (
    <div className="space-y-3 text-[13.5px] leading-[1.7] text-ink">
      {blocks.map((block, idx) => {
        switch (block.type) {
          case 'heading': {
            const cls =
              block.level === 1
                ? 'font-editorial text-[21px] font-semibold tracking-[-0.015em] text-ink pt-3 pb-1 border-b border-hairline'
                : block.level === 2
                  ? 'font-editorial text-[17.5px] font-semibold tracking-[-0.01em] text-ink pt-2.5'
                  : block.level === 3
                    ? 'text-[15px] font-semibold text-ink pt-2'
                    : 'text-[13.5px] font-semibold uppercase tracking-wide text-ink-secondary pt-1.5';
            const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4';
            return (
              <Tag key={idx} className={cls}>
                {renderInlineMarkdown(block.text, ctx)}
              </Tag>
            );
          }
          case 'code':
            return <CodeBlockView key={idx} language={block.language} code={block.code} ctx={ctx} />;
          case 'hr':
            return <hr key={idx} className="my-4 border-hairline" />;
          case 'blockquote':
            return (
              <blockquote
                key={idx}
                className="pl-3.5 py-1 border-l-2 border-accent/60 bg-paper/60 rounded-r-lg text-ink-secondary italic space-y-1"
              >
                {block.lines.map((l, li) => (
                  <p key={li}>{renderInlineMarkdown(l, ctx)}</p>
                ))}
              </blockquote>
            );
          case 'ul':
            return (
              <ul key={idx} className="list-disc pl-5 space-y-1 text-ink-secondary">
                {block.items.map((item, ii) => (
                  <li key={ii} className="text-ink">
                    {renderInlineMarkdown(item, ctx)}
                  </li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={idx} className="list-decimal pl-5 space-y-1 text-ink-secondary">
                {block.items.map((item, ii) => (
                  <li key={ii} className="text-ink">
                    {renderInlineMarkdown(item, ctx)}
                  </li>
                ))}
              </ol>
            );
          case 'table':
            return (
              <div
                key={idx}
                className="my-3 overflow-x-auto rounded-xl border border-hairline bg-paper"
              >
                <table className="w-full text-left border-collapse text-[12.5px]">
                  <thead className="bg-recessed/70 border-b border-hairline">
                    <tr>
                      {block.headers.map((h, hi) => (
                        <th key={hi} className="px-3 py-2 font-semibold text-ink whitespace-nowrap">
                          {renderInlineMarkdown(h, ctx)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline">
                    {block.rows.map((row, ri) => (
                      <tr key={ri} className="hover:bg-desk/50">
                        {block.headers.map((_, ci) => (
                          <td key={ci} className="px-3 py-2 text-ink-secondary align-top">
                            {renderInlineMarkdown(row[ci] ?? '', ctx)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'paragraph':
            return (
              <p key={idx} className="whitespace-pre-wrap text-ink leading-[1.72]">
                {renderInlineMarkdown(block.text, ctx)}
              </p>
            );
        }
      })}
    </div>
  );
}

export function PdfPassageViewer({
  docId,
  tabId,
  fileUrl,
  page,
  highlight,
  textFallback,
  title,
  onClose,
  className,
  docKind,
  hasBinaryFile,
  filename,
  pages,
  chunks,
  wordCount,
  isScoped,
  onToggleScope,
  onChatWithDoc,
  onAskAboutSelection,
  onInsertCitedQuote,
}: PdfPassageViewerProps) {
  const url = fileUrl ?? councilClient.getLibraryFileUrl(docId);
  const viewerSessionKey = `${docId}::${tabId ?? ''}`;

  const isImageDoc = useMemo(() => {
    if (hasBinaryFile === false) return false;
    const k = (docKind || '').toLowerCase();
    const fn = (filename || '').toLowerCase();
    return (
      k === 'image' ||
      fn.endsWith('.png') ||
      fn.endsWith('.jpg') ||
      fn.endsWith('.jpeg') ||
      fn.endsWith('.webp') ||
      fn.endsWith('.gif')
    );
  }, [docKind, filename, hasBinaryFile]);

  const shouldUsePdfJs = useMemo(() => {
    if (hasBinaryFile === false || isImageDoc) return false;
    if (docKind !== undefined || filename !== undefined) {
      const k = (docKind || '').toLowerCase();
      const fn = (filename || '').toLowerCase();
      return k === 'pdf' || fn.endsWith('.pdf');
    }
    return true;
  }, [docKind, filename, hasBinaryFile, isImageDoc]);

  const formatMeta = useMemo(
    () => getFormatMeta(docKind, filename, false),
    [docKind, filename],
  );

  const [pdf, setPdf] = useState<PdfDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<PdfPageSize[]>([]);
  const [pdfPageTexts, setPdfPageTexts] = useState<PdfPageTextEntry[]>([]);
  const [pdfFailed, setPdfFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [fitWidth, setFitWidth] = useState(true);
  const [containerW, setContainerW] = useState(0);
  const [current, setCurrent] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [textBox, setTextBox] = useState<{
    page: number;
    box: NormalizedBox | null;
    key: string;
  } | null>(null);

  const [imageZoomMode, setImageZoomMode] = useState<'fit' | 'actual'>('fit');
  const [imageLoadError, setImageLoadError] = useState(false);

  const [rawText, setRawText] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<TextViewMode>('formatted');
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [activeFindIdx, setActiveFindIdx] = useState(0);
  const [matchCount, setMatchCount] = useState(0);
  const [copiedAll, setCopiedAll] = useState(false);

  const [selectionBubble, setSelectionBubble] = useState<{
    text: string;
    top: number;
    left: number;
    page: number;
    rects: PdfBbox[];
  } | null>(null);
  const [copiedQuote, setCopiedQuote] = useState(false);
  const { setSafeTimeout } = useSafeTimeout();
  const [annotations, setAnnotations] = useState<PdfAnnotationRecord[]>([]);
  const [annotationsLoading, setAnnotationsLoading] = useState(false);
  const [annotationsOpen, setAnnotationsOpen] = useState(false);
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null);
  const [noteComposerOpen, setNoteComposerOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [noteColor, setNoteColor] = useState<HighlightColor>('amber');
  const [savingAnnotation, setSavingAnnotation] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textBodyRef = useRef<HTMLDivElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const pageEls = useRef(new Map<number, HTMLDivElement>());
  const register = useCallback((n: number, el: HTMLDivElement | null) => {
    if (el) pageEls.current.set(n, el);
    else pageEls.current.delete(n);
  }, []);

  useEffect(() => {
    const sel = window.getSelection();
    if (
      sel &&
      textBodyRef.current &&
      ((sel.anchorNode && textBodyRef.current.contains(sel.anchorNode)) ||
        (sel.focusNode && textBodyRef.current.contains(sel.focusNode)))
    ) {
      sel.removeAllRanges();
    }
    pageEls.current.clear();
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
    const initialPage = highlight?.page ?? page ?? 1;
    setCurrent(initialPage);
    setPageInput(String(initialPage));
    setTextBox(null);
    setPdfPageTexts([]);
    setViewMode('formatted');
    setFindOpen(false);
    setFindQuery('');
    setActiveFindIdx(0);
    setMatchCount(0);
    setCopiedAll(false);
    setSelectionBubble(null);
    setCopiedQuote(false);
    setNoteComposerOpen(false);
    setNoteDraft('');
    setActiveAnnotationId(null);
    setImageZoomMode('fit');
    setImageLoadError(false);
  }, [docId, tabId]);

  useEffect(() => {
    const controller = new AbortController();
    setAnnotations([]);
    setAnnotationsLoading(true);
    fetchDocumentAnnotations(docId, controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) {
          setAnnotations(list);
          setAnnotationsLoading(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setAnnotations([]);
          setAnnotationsLoading(false);
        }
      });
    return () => {
      controller.abort();
    };
  }, [docId]);

  useEffect(() => {
    let cancelled = false;
    let loadingTask: PdfLoadingTask | null = null;
    let doc: PdfDocumentProxy | null = null;

    setPdf(null);
    setSizes([]);
    setPdfPageTexts([]);
    setPdfFailed(false);
    setRawText(null);

    if (shouldUsePdfJs) {
      setLoading(true);
      (async () => {
        try {
          const lib = await loadPdfjs();
          loadingTask = lib.getDocument({ url });
          doc = await loadingTask.promise;
          if (cancelled) {
            void doc.destroy?.();
            return;
          }
          const out: PdfPageSize[] = [];
          for (let i = 1; i <= doc.numPages; i++) {
            const p = await doc.getPage(i);
            const v = p.getViewport({ scale: 1 });
            out.push({ w: v.width, h: v.height });
            if (cancelled) return;
          }
          setSizes(out);
          setPdf(doc);
          setLoading(false);

          const extracted: PdfPageTextEntry[] = [];
          for (let i = 1; i <= doc.numPages; i++) {
            if (cancelled) return;
            const p = await doc.getPage(i);
            const [content, vp] = await Promise.all([
              p.getTextContent(),
              Promise.resolve(p.getViewport({ scale: 1 })),
            ]);
            if (cancelled) return;
            const items = extractPdfTextItems(content);
            const { text } = buildNormalizedPageText(items);
            extracted.push({
              pageNumber: i,
              text,
              items,
              viewport: { width: vp.width, height: vp.height, transform: vp.transform },
            });
          }
          if (!cancelled) {
            setPdfPageTexts(extracted);
          }
        } catch {
          if (cancelled) return;
          setPdfFailed(true);
          setLoading(false);
        }
      })();
    } else if (formatMeta.isRawText && hasBinaryFile === true) {
      setLoading(true);
      (async () => {
        try {
          const text = await councilClient.getLibraryRawText(docId);
          if (!cancelled) {
            setRawText(text);
          }
        } catch {
          if (!cancelled) {
            setRawText(null);
          }
        } finally {
          if (!cancelled) {
            setLoading(false);
          }
        }
      })();
    } else {
      setLoading(false);
    }

    return () => {
      cancelled = true;
      try {
        void loadingTask?.destroy?.();
      } catch {
      }
      try {
        void doc?.destroy?.();
      } catch {
      }
    };
  }, [docId, tabId, url, shouldUsePdfJs, formatMeta.isRawText, hasBinaryFile]);

  const sortedPages = useMemo(() => {
    if (!pages?.length) return [];
    return [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  }, [pages]);

  const fullText = useMemo(() => {
    if (rawText !== null && rawText.length > 0) return rawText;
    if (sortedPages.length > 0) {
      return sortedPages.map((p) => p.text).join('\n\n');
    }
    if (textFallback) return textFallback;
    if (chunks?.length) return chunks.map((c) => c.text).join('\n\n');
    return '';
  }, [rawText, sortedPages, textFallback, chunks]);

  const computedWordCount = useMemo(() => {
    if (wordCount && wordCount > 0) return wordCount;
    if (!fullText) return 0;
    return fullText.trim().split(/\s+/).filter(Boolean).length;
  }, [wordCount, fullText]);

  const isPdfActive = Boolean(pdf) && !loading && !isImageDoc;
  const isTextReaderActive = !loading && !isImageDoc && (!shouldUsePdfJs || pdfFailed || !pdf);
  const canSelectReaderText =
    isPdfActive || isTextReaderActive || (!loading && isImageDoc && Boolean(fullText));
  const canSearchDocument = isPdfActive || isTextReaderActive;

  const effectivePdfSearchPages = useMemo<PdfPageTextEntry[]>(() => {
    if (pdfPageTexts.length > 0) return pdfPageTexts;
    return sortedPages.map((pg) => ({ pageNumber: pg.pageNumber, text: pg.text }));
  }, [pdfPageTexts, sortedPages]);

  const pdfFindMatches = useMemo(() => {
    if (!isPdfActive) return [];
    return findPdfTextMatches(effectivePdfSearchPages, findQuery);
  }, [isPdfActive, effectivePdfSearchPages, findQuery]);

  const pdfFindHighlightsByPage = useMemo(() => {
    const byPage = new Map<number, PdfPageFindHighlight[]>();
    if (!isPdfActive || pdfFindMatches.length === 0) return byPage;
    pdfFindMatches.forEach((match, idx) => {
      const isActive = idx === activeFindIdx;
      const list = byPage.get(match.pageNumber) ?? [];
      match.boxes.forEach((box, boxIdx) => {
        list.push({
          id: `${match.id}:${boxIdx}`,
          box,
          isActive,
        });
      });
      byPage.set(match.pageNumber, list);
    });
    return byPage;
  }, [isPdfActive, pdfFindMatches, activeFindIdx]);

  const annotationsByPage = useMemo(() => {
    const byPage = new Map<number, PdfAnnotationRecord[]>();
    for (const ann of annotations) {
      const list = byPage.get(ann.page) ?? [];
      list.push(ann);
      byPage.set(ann.page, list);
    }
    return byPage;
  }, [annotations]);

  const updateSelectionBubble = useCallback(() => {
    if (!canSelectReaderText || !textBodyRef.current || !scrollRef.current) {
      setSelectionBubble(null);
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionBubble(null);
      return;
    }
    const anchor = sel.anchorNode;
    const focus = sel.focusNode;
    if (
      !anchor ||
      !focus ||
      !textBodyRef.current.contains(anchor) ||
      !textBodyRef.current.contains(focus)
    ) {
      setSelectionBubble(null);
      return;
    }
    const selectedText = sel.toString().replace(/\s+/g, ' ').trim();
    if (selectedText.length < 8) {
      setSelectionBubble(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setSelectionBubble(null);
      return;
    }
    const sc = scrollRef.current;
    const scRect = sc.getBoundingClientRect();
    const aboveTop = rect.top - scRect.top + sc.scrollTop - 48;
    const belowTop = rect.bottom - scRect.top + sc.scrollTop + 8;
    const top = aboveTop >= sc.scrollTop + 8 ? aboveTop : belowTop;
    const rawLeft = rect.left - scRect.left + rect.width / 2;
    const minLeft = 148;
    const maxLeft = Math.max(minLeft, scRect.width - 148);
    const left = Math.min(Math.max(rawLeft, minLeft), maxLeft);

    const anchorEl =
      anchor.nodeType === Node.ELEMENT_NODE ? (anchor as HTMLElement) : anchor.parentElement;
    const pdfPageEl = anchorEl?.closest<HTMLElement>('[data-page]') ?? null;
    const textPageEl = anchorEl?.closest<HTMLElement>('[data-doc-page]') ?? null;
    let detectedPage = current;
    let rects: PdfBbox[] = [];
    if (pdfPageEl) {
      const parsedPage = Number(pdfPageEl.dataset.page);
      if (Number.isFinite(parsedPage) && parsedPage >= 1) {
        detectedPage = parsedPage;
      }
      rects = extractNormalizedSelectionRects(range, pdfPageEl, detectedPage);
    } else if (textPageEl) {
      const parsedPage = Number(textPageEl.dataset.docPage);
      if (Number.isFinite(parsedPage) && parsedPage >= 1) {
        detectedPage = parsedPage;
      }
    }

    setSelectionBubble({ text: selectedText, top, left, page: detectedPage, rects });
    setNoteComposerOpen(false);
    setNoteDraft('');
    setCopiedQuote(false);
  }, [canSelectReaderText, current]);

  useEffect(() => {
    setSelectionBubble(null);
    setNoteComposerOpen(false);
  }, [viewMode]);

  useEffect(() => {
    if (!canSelectReaderText) return;

    const handleSelectionChange = () => {
      if (noteComposerOpen) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        setSelectionBubble(null);
        return;
      }
      if (
        textBodyRef.current &&
        sel.anchorNode &&
        sel.focusNode &&
        textBodyRef.current.contains(sel.anchorNode) &&
        textBodyRef.current.contains(sel.focusNode)
      ) {
        const text = sel.toString().replace(/\s+/g, ' ').trim();
        if (text.length < 8) {
          setSelectionBubble(null);
        }
      } else {
        setSelectionBubble(null);
      }
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (bubbleRef.current && bubbleRef.current.contains(e.target as Node)) return;
      setSelectionBubble(null);
      setNoteComposerOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectionBubble(null);
        setNoteComposerOpen(false);
      }
    };

    document.addEventListener('selectionchange', handleSelectionChange);
    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('selectionchange', handleSelectionChange);
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [canSelectReaderText, noteComposerOpen]);

  const handleCopySelectedQuote = async () => {
    if (!selectionBubble) return;
    const sourceLabel = title || filename || 'Document';
    try {
      await navigator.clipboard.writeText(`"${selectionBubble.text}" — ${sourceLabel}`);
      setCopiedQuote(true);
      setSafeTimeout(() => {
        setCopiedQuote(false);
      }, 1500);
    } catch {
      return;
    }
  };

  const handleAskSelectedQuote = () => {
    if (!selectionBubble || !onAskAboutSelection) return;
    const excerpt = selectionBubble.text;
    setSelectionBubble(null);
    setNoteComposerOpen(false);
    window.getSelection()?.removeAllRanges();
    onAskAboutSelection(excerpt);
  };

  const handleInsertSelectedQuote = () => {
    if (!selectionBubble || !onInsertCitedQuote) return;
    const payload: CitedPdfQuotePayload = {
      docId,
      title: title || filename || docId,
      page: selectionBubble.page,
      quote: selectionBubble.text,
    };
    setSelectionBubble(null);
    setNoteComposerOpen(false);
    window.getSelection()?.removeAllRanges();
    onInsertCitedQuote(payload);
  };

  const handleSaveHighlight = async (color: HighlightColor, noteText = '') => {
    if (!selectionBubble || savingAnnotation) return;
    setSavingAnnotation(true);
    try {
      const created = await createDocumentAnnotation(docId, {
        page: selectionBubble.page,
        rects: selectionBubble.rects,
        quote: selectionBubble.text,
        note: noteText.trim(),
        color,
      });
      setAnnotations((prev) => [...prev, created]);
      setActiveAnnotationId(created.id);
      if (noteText.trim()) {
        setAnnotationsOpen(true);
      }
      setSelectionBubble(null);
      setNoteComposerOpen(false);
      setNoteDraft('');
      window.getSelection()?.removeAllRanges();
    } catch {
      return;
    } finally {
      setSavingAnnotation(false);
    }
  };

  const handleUpdateAnnotation = async (
    annotationId: string,
    patch: { note?: string; color?: HighlightColor },
  ) => {
    try {
      const updated = await updateDocumentAnnotation(docId, annotationId, patch);
      setAnnotations((prev) => prev.map((item) => (item.id === annotationId ? updated : item)));
    } catch {
      return;
    }
  };

  const handleDeleteAnnotation = async (annotationId: string) => {
    try {
      await deleteDocumentAnnotation(docId, annotationId);
      setAnnotations((prev) => prev.filter((item) => item.id !== annotationId));
      setActiveAnnotationId((prev) => (prev === annotationId ? null : prev));
    } catch {
      return;
    }
  };

  const handleExportAnnotations = async (format: 'markdown' | 'zotero') => {
    const docLabel = title || filename || docId;
    let content = '';
    try {
      content = await exportDocumentAnnotationsFromApi(docId, format);
    } catch {
      content =
        format === 'zotero'
          ? JSON.stringify(formatAnnotationsAsZoteroJson(annotations, docId, docLabel), null, 2)
          : formatAnnotationsAsMarkdown(annotations, docLabel);
    }
    const ext = format === 'zotero' ? 'zotero.json' : 'annotations.md';
    const mime = format === 'zotero' ? 'application/json' : 'text/markdown';
    const slug = docLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || docId;
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    triggerBlobDownload(blob, `${sanitizeDownloadSlug(slug, 'annotations')}.${ext}`);
  };

  const handleJumpToAnnotation = useCallback(
    (ann: PdfAnnotationRecord) => {
      setActiveAnnotationId(ann.id);
      const sc = scrollRef.current;
      if (isPdfActive && sc) {
        const pageEl = pageEls.current.get(ann.page);
        if (pageEl) {
          const firstRect = ann.rects[0];
          const top = firstRect
            ? Math.max(0, pageEl.offsetTop + firstRect.y * pageEl.offsetHeight - sc.clientHeight / 3)
            : Math.max(0, pageEl.offsetTop - 12);
          sc.scrollTo({ top, behavior: 'smooth' });
          setCurrent(ann.page);
          setPageInput(String(ann.page));
        }
        return;
      }
      if (sc) {
        const pageAnchor = sc.querySelector(`[data-doc-page="${ann.page}"]`);
        if (pageAnchor) {
          pageAnchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    },
    [isPdfActive],
  );

  const handleSelectAnnotationOnPage = useCallback((ann: PdfAnnotationRecord) => {
    setActiveAnnotationId(ann.id);
    setAnnotationsOpen(true);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setContainerW(el.clientWidth));
    ro.observe(el);
    setContainerW(el.clientWidth);
    return () => ro.disconnect();
  }, [pdf]);

  const numPages = sizes.length;
  const baseW = sizes[0]?.w ?? 612;
  const fitScale = containerW > 0 ? Math.max(0.2, (containerW - 32) / baseW) : 1;
  const scale = fitWidth ? fitScale : zoom;

  const scrollToPage = useCallback((n: number, smooth = true) => {
    const el = pageEls.current.get(n);
    const sc = scrollRef.current;
    if (!el || !sc) return;
    sc.scrollTo({ top: el.offsetTop - 12, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  const targetPage = highlight?.page ?? page;
  const explicitBoxes = useMemo<NormalizedBox[]>(() => {
    if (!highlight) return [];
    const list: NormalizedBox[] = [];
    if (highlight.bboxes?.length) {
      for (const b of highlight.bboxes) {
        if (!b.page || b.page === highlight.page) list.push(toBox(b));
      }
    }
    if (highlight.bbox) {
      list.push(toBox(highlight.bbox));
    }
    return list;
  }, [highlight]);

  const hlKey = highlight
    ? `${highlight.page}|${explicitBoxes.map((b) => b.join(',')).join(';')}|${highlight.text ?? ''}`
    : '';

  useEffect(() => {
    if (!pdf || !highlight || explicitBoxes.length > 0 || !highlight.text) {
      setTextBox(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const p = await pdf.getPage(highlight.page);
        const box = await findTextBbox(p, highlight.text ?? '');
        if (!cancelled) setTextBox({ page: highlight.page, box, key: hlKey });
      } catch {
        if (!cancelled) setTextBox({ page: highlight.page, box: null, key: hlKey });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdf, highlight, explicitBoxes.length, hlKey]);

  useEffect(() => {
    if (!pdf || !targetPage) return;
    const n = Math.min(Math.max(1, targetPage), numPages);
    const t = setTimeout(() => scrollToPage(n), 60);
    return () => clearTimeout(t);
  }, [pdf, targetPage, hlKey, numPages, scrollToPage]);

  useEffect(() => {
    if (!isTextReaderActive || !scrollRef.current) return;
    const container = scrollRef.current;
    const t = setTimeout(() => {
      const citEl = container.querySelector('[data-citation-highlight="true"]');
      if (citEl) {
        citEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      if (targetPage && targetPage > 1) {
        const pageAnchor = container.querySelector(`[data-doc-page="${targetPage}"]`);
        if (pageAnchor) {
          pageAnchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    }, 80);
    return () => clearTimeout(t);
  }, [isTextReaderActive, docId, tabId, hlKey, targetPage, viewMode, fullText]);

  useEffect(() => {
    if (!isPdfActive) return;
    const q = findQuery.trim();
    if (!q) {
      setMatchCount(0);
      setActiveFindIdx(0);
      return;
    }
    setMatchCount(pdfFindMatches.length);
    if (pdfFindMatches.length === 0) return;
    const clamped = activeFindIdx >= pdfFindMatches.length ? 0 : activeFindIdx;
    if (clamped !== activeFindIdx) {
      setActiveFindIdx(clamped);
      return;
    }
    const activeMatch = pdfFindMatches[clamped];
    if (!activeMatch) return;
    const pageEl = pageEls.current.get(activeMatch.pageNumber);
    const sc = scrollRef.current;
    if (pageEl && sc) {
      const firstBox = activeMatch.boxes[0];
      if (firstBox) {
        const targetTop = Math.max(
          0,
          pageEl.offsetTop + firstBox[1] * pageEl.offsetHeight - sc.clientHeight / 3,
        );
        sc.scrollTo({ top: targetTop, behavior: 'smooth' });
      } else {
        scrollToPage(activeMatch.pageNumber);
      }
    }
  }, [isPdfActive, findQuery, pdfFindMatches, activeFindIdx, scrollToPage]);

  useEffect(() => {
    if (!isTextReaderActive || !scrollRef.current) {
      if (!isPdfActive) setMatchCount(0);
      return;
    }
    const q = findQuery.trim();
    if (!q) {
      setMatchCount(0);
      setActiveFindIdx(0);
      return;
    }
    const marks = scrollRef.current.querySelectorAll<HTMLElement>('[data-find-match]');
    setMatchCount(marks.length);
    if (marks.length === 0) return;
    const clamped = activeFindIdx >= marks.length ? 0 : activeFindIdx;
    if (clamped !== activeFindIdx) {
      setActiveFindIdx(clamped);
      return;
    }
    const activeMark = marks[clamped];
    if (activeMark) {
      activeMark.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [isPdfActive, isTextReaderActive, findQuery, activeFindIdx, viewMode, fullText]);

  const onScroll = useCallback(() => {
    if (!pdf) return;
    const sc = scrollRef.current;
    if (!sc) return;
    const mid = sc.scrollTop + sc.clientHeight / 3;
    let best = 1;
    pageEls.current.forEach((el, n) => {
      if (el.offsetTop <= mid && n >= best) best = n;
    });
    setCurrent(best);
    setPageInput(String(best));
  }, [pdf]);

  const go = (n: number) => {
    if (!numPages) return;
    const c = Math.min(Math.max(1, n), numPages);
    scrollToPage(c);
  };

  const overlayFor = useMemo(() => {
    if (!highlight) return { page: -1, boxes: [] as NormalizedBox[], ring: false };
    if (explicitBoxes.length > 0) {
      return { page: highlight.page, boxes: explicitBoxes, ring: false };
    }
    if (highlight.text && textBox && textBox.key === hlKey) {
      return textBox.box
        ? { page: highlight.page, boxes: [textBox.box], ring: false }
        : { page: highlight.page, boxes: [], ring: true };
    }
    if (!highlight.text) return { page: highlight.page, boxes: [], ring: true };
    return { page: -1, boxes: [] as NormalizedBox[], ring: false };
  }, [highlight, explicitBoxes, textBox, hlKey]);

  const handleCopyFullText = async () => {
    if (!fullText) return;
    try {
      await navigator.clipboard.writeText(fullText);
      setCopiedAll(true);
      setSafeTimeout(() => setCopiedAll(false), 1800);
    } catch {
      return;
    }
  };

  const jumpFind = (delta: number) => {
    if (matchCount === 0) return;
    setActiveFindIdx((prev) => stepFindIndex(prev, delta, matchCount));
  };

  const renderFindControls = () =>
    findOpen ? (
      <div className="flex items-center gap-1 px-2 py-0.5 rounded-lg bg-desk border border-hairline-strong max-w-[260px] w-full">
        <Search className="w-3 h-3 text-ink-muted shrink-0" />
        <input
          ref={findInputRef}
          type="text"
          value={findQuery}
          onChange={(e) => {
            setFindQuery(e.target.value);
            setActiveFindIdx(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              jumpFind(e.shiftKey ? -1 : 1);
            } else if (e.key === 'Escape') {
              setFindOpen(false);
              setFindQuery('');
            }
          }}
          placeholder="Search inside document…"
          aria-label="Search inside document"
          className="flex-1 min-w-0 bg-transparent text-[11.5px] text-ink placeholder:text-ink-muted focus:outline-none"
        />
        {findQuery.trim() && (
          <span className="font-mono text-[10px] text-ink-muted tabular-nums shrink-0">
            {matchCount > 0 ? `${activeFindIdx + 1} / ${matchCount}` : '0 / 0'}
          </span>
        )}
        <button
          type="button"
          disabled={matchCount === 0}
          onClick={() => jumpFind(-1)}
          aria-label="Previous match"
          className="p-0.5 text-ink-muted hover:text-ink disabled:opacity-35"
        >
          <ChevronUp className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={matchCount === 0}
          onClick={() => jumpFind(1)}
          aria-label="Next match"
          className="p-0.5 text-ink-muted hover:text-ink disabled:opacity-35"
        >
          <ChevronDown className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => {
            setFindOpen(false);
            setFindQuery('');
          }}
          aria-label="Close find bar"
          className="p-0.5 text-ink-muted hover:text-ink"
        >
          <X className="w-3 h-3" />
        </button>
      </div>
    ) : (
      <button
        type="button"
        onClick={() => {
          setFindOpen(true);
          setSafeTimeout(() => findInputRef.current?.focus(), 20);
        }}
        className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-ink-secondary hover:text-ink hover:bg-desk border border-transparent hover:border-hairline transition-colors"
      >
        <Search className="w-3 h-3" />
        <span>Find</span>
      </button>
    );

  const btn = 'btn-subtle px-2 py-1 text-xs font-mono disabled:opacity-40';
  const activeBadgeMeta = getFormatMeta(docKind, filename, Boolean(pdf));
  const displayPageCount = pdf ? numPages : sortedPages.length;
  const hasChunks = Boolean(chunks && chunks.length > 0);

  const highlightCtx: HighlightContext = {
    findQuery,
    citationNeedle: highlight?.text?.trim() ?? '',
    activeFindIndex: activeFindIdx,
    findCounter: { current: 0 },
  };

  return (
    <div
      tabIndex={-1}
      onKeyDown={(e) => {
        if (canSearchDocument && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
          e.preventDefault();
          setFindOpen(true);
          setSafeTimeout(() => findInputRef.current?.focus(), 20);
        }
      }}
      className={`flex flex-col min-h-0 bg-desk text-ink border border-hairline focus:outline-none ${className ?? ''}`}
    >
      <style>{`@keyframes pdfPvPulse{0%{box-shadow:0 0 0 0 rgba(245,158,11,.55)}100%{box-shadow:0 0 0 14px rgba(245,158,11,0)}}.pdf-pv-pulse{animation:pdfPvPulse 1.2s ease-out 1}`}</style>

      <div className="shrink-0 bg-elevated border-b border-hairline">
        <div className="flex items-center gap-2 px-3 py-2">
          <div className="min-w-0 flex-1 flex items-center gap-2">
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-desk border border-hairline font-mono text-[10px] uppercase tracking-wider text-ink-muted shrink-0">
              {activeBadgeMeta.icon === 'code' ? (
                <FileCode2 className="w-3 h-3" />
              ) : activeBadgeMeta.icon === 'sheet' ? (
                <FileSpreadsheet className="w-3 h-3" />
              ) : activeBadgeMeta.icon === 'image' ? (
                <ImageIcon className="w-3 h-3" />
              ) : (
                <FileText className="w-3 h-3" />
              )}
              {activeBadgeMeta.label}
            </span>
            {title && (
              <div className="text-[12.5px] font-medium text-ink truncate min-w-0" title={title}>
                {title}
              </div>
            )}
            {isTextReaderActive && (displayPageCount > 0 || computedWordCount > 0) && (
              <span className="hidden sm:inline-flex items-center gap-1 font-mono text-[10.5px] text-ink-muted shrink-0 tabular-nums">
                {displayPageCount > 0 && <span>{displayPageCount} pp</span>}
                {displayPageCount > 0 && computedWordCount > 0 && <span>·</span>}
                {computedWordCount > 0 && (
                  <span>{computedWordCount.toLocaleString()} words</span>
                )}
              </span>
            )}
          </div>

          <button
            type="button"
            data-testid="pdf-annotations-toggle-btn"
            onClick={() => setAnnotationsOpen((prev) => !prev)}
            title={annotationsOpen ? 'Hide annotations sidebar' : 'Show annotations sidebar'}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border transition-colors shrink-0 ${
              annotationsOpen
                ? 'bg-accent-tint border-accent/50 text-accent'
                : 'bg-desk border-hairline text-ink-secondary hover:text-ink hover:border-hairline-strong'
            }`}
          >
            <Highlighter className="w-3 h-3" />
            <span className="hidden sm:inline">Notes</span>
            {annotations.length > 0 && (
              <span className="font-mono text-[10px] tabular-nums px-1 rounded bg-paper border border-hairline">
                {annotations.length}
              </span>
            )}
          </button>

          {onToggleScope && (
            <button
              type="button"
              onClick={onToggleScope}
              title={isScoped ? 'Remove from chat scope' : 'Scope this document to chat'}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border transition-colors shrink-0 ${
                isScoped
                  ? 'bg-amber-500/20 border-amber-500/60 text-ink'
                  : 'bg-desk border-hairline text-ink-secondary hover:text-ink hover:border-hairline-strong'
              }`}
            >
              <Pin className="w-3 h-3" />
              <span>{isScoped ? 'Scoped' : 'Scope'}</span>
            </button>
          )}

          {onChatWithDoc && (
            <button
              type="button"
              onClick={onChatWithDoc}
              title="Scope this document and start a grounded chat"
              className="btn-ink inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium shrink-0"
            >
              <MessageSquare className="w-3 h-3" />
              <span className="hidden sm:inline">Chat with Doc</span>
            </button>
          )}

          {onClose && (
            <button
              type="button"
              className="p-1 rounded-md text-ink-muted hover:text-ink hover:bg-desk transition-colors shrink-0"
              onClick={onClose}
              aria-label="Close reader"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {pdf && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-t border-hairline/70 bg-paper/60">
            <div className="flex items-center gap-2">
              <button
                type="button"
                className={btn}
                onClick={() => go(current - 1)}
                disabled={current <= 1}
                aria-label="Previous page"
              >
                ‹
              </button>
              <form
                className="flex items-center gap-1 font-mono text-xs text-ink-muted"
                onSubmit={(e) => {
                  e.preventDefault();
                  const n = parseInt(pageInput, 10);
                  if (!Number.isNaN(n)) go(n);
                }}
              >
                <input
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ''))}
                  className="w-10 text-center bg-paper border border-hairline rounded text-ink py-0.5 font-mono text-xs"
                  aria-label="Page number"
                />
                <span>/ {numPages}</span>
              </form>
              <button
                type="button"
                className={btn}
                onClick={() => go(current + 1)}
                disabled={current >= numPages}
                aria-label="Next page"
              >
                ›
              </button>
              <span className="w-px h-4 bg-hairline mx-1" />
              <button
                type="button"
                className={btn}
                onClick={() => {
                  setFitWidth(false);
                  setZoom(Math.max(0.25, +(scale - 0.15).toFixed(2)));
                }}
                aria-label="Zoom out"
              >
                −
              </button>
              <span className="font-mono text-xs text-ink-muted w-10 text-center">
                {Math.round(scale * 100)}%
              </span>
              <button
                type="button"
                className={btn}
                onClick={() => {
                  setFitWidth(false);
                  setZoom(Math.min(4, +(scale + 0.15).toFixed(2)));
                }}
                aria-label="Zoom in"
              >
                +
              </button>
              <button
                type="button"
                className={btn}
                onClick={() => setFitWidth(true)}
                aria-label="Fit width"
              >
                Fit
              </button>
            </div>
            <div className="flex items-center gap-1.5 flex-1 justify-end min-w-0">
              {renderFindControls()}
            </div>
          </div>
        )}

        {isImageDoc && !loading && (
          <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-t border-hairline/70 bg-paper/70">
            <div
              className="inline-flex p-0.5 rounded-lg bg-desk border border-hairline"
              role="group"
              aria-label="Image zoom mode"
            >
              <button
                type="button"
                data-testid="image-zoom-fit"
                onClick={() => setImageZoomMode('fit')}
                className={`px-2.5 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                  imageZoomMode === 'fit'
                    ? 'bg-elevated text-ink shadow-xs'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                Fit
              </button>
              <button
                type="button"
                data-testid="image-zoom-actual"
                onClick={() => setImageZoomMode('actual')}
                className={`px-2.5 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                  imageZoomMode === 'actual'
                    ? 'bg-elevated text-ink shadow-xs'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                100%
              </button>
            </div>

            {fullText && (
              <button
                type="button"
                onClick={() => void handleCopyFullText()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-ink-secondary hover:text-ink hover:bg-desk border border-transparent hover:border-hairline transition-colors shrink-0"
                title="Copy OCR extracted text"
              >
                {copiedAll ? (
                  <Check className="w-3 h-3 text-signal-done" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                <span>{copiedAll ? 'Copied' : 'Copy OCR'}</span>
              </button>
            )}
          </div>
        )}

        {isTextReaderActive && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-t border-hairline/70 bg-paper/70">
            <div className="inline-flex p-0.5 rounded-lg bg-desk border border-hairline">
              <button
                type="button"
                onClick={() => setViewMode('formatted')}
                className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                  viewMode === 'formatted'
                    ? 'bg-elevated text-ink shadow-xs'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                Formatted
              </button>
              <button
                type="button"
                onClick={() => setViewMode('raw')}
                className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                  viewMode === 'raw'
                    ? 'bg-elevated text-ink shadow-xs'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                Raw
              </button>
              {hasChunks && (
                <button
                  type="button"
                  onClick={() => setViewMode('chunks')}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                    viewMode === 'chunks'
                      ? 'bg-elevated text-ink shadow-xs'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  <Layers className="w-3 h-3" />
                  <span>Chunks ({chunks?.length})</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 flex-1 justify-end min-w-0">
              {renderFindControls()}
              <button
                type="button"
                onClick={() => void handleCopyFullText()}
                disabled={!fullText}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-ink-secondary hover:text-ink hover:bg-desk border border-transparent hover:border-hairline transition-colors disabled:opacity-40 shrink-0"
                title="Copy full document text"
              >
                {copiedAll ? (
                  <Check className="w-3 h-3 text-signal-done" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                <span>{copiedAll ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-1 min-h-0 overflow-hidden">
        <div ref={scrollRef} onScroll={onScroll} className="flex-1 min-h-0 overflow-auto relative">
          {loading && (
            <div className="p-6 font-mono text-xs text-ink-muted flex items-center gap-2">
              <span className="inline-block w-3 h-3 rounded-full border border-hairline-strong border-t-accent animate-spin" aria-hidden="true" />
              <span>Loading document…</span>
            </div>
          )}

          {selectionBubble && !loading && (
            <div
              ref={bubbleRef}
              data-testid="reader-selection-bubble"
              onMouseDown={(e) => {
                if ((e.target as HTMLElement).tagName !== 'TEXTAREA') {
                  e.preventDefault();
                }
              }}
              style={{
                top: `${selectionBubble.top}px`,
                left: `${selectionBubble.left}px`,
                transform: 'translateX(-50%)',
              }}
              className="absolute z-30 flex flex-col gap-1.5 p-1.5 rounded-2xl bg-elevated border border-hairline-strong shadow-lg"
            >
              <div className="inline-flex items-center gap-1 whitespace-nowrap">
                <div
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-desk border border-hairline"
                  role="group"
                  aria-label="Highlight color"
                >
                  {HIGHLIGHT_COLORS.map((color) => (
                    <button
                      key={color.id}
                      type="button"
                      data-testid={`reader-highlight-${color.id}-btn`}
                      disabled={savingAnnotation}
                      onClick={() => void handleSaveHighlight(color.id)}
                      title={`Highlight (${color.label})`}
                      aria-label={`Highlight ${color.label}`}
                      className={`w-4 h-4 rounded-full border transition-transform hover:scale-115 cursor-pointer disabled:opacity-50 ${color.swatchClass}`}
                    />
                  ))}
                </div>

                <button
                  type="button"
                  data-testid="reader-add-note-btn"
                  onClick={() => setNoteComposerOpen((prev) => !prev)}
                  title="Add Margin Note"
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                    noteComposerOpen
                      ? 'bg-accent-tint text-accent'
                      : 'text-ink-secondary hover:text-ink hover:bg-desk'
                  }`}
                >
                  <StickyNote className="w-3 h-3" />
                  <span>Note</span>
                </button>

                {onInsertCitedQuote && (
                  <button
                    type="button"
                    data-testid="reader-insert-quote-btn"
                    onClick={handleInsertSelectedQuote}
                    title="Insert Cited Quote into Manuscript"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium text-accent hover:bg-accent-tint transition-colors cursor-pointer"
                  >
                    <Quote className="w-3 h-3" />
                    <span>Cite</span>
                  </button>
                )}

                {onAskAboutSelection && (
                  <button
                    type="button"
                    data-testid="reader-ask-selection-btn"
                    onClick={handleAskSelectedQuote}
                    title="Ask Chat About Excerpt"
                    className="btn-ink inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer"
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>Ask Chat</span>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="reader-copy-quote-btn"
                  onClick={() => void handleCopySelectedQuote()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium text-ink-secondary hover:text-ink hover:bg-desk transition-colors cursor-pointer"
                >
                  {copiedQuote ? (
                    <Check className="w-3 h-3 text-signal-done" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copiedQuote ? 'Copied' : 'Copy quote'}</span>
                </button>
              </div>

              {noteComposerOpen && (
                <div className="w-[280px] p-2 rounded-xl bg-paper border border-hairline space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                      Margin Note · p. {selectionBubble.page}
                    </span>
                    <div className="flex items-center gap-1">
                      {HIGHLIGHT_COLORS.map((color) => (
                        <button
                          key={color.id}
                          type="button"
                          onClick={() => setNoteColor(color.id)}
                          aria-label={`Select ${color.label} note color`}
                          className={`w-3.5 h-3.5 rounded-full border ${color.swatchClass} ${
                            noteColor === color.id ? 'ring-2 ring-ink ring-offset-1' : 'opacity-60'
                          }`}
                        />
                      ))}
                    </div>
                  </div>
                  <textarea
                    data-testid="reader-note-input"
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    rows={2}
                    placeholder="Add a margin note for this passage…"
                    className="w-full rounded-md bg-desk border border-hairline-strong px-2 py-1.5 text-[11.5px] text-ink placeholder:text-ink-muted focus:outline-none focus:border-accent resize-y"
                  />
                  <VoiceDictationControl
                    ownerKey={`pdf-note:${docId}:${selectionBubble.page}`}
                    getText={() => noteDraft}
                    setDraftText={(next) => setNoteDraft(next)}
                    testId="pdf-voice-dictate-btn"
                    label="Dictate margin note"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setNoteComposerOpen(false);
                        setNoteDraft('');
                      }}
                      className="px-2 py-0.5 rounded text-[11px] text-ink-muted hover:text-ink hover:bg-desk"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      data-testid="reader-save-note-btn"
                      disabled={savingAnnotation}
                      onClick={() => void handleSaveHighlight(noteColor, noteDraft)}
                      className="btn-ink px-2.5 py-0.5 rounded text-[11px] font-medium disabled:opacity-50"
                    >
                      {savingAnnotation ? 'Saving…' : 'Save Note'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {isPdfActive && pdf && (
            <div
              ref={textBodyRef}
              onMouseUp={updateSelectionBubble}
              onKeyUp={updateSelectionBubble}
              className="py-3 px-4"
            >
              {sizes.map((size, i) => {
                const n = i + 1;
                return (
                  <PdfPageCanvas
                    key={`${viewerSessionKey}:${n}`}
                    pdf={pdf}
                    pageNumber={n}
                    size={size}
                    scale={scale}
                    overlays={overlayFor.page === n ? overlayFor.boxes : []}
                    findHighlights={pdfFindHighlightsByPage.get(n) ?? []}
                    annotations={annotationsByPage.get(n) ?? []}
                    activeAnnotationId={activeAnnotationId}
                    onSelectAnnotation={handleSelectAnnotationOnPage}
                    ring={overlayFor.page === n && overlayFor.ring}
                    register={register}
                  />
                );
              })}
            </div>
          )}

          {isImageDoc && !loading && (
            <div className="p-5 sm:p-6 space-y-6">
              <div
                data-testid="image-viewer-stage"
                className={`rounded-2xl border border-hairline bg-paper/80 p-4 sm:p-5 ${
                  imageZoomMode === 'actual' ? 'overflow-x-auto' : 'flex items-center justify-center'
                }`}
              >
                {imageLoadError ? (
                  <div className="py-10 text-center space-y-2 text-ink-muted">
                    <ImageIcon className="w-7 h-7 mx-auto opacity-50" />
                    <div className="text-[12.5px]">Unable to render image preview.</div>
                  </div>
                ) : (
                  <img
                    src={url}
                    alt={title || filename || 'Document image'}
                    onError={() => setImageLoadError(true)}
                    className={
                      imageZoomMode === 'fit'
                        ? 'max-w-full max-h-[70vh] object-contain rounded-xl border border-hairline shadow-sm mx-auto'
                        : 'max-w-none rounded-xl border border-hairline shadow-sm mx-auto'
                    }
                  />
                )}
              </div>

              {fullText && (
                <div
                  ref={textBodyRef}
                  onMouseUp={updateSelectionBubble}
                  onKeyUp={updateSelectionBubble}
                  className="max-w-3xl mx-auto space-y-2.5 pt-2 border-t border-hairline"
                >
                  <div className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-ink-muted">
                    Extracted Text (OCR)
                  </div>
                  <FormattedMarkdownSection markdown={fullText} ctx={highlightCtx} />
                </div>
              )}
            </div>
          )}

          {isTextReaderActive && (
            <div
              ref={textBodyRef}
              onMouseUp={updateSelectionBubble}
              onKeyUp={updateSelectionBubble}
              className="p-5 sm:p-6 max-w-3xl mx-auto"
            >
              {!fullText ? (
                <div className="py-10 text-center text-[13px] text-ink-muted">
                  No readable text is available for this document yet.
                </div>
              ) : viewMode === 'raw' ? (
                <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-[1.68] text-ink bg-paper border border-hairline rounded-xl p-4">
                  {renderHighlightedPlainText(fullText, highlightCtx)}
                </pre>
              ) : viewMode === 'chunks' && hasChunks ? (
                <div className="space-y-3">
                  {chunks!.map((ch, idx) => {
                    const pNum = ch.pageNumber ?? ch.page;
                    return (
                      <div
                        key={ch.id || ch.chunkId || idx}
                        data-doc-page={pNum}
                        className="rounded-xl border border-hairline bg-paper p-4 space-y-2"
                      >
                        <div className="flex items-center justify-between text-[10.5px] font-mono text-ink-muted">
                          <span>Chunk #{idx + 1}</span>
                          {pNum != null && <span>Page {pNum}</span>}
                        </div>
                        <div className="text-[13px] leading-relaxed text-ink whitespace-pre-wrap">
                          {renderHighlightedPlainText(ch.text, highlightCtx)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : rawText !== null && rawText.length > 0 ? (
                <FormattedMarkdownSection markdown={rawText} ctx={highlightCtx} />
              ) : sortedPages.length > 1 ? (
                <div className="space-y-6">
                  {sortedPages.map((pg) => (
                    <section
                      key={pg.pageNumber}
                      data-doc-page={pg.pageNumber}
                      className="space-y-3"
                    >
                      <div className="flex items-center gap-2 pt-1">
                        <span className="font-mono text-[10.5px] uppercase tracking-wider text-ink-muted px-2 py-0.5 rounded bg-paper border border-hairline">
                          Page {pg.pageNumber}
                        </span>
                        <span className="flex-1 h-px bg-hairline" />
                      </div>
                      <FormattedMarkdownSection markdown={pg.text} ctx={highlightCtx} />
                    </section>
                  ))}
                </div>
              ) : (
                <FormattedMarkdownSection markdown={fullText} ctx={highlightCtx} />
              )}
            </div>
          )}
        </div>

        {annotationsOpen && (
          <AnnotationsSidebar
            docId={docId}
            docTitle={title || filename || docId}
            annotations={annotations}
            activeAnnotationId={activeAnnotationId}
            loading={annotationsLoading}
            onJumpToAnnotation={handleJumpToAnnotation}
            onUpdateAnnotation={handleUpdateAnnotation}
            onDeleteAnnotation={handleDeleteAnnotation}
            onExport={handleExportAnnotations}
            onInsertCitedQuote={onInsertCitedQuote}
            onClose={() => setAnnotationsOpen(false)}
          />
        )}
      </div>
    </div>
  );
}

export default PdfPassageViewer;
