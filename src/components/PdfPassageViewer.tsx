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
  Columns2,
  Copy,
  Edit3,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Highlighter,
  Image as ImageIcon,
  Layers,
  Pin,
  Quote,
  Search,
  StickyNote,
  X,
} from 'lucide-react';
import { BrainResearchIcon, MessageAiIcon } from './icons';
import { councilClient, type LibraryDocumentDetail } from '../council/client';
import { useSafeTimeout } from '../hooks/useSafeTimeout';
import type { LibraryReadingStatus, PdfBbox } from '../council/types';
import {
  getReadingStatusMeta,
  LIBRARY_READING_STATUSES,
  normalizeReadingStatus,
} from '../council/libraryReadingStatus';
import {
  buildNormalizedPageText,
  computePdfMatchBoxes,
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
import { ChatMarkdown } from './chat/ChatMarkdown';
import { Button, Input, Menu, MenuItem, MenuPopup, MenuTrigger, Spinner } from './ui';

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
  targetBbox?: BboxInput | null;
  highlightCellText?: string | null;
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
  onOpenBesideDraft?: () => void;
  readingStatus?: LibraryReadingStatus;
  onChangeReadingStatus?: (status: LibraryReadingStatus) => void;
  onEditDetails?: () => void;
}

type TextViewMode = 'formatted' | 'raw' | 'chunks';

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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
              ? 'bg-warn-tint text-foreground px-0.5 rounded-xs ring-2 ring-signal-warn font-medium'
              : 'bg-warn-tint/60 text-foreground px-0.5 rounded-xs'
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
          className="bg-warn-tint text-foreground px-0.5 rounded-sm ring-1 ring-signal-warn"
        >
          {part}
        </mark>
      );
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
}

function FormattedMarkdownSection({
  markdown,
  ctx,
}: {
  markdown: string;
  ctx: HighlightContext;
}) {
  const hasActiveHighlight =
    ctx.findQuery.trim().length > 0 || ctx.citationNeedle.trim().length >= 4;

  if (!hasActiveHighlight) {
    return (
      <ChatMarkdown
        text={markdown}
        className="text-[13.5px] leading-[1.7] text-foreground"
      />
    );
  }

  return (
    <div className="space-y-3 text-[13.5px] leading-[1.72] text-foreground whitespace-pre-wrap">
      {renderHighlightedPlainText(markdown, ctx)}
    </div>
  );
}

export function PdfPassageViewer({
  docId,
  tabId,
  fileUrl,
  page,
  highlight,
  targetBbox,
  highlightCellText,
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
  onOpenBesideDraft,
  readingStatus,
  onChangeReadingStatus,
  onEditDetails,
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
  const [regionCrop, setRegionCrop] = useState<{
    pageNumber: number;
    bbox: NormalizedBox;
    dataUrl: string;
  } | null>(null);
  const [copiedCrop, setCopiedCrop] = useState(false);
  const { setSafeTimeout } = useSafeTimeout();
  const [annotations, setAnnotations] = useState<PdfAnnotationRecord[]>([]);
  const [annotationsLoading, setAnnotationsLoading] = useState(false);
  const [annotationsOpen, setAnnotationsOpen] = useState(false);
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null);
  const [noteComposerOpen, setNoteComposerOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [noteColor, setNoteColor] = useState<HighlightColor>('amber');
  const [savingAnnotation, setSavingAnnotation] = useState(false);
  const [annotationError, setAnnotationError] = useState<string | null>(null);

  const activeDocIdRef = useRef(docId);
  activeDocIdRef.current = docId;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textBodyRef = useRef<HTMLDivElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const pageEls = useRef(new Map<number, HTMLDivElement>());
  const measuredPagesRef = useRef(new Set<number>());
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
    setSavingAnnotation(false);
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
          if (cancelled) return;
          loadingTask = lib.getDocument({ url });
          doc = await loadingTask.promise;
          if (cancelled) {
            void doc.destroy?.();
            return;
          }
          const numPagesTotal = doc.numPages;
          let defaultW = 612;
          let defaultH = 792;
          if (numPagesTotal >= 1) {
            const firstPage = await doc.getPage(1);
            if (cancelled) return;
            const firstVp = firstPage.getViewport({ scale: 1 });
            defaultW = firstVp.width;
            defaultH = firstVp.height;
          }
          const knownSizes = new Map<number, PdfPageSize>();
          if (pages?.length) {
            for (const pg of pages) {
              const maybeW = (pg as { width?: number }).width;
              const maybeH = (pg as { height?: number }).height;
              if (
                typeof maybeW === 'number' &&
                maybeW > 0 &&
                typeof maybeH === 'number' &&
                maybeH > 0
              ) {
                knownSizes.set(pg.pageNumber, { w: maybeW, h: maybeH });
              }
            }
          }
          const initialSizes: PdfPageSize[] = new Array(numPagesTotal);
          for (let i = 1; i <= numPagesTotal; i += 1) {
            initialSizes[i - 1] =
              i === 1
                ? { w: defaultW, h: defaultH }
                : (knownSizes.get(i) ?? { w: defaultW, h: defaultH });
          }
          measuredPagesRef.current = new Set<number>(numPagesTotal >= 1 ? [1] : []);
          setSizes(initialSizes);
          setPdf(doc);
          setLoading(false);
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

  // Defer all-page PDF.js getTextContent() extraction until Find is actually opened.
  useEffect(() => {
    if (!pdf || !findOpen || pdfPageTexts.length > 0) return;
    let cancelled = false;
    (async () => {
      try {
        const total = pdf.numPages;
        const extracted: Array<PdfPageTextEntry | undefined> = new Array(total);
        const concurrency = Math.min(4, Math.max(1, total));
        let nextPage = 1;
        const worker = async () => {
          while (!cancelled) {
            const pageNum = nextPage;
            nextPage += 1;
            if (pageNum > total) break;
            const p = await pdf.getPage(pageNum);
            if (cancelled) return;
            const vp = p.getViewport({ scale: 1 });
            const content = await p.getTextContent();
            if (cancelled) return;
            const items = extractPdfTextItems(content);
            const { text } = buildNormalizedPageText(items);
            extracted[pageNum - 1] = {
              pageNumber: pageNum,
              text,
              items,
              viewport: { width: vp.width, height: vp.height, transform: vp.transform },
            };
          }
        };
        await Promise.all(Array.from({ length: concurrency }, () => worker()));
        if (!cancelled) {
          setPdfPageTexts(extracted.filter((e): e is PdfPageTextEntry => Boolean(e)));
        }
      } catch {
        // Fallback to server-extracted sortedPages text when PDF.js text extraction fails.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdf, findOpen, pdfPageTexts.length]);

  const effectivePdfSearchPages = useMemo<PdfPageTextEntry[]>(() => {
    if (pdfPageTexts.length > 0) return pdfPageTexts;
    return sortedPages.map((pg) => ({ pageNumber: pg.pageNumber, text: pg.text }));
  }, [pdfPageTexts, sortedPages]);

  const pdfSearchPageByNumber = useMemo(() => {
    const map = new Map<number, PdfPageTextEntry>();
    for (const entry of effectivePdfSearchPages) {
      map.set(entry.pageNumber, entry);
    }
    return map;
  }, [effectivePdfSearchPages]);

  const pdfFindMatches = useMemo(() => {
    if (!isPdfActive || !findOpen) return [];
    return findPdfTextMatches(effectivePdfSearchPages, findQuery, { deferBoxes: true });
  }, [isPdfActive, findOpen, effectivePdfSearchPages, findQuery]);

  const activePdfFindPage = useMemo(() => {
    if (pdfFindMatches.length === 0) return -1;
    const clamped = activeFindIdx >= pdfFindMatches.length ? 0 : activeFindIdx;
    return pdfFindMatches[clamped]?.pageNumber ?? -1;
  }, [pdfFindMatches, activeFindIdx]);

  const pdfFindHighlightsByPage = useMemo(() => {
    const byPage = new Map<number, PdfPageFindHighlight[]>();
    if (!isPdfActive || pdfFindMatches.length === 0) return byPage;
    const minVisiblePage = Math.max(1, current - 4);
    const maxVisiblePage = current + 4;
    pdfFindMatches.forEach((match, idx) => {
      const pNum = match.pageNumber;
      if (pNum !== activePdfFindPage && (pNum < minVisiblePage || pNum > maxVisiblePage)) {
        return;
      }
      const pageEntry = pdfSearchPageByNumber.get(pNum);
      const boxes =
        match.boxes.length > 0
          ? match.boxes
          : pageEntry
            ? computePdfMatchBoxes(pageEntry, match)
            : [];
      if (boxes.length === 0) return;
      const clampedActiveIdx = activeFindIdx >= pdfFindMatches.length ? 0 : activeFindIdx;
      const isActive = idx === clampedActiveIdx;
      const list = byPage.get(pNum) ?? [];
      boxes.forEach((box, boxIdx) => {
        list.push({
          id: `${match.id}:${boxIdx}`,
          box,
          isActive,
        });
      });
      byPage.set(pNum, list);
    });
    return byPage;
  }, [isPdfActive, pdfFindMatches, activeFindIdx, current, activePdfFindPage, pdfSearchPageByNumber]);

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
      if (e.key === 'Escape' && (selectionBubble || noteComposerOpen)) {
        e.preventDefault();
        e.stopPropagation();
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
  }, [canSelectReaderText, noteComposerOpen, selectionBubble]);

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

  const handleInsertSelectedQuote = (mode: 'quote' | 'paraphrase' = 'quote') => {
    if (!selectionBubble || !onInsertCitedQuote) return;
    const payload: CitedPdfQuotePayload = {
      docId,
      title: title || filename || docId,
      page: selectionBubble.page,
      quote: selectionBubble.text,
      mode,
    };
    setSelectionBubble(null);
    setNoteComposerOpen(false);
    window.getSelection()?.removeAllRanges();
    onInsertCitedQuote(payload);
  };

  const handleSaveHighlight = async (color: HighlightColor, noteText = '') => {
    if (!selectionBubble || savingAnnotation) return;
    const originDocId = docId;
    setSavingAnnotation(true);
    setAnnotationError(null);
    try {
      const created = await createDocumentAnnotation(originDocId, {
        page: selectionBubble.page,
        rects: selectionBubble.rects,
        quote: selectionBubble.text,
        note: noteText.trim(),
        color,
      });
      if (activeDocIdRef.current !== originDocId) return;
      setAnnotations((prev) => [...prev, created]);
      setActiveAnnotationId(created.id);
      if (noteText.trim()) {
        setAnnotationsOpen(true);
      }
      setSelectionBubble(null);
      setNoteComposerOpen(false);
      setNoteDraft('');
      window.getSelection()?.removeAllRanges();
    } catch (err) {
      if (activeDocIdRef.current === originDocId) {
        setAnnotationError(err instanceof Error ? err.message : 'Failed to save annotation.');
      }
    } finally {
      if (activeDocIdRef.current === originDocId) {
        setSavingAnnotation(false);
      }
    }
  };

  const handleUpdateAnnotation = async (
    annotationId: string,
    patch: { note?: string; color?: HighlightColor; tags?: string[] },
  ) => {
    const originDocId = docId;
    setAnnotationError(null);
    try {
      const updated = await updateDocumentAnnotation(originDocId, annotationId, patch);
      if (activeDocIdRef.current !== originDocId) return;
      setAnnotations((prev) => prev.map((item) => (item.id === annotationId ? updated : item)));
    } catch (err) {
      if (activeDocIdRef.current === originDocId) {
        setAnnotationError(err instanceof Error ? err.message : 'Failed to update annotation.');
      }
    }
  };

  const handleDeleteAnnotation = async (annotationId: string) => {
    const originDocId = docId;
    setAnnotationError(null);
    try {
      await deleteDocumentAnnotation(originDocId, annotationId);
      if (activeDocIdRef.current !== originDocId) return;
      setAnnotations((prev) => prev.filter((item) => item.id !== annotationId));
      setActiveAnnotationId((prev) => (prev === annotationId ? null : prev));
    } catch (err) {
      if (activeDocIdRef.current === originDocId) {
        setAnnotationError(err instanceof Error ? err.message : 'Failed to delete annotation.');
      }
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
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  useEffect(() => {
    const sc = scrollRef.current;
    if (!sc || !pdf) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const prevScale = scaleRef.current;
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      const nextScale = Math.max(0.25, Math.min(4, +(prevScale * factor).toFixed(3)));
      if (Math.abs(nextScale - prevScale) < 0.002) return;

      const rect = sc.getBoundingClientRect();
      const pointerX = e.clientX - rect.left;
      const pointerY = e.clientY - rect.top;
      const ratio = nextScale / prevScale;
      const targetScrollLeft = (sc.scrollLeft + pointerX) * ratio - pointerX;
      const targetScrollTop = (sc.scrollTop + pointerY) * ratio - pointerY;

      setFitWidth(false);
      setZoom(nextScale);
      requestAnimationFrame(() => {
        sc.scrollLeft = Math.max(0, targetScrollLeft);
        sc.scrollTop = Math.max(0, targetScrollTop);
      });
    };
    sc.addEventListener('wheel', onWheel, { passive: false });
    return () => sc.removeEventListener('wheel', onWheel);
  }, [pdf]);

  const scrollToPage = useCallback((n: number, smooth = true) => {
    const el = pageEls.current.get(n);
    const sc = scrollRef.current;
    if (!el || !sc) return;
    sc.scrollTo({ top: el.offsetTop - 12, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  const effectiveHighlight = useMemo<PdfHighlight | null>(() => {
    if (!highlight && !targetBbox && !highlightCellText) return null;
    const resolvedPage = highlight?.page ?? page ?? 1;
    const resolvedText = highlightCellText?.trim() || highlight?.text;
    const resolvedBbox = targetBbox ?? highlight?.bbox;
    return {
      page: resolvedPage,
      bbox: resolvedBbox,
      bboxes: highlight?.bboxes,
      text: resolvedText,
    };
  }, [highlight, targetBbox, highlightCellText, page]);

  const targetPage = effectiveHighlight?.page ?? page;

  // Lazily refine individual page dimensions near the active viewport / target page
  // so mixed-size PDFs (e.g. landscape pages) update accurately without blocking initial open.
  useEffect(() => {
    if (!pdf || pdf.numPages <= 1) return;
    const candidates = new Set<number>();
    const addWindow = (center: number) => {
      const start = Math.max(1, center - 2);
      const end = Math.min(pdf.numPages, center + 2);
      for (let p = start; p <= end; p += 1) {
        if (!measuredPagesRef.current.has(p)) candidates.add(p);
      }
    };
    addWindow(current);
    if (targetPage && targetPage >= 1 && targetPage <= pdf.numPages) {
      addWindow(targetPage);
    }
    if (candidates.size === 0) return;

    let cancelled = false;
    (async () => {
      const updates: Array<{ index: number; size: PdfPageSize }> = [];
      for (const pNum of candidates) {
        if (cancelled) return;
        try {
          const p = await pdf.getPage(pNum);
          if (cancelled) return;
          const vp = p.getViewport({ scale: 1 });
          measuredPagesRef.current.add(pNum);
          updates.push({ index: pNum - 1, size: { w: vp.width, h: vp.height } });
        } catch {
          // keep estimated dimensions
        }
      }
      if (cancelled || updates.length === 0) return;
      setSizes((prev) => {
        let changed = false;
        let next: PdfPageSize[] | null = null;
        for (const { index, size } of updates) {
          const cur = prev[index];
          if (!cur) continue;
          if (Math.abs(cur.w - size.w) > 0.5 || Math.abs(cur.h - size.h) > 0.5) {
            if (!next) next = [...prev];
            next[index] = size;
            changed = true;
          }
        }
        return changed && next ? next : prev;
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [pdf, current, targetPage]);
  const explicitBoxes = useMemo<NormalizedBox[]>(() => {
    if (!effectiveHighlight) return [];
    const list: NormalizedBox[] = [];
    if (effectiveHighlight.bboxes?.length) {
      for (const b of effectiveHighlight.bboxes) {
        if (!b.page || b.page === effectiveHighlight.page) list.push(toBox(b));
      }
    }
    if (effectiveHighlight.bbox) {
      list.push(toBox(effectiveHighlight.bbox));
    }
    return list;
  }, [effectiveHighlight]);

  const hlKey = effectiveHighlight
    ? `${effectiveHighlight.page}|${explicitBoxes.map((b) => b.join(',')).join(';')}|${effectiveHighlight.text ?? ''}`
    : '';

  useEffect(() => {
    if (!pdf || !effectiveHighlight || explicitBoxes.length > 0 || !effectiveHighlight.text) {
      setTextBox(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const p = await pdf.getPage(effectiveHighlight.page);
        const box = await findTextBbox(p, effectiveHighlight.text ?? '');
        if (!cancelled) setTextBox({ page: effectiveHighlight.page, box, key: hlKey });
      } catch {
        if (!cancelled) setTextBox({ page: effectiveHighlight.page, box: null, key: hlKey });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdf, effectiveHighlight, explicitBoxes.length, hlKey]);

  const activeTargetBox = useMemo<NormalizedBox | null>(() => {
    if (explicitBoxes.length > 0) return explicitBoxes[0];
    if (textBox && textBox.key === hlKey && textBox.box) return textBox.box;
    return null;
  }, [explicitBoxes, textBox, hlKey]);

  useEffect(() => {
    if (!pdf || !targetPage) return;
    const n = Math.min(Math.max(1, targetPage), numPages);
    const t = setTimeout(() => {
      const pageEl = pageEls.current.get(n);
      const sc = scrollRef.current;
      if (pageEl && sc && activeTargetBox) {
        const cellTop = Math.max(
          0,
          pageEl.offsetTop + activeTargetBox[1] * pageEl.offsetHeight - sc.clientHeight / 3,
        );
        sc.scrollTo({ top: cellTop, behavior: 'smooth' });
        return;
      }
      scrollToPage(n);
    }, 60);
    return () => clearTimeout(t);
  }, [pdf, targetPage, hlKey, numPages, activeTargetBox, scrollToPage]);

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
      const pageEntry = pdfSearchPageByNumber.get(activeMatch.pageNumber);
      const firstBox =
        activeMatch.boxes[0] ??
        (pageEntry ? computePdfMatchBoxes(pageEntry, activeMatch)[0] : undefined);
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
  }, [isPdfActive, findQuery, pdfFindMatches, activeFindIdx, scrollToPage, pdfSearchPageByNumber]);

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
    if (!effectiveHighlight) return { page: -1, boxes: [] as NormalizedBox[], ring: false };
    if (explicitBoxes.length > 0) {
      return { page: effectiveHighlight.page, boxes: explicitBoxes, ring: false };
    }
    if (effectiveHighlight.text && textBox && textBox.key === hlKey) {
      return textBox.box
        ? { page: effectiveHighlight.page, boxes: [textBox.box], ring: false }
        : { page: effectiveHighlight.page, boxes: [], ring: true };
    }
    if (!effectiveHighlight.text) return { page: effectiveHighlight.page, boxes: [], ring: true };
    return { page: -1, boxes: [] as NormalizedBox[], ring: false };
  }, [effectiveHighlight, explicitBoxes, textBox, hlKey]);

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
              e.preventDefault();
              e.stopPropagation();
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
        <Button
          variant="ghost"
          size="icon-micro"
          disabled={matchCount === 0}
          onClick={() => jumpFind(-1)}
          aria-label="Previous match"
        >
          <ChevronUp className="w-3.5 h-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-micro"
          disabled={matchCount === 0}
          onClick={() => jumpFind(1)}
          aria-label="Next match"
        >
          <ChevronDown className="w-3.5 h-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-micro"
          onClick={() => {
            setFindOpen(false);
            setFindQuery('');
          }}
          aria-label="Close find bar"
        >
          <X className="w-3 h-3" />
        </Button>
      </div>
    ) : (
      <Button
        variant="ghost"
        size="xs"
        onClick={() => {
          setFindOpen(true);
          setSafeTimeout(() => findInputRef.current?.focus(), 20);
        }}
        className="text-muted-foreground hover:text-foreground"
      >
        <Search className="w-3 h-3" />
        <span>Find</span>
      </Button>
    );

  const activeBadgeMeta = getFormatMeta(docKind, filename, Boolean(pdf));
  const displayPageCount = pdf ? numPages : sortedPages.length;
  const hasChunks = Boolean(chunks && chunks.length > 0);

  const highlightCtx: HighlightContext = {
    findQuery,
    citationNeedle: effectiveHighlight?.text?.trim() ?? '',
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
      className={`flex flex-col min-h-0 bg-surface text-foreground focus:outline-none ${className ?? ''}`}
    >
      <div className="shrink-0 bg-surface border-b border-border">
        <div className="min-h-10 flex flex-wrap items-center gap-2 px-3 py-1.5">
          <div className="min-w-0 flex-1 flex items-center gap-2">
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-recessed border border-border font-mono text-[10px] uppercase tracking-wider text-muted-foreground shrink-0">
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
              <div className="text-[12.5px] font-medium text-foreground truncate min-w-0" title={title}>
                {title}
              </div>
            )}
            {isTextReaderActive && (displayPageCount > 0 || computedWordCount > 0) && (
              <span className="hidden sm:inline-flex items-center gap-1 font-mono text-[10.5px] text-muted-foreground shrink-0 tabular-nums">
                {displayPageCount > 0 && <span>{displayPageCount} pp</span>}
                {displayPageCount > 0 && computedWordCount > 0 && <span>·</span>}
                {computedWordCount > 0 && (
                  <span>{computedWordCount.toLocaleString()} words</span>
                )}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              variant={annotationsOpen ? 'outline' : 'ghost'}
              size="xs"
              data-testid="pdf-annotations-toggle-btn"
              onClick={() => setAnnotationsOpen((prev) => !prev)}
              title={annotationsOpen ? 'Hide annotations sidebar' : 'Show annotations sidebar'}
              className={annotationsOpen ? 'bg-accent-tint border-accent/50 text-accent' : 'text-muted-foreground hover:text-foreground'}
            >
              <Highlighter className="w-3 h-3" />
              <span className="hidden sm:inline">Notes</span>
              {annotations.length > 0 && (
                <span className="font-mono text-[10px] tabular-nums px-1 rounded bg-surface border border-border">
                  {annotations.length}
                </span>
              )}
            </Button>

            {onChangeReadingStatus && (
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="xs"
                      aria-label={`Reading status: ${getReadingStatusMeta(readingStatus).label}`}
                      data-testid="pdf-reader-reading-status-trigger"
                      className="text-muted-foreground hover:text-foreground"
                    />
                  }
                >
                  <span
                    aria-hidden="true"
                    className={`size-1.5 rounded-full ${getReadingStatusMeta(readingStatus).dotClassName}`}
                  />
                  <span className="hidden sm:inline">{getReadingStatusMeta(readingStatus).label}</span>
                  <ChevronDown className="w-3 h-3 opacity-60" aria-hidden="true" />
                </MenuTrigger>
                <MenuPopup align="end">
                  {LIBRARY_READING_STATUSES.map((opt) => {
                    const isCurrent = normalizeReadingStatus(readingStatus) === opt.id;
                    return (
                      <MenuItem
                        key={opt.id}
                        onClick={() => onChangeReadingStatus(opt.id)}
                      >
                        <span aria-hidden="true" className={`size-1.5 rounded-full ${opt.dotClassName}`} />
                        <span className="flex-1">{opt.label}</span>
                        {isCurrent && <Check className="w-3 h-3 text-accent" aria-hidden="true" />}
                      </MenuItem>
                    );
                  })}
                </MenuPopup>
              </Menu>
            )}

            {onEditDetails && (
              <Button
                variant="ghost"
                size="xs"
                onClick={onEditDetails}
                title="Edit paper title, authors, year, venue, and DOI"
                aria-label="Edit paper details"
                data-testid="pdf-reader-edit-details-btn"
                className="text-muted-foreground hover:text-foreground"
              >
                <Edit3 className="w-3 h-3" aria-hidden="true" />
                <span className="hidden md:inline">Details</span>
              </Button>
            )}

            {onToggleScope && (
              <Button
                variant={isScoped ? 'outline' : 'ghost'}
                size="xs"
                onClick={onToggleScope}
                title={isScoped ? 'Remove from chat scope' : 'Scope this document to chat'}
                className={
                  isScoped
                    ? 'bg-warn-tint border-warn-border text-signal-warn'
                    : 'text-muted-foreground hover:text-foreground'
                }
              >
                <Pin className="w-3 h-3" />
                <span>{isScoped ? 'Scoped' : 'Scope'}</span>
              </Button>
            )}

            {onOpenBesideDraft && (
              <Button
                variant="outline"
                size="xs"
                onClick={onOpenBesideDraft}
                data-testid="reader-open-beside-draft-btn"
                title="Open this paper on the left beside your Draft Studio"
                className="gap-1 border-accent/35 text-ink hover:bg-accent-tint/50"
              >
                <Columns2 className="w-3 h-3 text-accent" aria-hidden="true" />
                <span className="hidden sm:inline">Beside draft</span>
              </Button>
            )}

            {onChatWithDoc && (
              <Button
                size="xs"
                onClick={onChatWithDoc}
                title="Scope this document and start a grounded chat"
              >
                <MessageAiIcon className="w-3 h-3" />
                <span className="hidden sm:inline">Chat with Doc</span>
              </Button>
            )}

            {onClose && (
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={onClose}
                aria-label="Close reader"
              >
                <X className="w-3.5 h-3.5" />
              </Button>
            )}
          </div>
        </div>

        {(pdf || (isImageDoc && !loading) || isTextReaderActive) && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-t border-border/70 bg-surface-raised/50">
            {pdf ? (
              <>
                <div className="flex items-center gap-1">
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => go(current - 1)}
                    disabled={current <= 1}
                    aria-label="Previous page"
                    className="font-mono px-2"
                  >
                    ‹
                  </Button>
                  <form
                    className="flex items-center gap-1 font-mono text-[11.5px] text-muted-foreground"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const n = parseInt(pageInput, 10);
                      if (!Number.isNaN(n)) go(n);
                    }}
                  >
                    <Input
                      size="sm"
                      value={pageInput}
                      onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ''))}
                      className="w-11 h-6 text-center px-1 font-mono text-[11.5px] tabular-nums"
                      aria-label="Page number"
                    />
                    <span className="tabular-nums">/ {numPages}</span>
                  </form>
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => go(current + 1)}
                    disabled={current >= numPages}
                    aria-label="Next page"
                    className="font-mono px-2"
                  >
                    ›
                  </Button>
                  <span className="w-px h-4 bg-border mx-1" aria-hidden="true" />
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      setFitWidth(false);
                      setZoom(Math.max(0.25, +(scale - 0.15).toFixed(2)));
                    }}
                    aria-label="Zoom out"
                    className="font-mono px-2"
                  >
                    −
                  </Button>
                  <span className="font-mono text-[11px] text-muted-foreground w-10 text-center tabular-nums">
                    {Math.round(scale * 100)}%
                  </span>
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      setFitWidth(false);
                      setZoom(Math.min(4, +(scale + 0.15).toFixed(2)));
                    }}
                    aria-label="Zoom in"
                    className="font-mono px-2"
                  >
                    +
                  </Button>
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => setFitWidth(true)}
                    aria-label="Fit width"
                    className="font-mono"
                  >
                    Fit
                  </Button>
                </div>
                <div className="flex items-center gap-1.5 flex-1 justify-end min-w-0">
                  {renderFindControls()}
                </div>
              </>
            ) : isImageDoc && !loading ? (
              <>
                <div
                  className="inline-flex p-0.5 rounded-lg bg-recessed border border-border"
                  role="group"
                  aria-label="Image zoom mode"
                >
                  <Button
                    variant={imageZoomMode === 'fit' ? 'outline' : 'ghost'}
                    size="micro"
                    data-testid="image-zoom-fit"
                    onClick={() => setImageZoomMode('fit')}
                    className={imageZoomMode === 'fit' ? 'bg-surface shadow-xs' : 'text-muted-foreground'}
                  >
                    Fit
                  </Button>
                  <Button
                    variant={imageZoomMode === 'actual' ? 'outline' : 'ghost'}
                    size="micro"
                    data-testid="image-zoom-actual"
                    onClick={() => setImageZoomMode('actual')}
                    className={imageZoomMode === 'actual' ? 'bg-surface shadow-xs' : 'text-muted-foreground'}
                  >
                    100%
                  </Button>
                </div>
                {fullText && (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => void handleCopyFullText()}
                    title="Copy OCR extracted text"
                  >
                    {copiedAll ? (
                      <Check className="w-3 h-3 text-signal-done" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    <span>{copiedAll ? 'Copied' : 'Copy OCR'}</span>
                  </Button>
                )}
              </>
            ) : (
              <>
                <div className="inline-flex p-0.5 rounded-lg bg-recessed border border-border">
                  <Button
                    variant={viewMode === 'formatted' ? 'outline' : 'ghost'}
                    size="micro"
                    onClick={() => setViewMode('formatted')}
                    className={viewMode === 'formatted' ? 'bg-surface shadow-xs' : 'text-muted-foreground'}
                  >
                    Formatted
                  </Button>
                  <Button
                    variant={viewMode === 'raw' ? 'outline' : 'ghost'}
                    size="micro"
                    onClick={() => setViewMode('raw')}
                    className={viewMode === 'raw' ? 'bg-surface shadow-xs' : 'text-muted-foreground'}
                  >
                    Raw
                  </Button>
                  {hasChunks && (
                    <Button
                      variant={viewMode === 'chunks' ? 'outline' : 'ghost'}
                      size="micro"
                      onClick={() => setViewMode('chunks')}
                      className={viewMode === 'chunks' ? 'bg-surface shadow-xs' : 'text-muted-foreground'}
                    >
                      <Layers className="w-3 h-3" />
                      <span>Chunks ({chunks?.length})</span>
                    </Button>
                  )}
                </div>

                <div className="flex items-center gap-1.5 flex-1 justify-end min-w-0">
                  {renderFindControls()}
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => void handleCopyFullText()}
                    disabled={!fullText}
                    title="Copy full document text"
                  >
                    {copiedAll ? (
                      <Check className="w-3 h-3 text-signal-done" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    <span>{copiedAll ? 'Copied' : 'Copy'}</span>
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {regionCrop && (
        <div
          data-testid="pdf-region-crop-bar"
          className="px-3 py-2 bg-desk border-b border-hairline flex flex-wrap items-center justify-between gap-2 shrink-0"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={regionCrop.dataUrl}
              alt={`Cropped region from page ${regionCrop.pageNumber}`}
              className="h-9 max-w-[120px] object-contain rounded border border-hairline bg-white"
            />
            <div className="text-[11.5px] text-ink-secondary">
              <span className="font-medium text-ink">Region crop</span> · p. {regionCrop.pageNumber}
              <span className="hidden sm:inline text-ink-muted"> (Alt+drag on any PDF page)</span>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                const slug = sanitizeDownloadSlug(title || filename || docId, 'pdf-crop');
                triggerDataUrlDownload(regionCrop.dataUrl, `${slug}-p${regionCrop.pageNumber}-crop.png`);
              }}
            >
              <span>Download PNG</span>
            </Button>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                void fetch(regionCrop.dataUrl)
                  .then((r) => r.blob())
                  .then((blob) => {
                    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
                      return navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
                    }
                    return navigator.clipboard?.writeText(regionCrop.dataUrl);
                  })
                  .then(() => {
                    setCopiedCrop(true);
                    setSafeTimeout(() => setCopiedCrop(false), 1600);
                  })
                  .catch(() => {});
              }}
            >
              {copiedCrop ? <Check className="w-3 h-3 text-signal-done" /> : <Copy className="w-3 h-3" />}
              <span>{copiedCrop ? 'Copied' : 'Copy'}</span>
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => setRegionCrop(null)}
              aria-label="Close region crop preview"
            >
              <X className="w-3.5 h-3.5" />
            </Button>
          </div>
        </div>
      )}

      {annotationError && (
        <div
          role="alert"
          className="px-3 py-1.5 bg-error-tint border-b border-error-border text-signal-error text-xs flex items-center justify-between gap-2 shrink-0"
        >
          <span className="truncate">{annotationError}</span>
          <button
            type="button"
            onClick={() => setAnnotationError(null)}
            aria-label="Dismiss annotation error"
            className="text-signal-error hover:opacity-80 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="flex flex-1 min-h-0 overflow-hidden">
        <div ref={scrollRef} onScroll={onScroll} className="flex-1 min-h-0 overflow-auto relative">
          {loading && (
            <div className="p-6 font-mono text-xs text-muted-foreground flex items-center gap-2" aria-busy="true">
              <Spinner size="xs" />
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
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-surface border border-border"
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
                      className={`w-4 h-4 rounded-full border transition-transform hover:scale-115 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${color.swatchClass}`}
                    />
                  ))}
                </div>

                <Button
                  variant={noteComposerOpen ? 'outline' : 'ghost'}
                  size="micro"
                  data-testid="reader-add-note-btn"
                  onClick={() => setNoteComposerOpen((prev) => !prev)}
                  title="Add Margin Note"
                  className={noteComposerOpen ? 'bg-accent-tint text-accent border-accent/40' : ''}
                >
                  <StickyNote className="w-3 h-3" />
                  <span>Note</span>
                </Button>

                {onInsertCitedQuote && (
                  <>
                    <Button
                      variant="default"
                      size="micro"
                      data-testid="reader-send-to-draft-btn"
                      onClick={() => handleInsertSelectedQuote('quote')}
                      title={`Send exact quote + (p. ${selectionBubble.page}) citation into Draft`}
                      className="gap-1"
                    >
                      <Quote className="w-3 h-3" aria-hidden="true" />
                      <span>Send to Draft</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="micro"
                      data-testid="reader-send-paraphrase-btn"
                      onClick={() => handleInsertSelectedQuote('paraphrase')}
                      title={`Insert (p. ${selectionBubble.page}) citation anchor into Draft`}
                      className="text-accent hover:bg-accent-tint font-mono text-[10.5px] tabular-nums"
                    >
                      <span>Cite p. {selectionBubble.page}</span>
                    </Button>
                  </>
                )}

                {onAskAboutSelection && (
                  <Button
                    size="micro"
                    data-testid="reader-ask-selection-btn"
                    onClick={handleAskSelectedQuote}
                    title="Ask Chat About Excerpt"
                  >
                    <BrainResearchIcon className="w-3 h-3" />
                    <span>Ask Chat</span>
                  </Button>
                )}

                <Button
                  variant="ghost"
                  size="micro"
                  data-testid="reader-copy-quote-btn"
                  onClick={() => void handleCopySelectedQuote()}
                >
                  {copiedQuote ? (
                    <Check className="w-3 h-3 text-signal-done" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copiedQuote ? 'Copied' : 'Copy'}</span>
                </Button>
              </div>

              {noteComposerOpen && (
                <div className="w-[280px] p-2 rounded-xl bg-surface border border-border space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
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
                            noteColor === color.id ? 'ring-2 ring-foreground ring-offset-1' : 'opacity-60'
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
                    className="w-full rounded-md bg-surface-raised border border-input px-2 py-1.5 text-[11.5px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent resize-y"
                  />
                  <VoiceDictationControl
                    ownerKey={`pdf-note:${docId}:${selectionBubble.page}`}
                    getText={() => noteDraft}
                    setDraftText={(next) => setNoteDraft(next)}
                    testId="pdf-voice-dictate-btn"
                    label="Dictate margin note"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <Button
                      variant="ghost"
                      size="micro"
                      onClick={() => {
                        setNoteComposerOpen(false);
                        setNoteDraft('');
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      size="micro"
                      data-testid="reader-save-note-btn"
                      disabled={savingAnnotation}
                      onClick={() => void handleSaveHighlight(noteColor, noteDraft)}
                    >
                      {savingAnnotation ? 'Saving…' : 'Save Note'}
                    </Button>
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
                    onRegionCrop={(payload) => {
                      setCopiedCrop(false);
                      setRegionCrop(payload);
                    }}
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
