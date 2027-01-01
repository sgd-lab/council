import { getChromeApi } from './chromeTypes';
import {
  arrayBufferToBase64,
  extractPageMetadata,
  hasPdfMagicHeader,
  sanitizeClipFilename,
  type ClipperPdfBlobPayload,
  type ExtractedPageMetadata,
  type MetaTagEntry,
  type PageExtractionInput,
} from './clipperCore';

export interface ExtractPageMessage {
  type: 'EXTRACT_PAGE_DATA';
}

export interface FetchPdfBlobMessage {
  type: 'FETCH_PDF_BLOB';
  pdfUrl: string;
  title?: string;
  maxBytes?: number;
}

export interface ExtractedPageResponse {
  ok: true;
  input: PageExtractionInput;
  metadata: ExtractedPageMetadata;
}

export interface FetchPdfBlobResponse {
  ok: boolean;
  pdfBlob?: ClipperPdfBlobPayload;
  error?: string;
}

const DEFAULT_MAX_PDF_BYTES = 25 * 1024 * 1024;

export function collectMetaTagsFromDocument(doc: Document): MetaTagEntry[] {
  const nodes = Array.from(doc.querySelectorAll('meta'));
  const entries: MetaTagEntry[] = [];
  for (const el of nodes) {
    const content = el.getAttribute('content') ?? '';
    if (!content.trim()) continue;
    const name = el.getAttribute('name') ?? undefined;
    const property = el.getAttribute('property') ?? undefined;
    if (!name && !property) continue;
    entries.push({ name, property, content });
  }
  return entries;
}

export function extractArticleContentFromDocument(doc: Document): {
  articleMarkdown: string;
  articleHtml: string;
} {
  const root =
    doc.querySelector('article') ||
    doc.querySelector('main') ||
    doc.querySelector('[role="main"]') ||
    doc.body;
  if (!root) {
    return { articleMarkdown: '', articleHtml: '' };
  }
  const clone = root.cloneNode(true) as HTMLElement;
  const removable = clone.querySelectorAll('script, style, nav, footer, aside, noscript, iframe');
  for (const node of Array.from(removable)) {
    node.remove();
  }
  const text = (clone.innerText || clone.textContent || '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const html = clone.innerHTML.trim().slice(0, 1_500_000);
  return {
    articleMarkdown: text.slice(0, 1_000_000),
    articleHtml: html,
  };
}

export function buildPageExtractionFromWindow(win: Window): ExtractedPageResponse {
  const doc = win.document;
  const canonical =
    doc.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? undefined;
  const selectedText = win.getSelection?.()?.toString().trim() || undefined;
  const { articleMarkdown, articleHtml } = extractArticleContentFromDocument(doc);
  const input: PageExtractionInput = {
    url: win.location.href,
    documentTitle: doc.title,
    metaTags: collectMetaTagsFromDocument(doc),
    selectedText,
    articleMarkdown,
    articleHtml,
    canonicalUrl: canonical,
  };
  const metadata = extractPageMetadata(input);
  return { ok: true, input, metadata };
}

export async function fetchAuthenticatedPdfInPageContext(
  pdfUrl: string,
  title: string,
  maxBytes = DEFAULT_MAX_PDF_BYTES,
): Promise<FetchPdfBlobResponse> {
  try {
    const target = new URL(pdfUrl, window.location.href);
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return { ok: false, error: 'Unsupported PDF URL protocol.' };
    }
    const response = await fetch(target.toString(), {
      method: 'GET',
      credentials: 'include',
      mode: target.origin === window.location.origin ? 'same-origin' : 'cors',
    });
    if (!response.ok) {
      return { ok: false, error: `PDF fetch failed with HTTP ${response.status}.` };
    }
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength === 0) {
      return { ok: false, error: 'Fetched PDF payload is empty.' };
    }
    if (buffer.byteLength > maxBytes) {
      return { ok: false, error: `PDF exceeds maximum allowed size (${maxBytes} bytes).` };
    }
    const bytes = new Uint8Array(buffer);
    if (!hasPdfMagicHeader(bytes)) {
      return { ok: false, error: 'Fetched response is not a valid PDF (%PDF- header missing).' };
    }
    const filename = sanitizeClipFilename(title || 'paper', '.pdf');
    return {
      ok: true,
      pdfBlob: {
        filename,
        mimeType: 'application/pdf',
        base64: arrayBufferToBase64(bytes),
        byteLength: bytes.byteLength,
      },
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to capture PDF in browser context.',
    };
  }
}

function registerContentListeners(): void {
  const chromeApi = getChromeApi();
  if (!chromeApi || typeof window === 'undefined') return;

  chromeApi.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
    if (sender?.id && chromeApi.runtime.id && sender.id !== chromeApi.runtime.id) {
      return false;
    }
    const message = rawMessage as ExtractPageMessage | FetchPdfBlobMessage | null;
    if (!message || typeof message !== 'object') return false;

    if (message.type === 'EXTRACT_PAGE_DATA') {
      sendResponse(buildPageExtractionFromWindow(window));
      return false;
    }

    if (message.type === 'FETCH_PDF_BLOB') {
      void fetchAuthenticatedPdfInPageContext(
        message.pdfUrl,
        message.title ?? document.title,
        message.maxBytes,
      ).then((result) => sendResponse(result));
      return true;
    }

    return false;
  });
}

registerContentListeners();
