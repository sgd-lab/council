import { getChromeApi, type ChromeExtensionApi } from './chromeTypes';
import {
  arrayBufferToBase64,
  buildClipperHealthRequest,
  buildClipperIngestPayload,
  buildClipperIngestRequest,
  DEFAULT_COUNCIL_ENDPOINT,
  hasPdfMagicHeader,
  isLoopbackEndpoint,
  sanitizeClipFilename,
  type ClipperConnectionConfig,
  type ClipperHealthResponse,
  type ClipperIngestResponse,
  type ClipperMode,
  type ClipperPdfBlobPayload,
} from './clipperCore';
import type { ExtractedPageResponse, FetchPdfBlobResponse } from './content';

export type BackgroundRequest =
  | { type: 'GET_CONFIG' }
  | { type: 'SAVE_CONFIG'; config: ClipperConnectionConfig }
  | { type: 'CHECK_HEALTH'; config?: ClipperConnectionConfig }
  | { type: 'PREVIEW_ACTIVE_TAB' }
  | {
      type: 'CLIP_ACTIVE_TAB';
      mode: ClipperMode;
      includePdf?: boolean;
      note?: string;
      highlightColor?: string;
      tags?: string[];
      collectionId?: string;
      councilId?: string;
    };

const STORAGE_KEY = 'council_clipper_config';
const MAX_PDF_BYTES = 25 * 1024 * 1024;

export async function loadConnectionConfig(
  chromeApi: ChromeExtensionApi,
): Promise<ClipperConnectionConfig> {
  const stored = await chromeApi.storage.local.get(STORAGE_KEY);
  const raw = stored[STORAGE_KEY] as Partial<ClipperConnectionConfig> | undefined;
  const endpoint =
    typeof raw?.endpoint === 'string' && isLoopbackEndpoint(raw.endpoint)
      ? raw.endpoint.trim()
      : DEFAULT_COUNCIL_ENDPOINT;
  const token = typeof raw?.token === 'string' && raw.token.trim() ? raw.token.trim() : undefined;
  return { endpoint, token };
}

export async function saveConnectionConfig(
  chromeApi: ChromeExtensionApi,
  config: ClipperConnectionConfig,
): Promise<ClipperConnectionConfig> {
  if (!isLoopbackEndpoint(config.endpoint)) {
    throw new Error('Only loopback Council endpoints (127.0.0.1, localhost, ::1) are allowed.');
  }
  const normalized: ClipperConnectionConfig = {
    endpoint: config.endpoint.trim(),
    token: config.token?.trim() || undefined,
  };
  await chromeApi.storage.local.set({ [STORAGE_KEY]: normalized });
  return normalized;
}

async function getActiveTabId(chromeApi: ChromeExtensionApi): Promise<number> {
  const tabs = await chromeApi.tabs.query({ active: true, currentWindow: true });
  const tabId = tabs[0]?.id;
  if (typeof tabId !== 'number') {
    throw new Error('No active browser tab found.');
  }
  return tabId;
}

async function requestTabExtraction(
  chromeApi: ChromeExtensionApi,
  tabId: number,
): Promise<ExtractedPageResponse> {
  try {
    const res = await chromeApi.tabs.sendMessage<ExtractedPageResponse>(tabId, {
      type: 'EXTRACT_PAGE_DATA',
    });
    if (res?.ok) return res;
  } catch {
    await chromeApi.scripting.executeScript({
      target: { tabId },
      files: ['content.js'],
    });
  }
  const retry = await chromeApi.tabs.sendMessage<ExtractedPageResponse>(tabId, {
    type: 'EXTRACT_PAGE_DATA',
  });
  if (!retry?.ok) {
    throw new Error('Unable to extract page metadata from active tab.');
  }
  return retry;
}

async function fetchPdfFallbackFromBackground(
  pdfUrl: string,
  title: string,
): Promise<ClipperPdfBlobPayload | undefined> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(pdfUrl);
  } catch {
    return undefined;
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') return undefined;
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), 20_000);
  let response: Response;
  try {
    response = await fetch(parsedUrl.toString(), { method: 'GET', credentials: 'include', signal: ctrl.signal });
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) return undefined;
  const contentLength = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_PDF_BYTES) return undefined;
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength === 0 || buffer.byteLength > MAX_PDF_BYTES) return undefined;
  const bytes = new Uint8Array(buffer);
  if (!hasPdfMagicHeader(bytes)) return undefined;
  return {
    filename: sanitizeClipFilename(title, '.pdf'),
    mimeType: 'application/pdf',
    base64: arrayBufferToBase64(bytes),
    byteLength: bytes.byteLength,
  };
}

async function capturePdfForTab(
  chromeApi: ChromeExtensionApi,
  tabId: number,
  pdfUrl: string,
  title: string,
): Promise<ClipperPdfBlobPayload | undefined> {
  try {
    const tabRes = await chromeApi.tabs.sendMessage<FetchPdfBlobResponse>(tabId, {
      type: 'FETCH_PDF_BLOB',
      pdfUrl,
      title,
      maxBytes: MAX_PDF_BYTES,
    });
    if (tabRes?.ok && tabRes.pdfBlob) {
      return tabRes.pdfBlob;
    }
  } catch {
    return fetchPdfFallbackFromBackground(pdfUrl, title).catch(() => undefined);
  }
  return fetchPdfFallbackFromBackground(pdfUrl, title).catch(() => undefined);
}

async function checkCouncilHealth(
  config: ClipperConnectionConfig,
): Promise<{ ok: boolean; health?: ClipperHealthResponse; error?: string }> {
  try {
    const req = buildClipperHealthRequest(config);
    const response = await fetch(req.url, { method: req.method, headers: req.headers });
    if (!response.ok) {
      return { ok: false, error: `Council health check returned HTTP ${response.status}.` };
    }
    const health = (await response.json()) as ClipperHealthResponse;
    return { ok: Boolean(health.ok), health };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to connect to local Council.',
    };
  }
}

async function handleBackgroundRequest(
  chromeApi: ChromeExtensionApi,
  request: BackgroundRequest,
): Promise<unknown> {
  if (request.type === 'GET_CONFIG') {
    const config = await loadConnectionConfig(chromeApi);
    return { ok: true, config };
  }

  if (request.type === 'SAVE_CONFIG') {
    const config = await saveConnectionConfig(chromeApi, request.config);
    return { ok: true, config };
  }

  if (request.type === 'CHECK_HEALTH') {
    const config = request.config ?? (await loadConnectionConfig(chromeApi));
    return checkCouncilHealth(config);
  }

  if (request.type === 'PREVIEW_ACTIVE_TAB') {
    const tabId = await getActiveTabId(chromeApi);
    return requestTabExtraction(chromeApi, tabId);
  }

  if (request.type === 'CLIP_ACTIVE_TAB') {
    const config = await loadConnectionConfig(chromeApi);
    const tabId = await getActiveTabId(chromeApi);
    const extracted = await requestTabExtraction(chromeApi, tabId);

    let pdfBlob: ClipperPdfBlobPayload | undefined;
    if ((request.mode === 'pdf' || request.includePdf) && extracted.metadata.pdfUrl) {
      pdfBlob = await capturePdfForTab(
        chromeApi,
        tabId,
        extracted.metadata.pdfUrl,
        extracted.metadata.title,
      );
    }

    const effectiveMode: ClipperMode =
      request.mode === 'highlight'
        ? 'highlight'
        : pdfBlob
          ? 'pdf'
          : 'article';

    const payload = buildClipperIngestPayload({
      metadata: extracted.metadata,
      mode: effectiveMode,
      selectedText: extracted.input.selectedText,
      note: request.note,
      highlightColor: request.highlightColor,
      articleMarkdown: pdfBlob ? undefined : extracted.input.articleMarkdown,
      articleHtml: pdfBlob ? undefined : extracted.input.articleHtml,
      pdfBlob,
      tags: request.tags,
      collectionId: request.collectionId,
      councilId: request.councilId,
    });

    const ingestReq = buildClipperIngestRequest(payload, config);
    const response = await fetch(ingestReq.url, {
      method: ingestReq.method,
      headers: ingestReq.headers,
      body: ingestReq.body,
    });
    const body = (await response.json().catch(() => ({}))) as Partial<ClipperIngestResponse> & {
      error?: string;
    };
    if (!response.ok) {
      throw new Error(body.error || `Council ingest failed with HTTP ${response.status}.`);
    }
    return {
      ok: true,
      result: body as ClipperIngestResponse,
      capturedPdf: Boolean(pdfBlob),
    };
  }

  return { ok: false, error: 'Unsupported clipper message type.' };
}

function registerBackgroundListeners(): void {
  const chromeApi = getChromeApi();
  if (!chromeApi) return;

  chromeApi.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
    if (chromeApi.runtime.id && sender?.id !== chromeApi.runtime.id) {
      return false;
    }
    const request = rawMessage as BackgroundRequest | null;
    if (!request || typeof request !== 'object' || typeof request.type !== 'string') {
      return false;
    }
    if (
      sender?.tab &&
      (request.type === 'GET_CONFIG' || request.type === 'SAVE_CONFIG' || request.type === 'CHECK_HEALTH')
    ) {
      sendResponse({ ok: false, error: 'Unauthorized sender for privileged clipper configuration.' });
      return false;
    }
    void handleBackgroundRequest(chromeApi, request)
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : 'Clipper operation failed.',
        }),
      );
    return true;
  });
}

registerBackgroundListeners();
