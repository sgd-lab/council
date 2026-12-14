import { getChromeApi } from './chromeTypes';
import {
  DEFAULT_COUNCIL_ENDPOINT,
  isLoopbackEndpoint,
  type ClipperConnectionConfig,
  type ClipperHealthResponse,
  type ClipperIngestResponse,
  type ClipperMode,
} from './clipperCore';
import type { ExtractedPageResponse } from './content';

interface HealthCheckMessageResponse {
  ok: boolean;
  health?: ClipperHealthResponse;
  error?: string;
}

interface ConfigMessageResponse {
  ok: boolean;
  config?: ClipperConnectionConfig;
  error?: string;
}

interface ClipMessageResponse {
  ok: boolean;
  result?: ClipperIngestResponse;
  capturedPdf?: boolean;
  error?: string;
}

function getEl<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function setFeedback(text: string, kind: 'ok' | 'err' | ''): void {
  const el = getEl<HTMLDivElement>('feedback');
  if (!el) return;
  el.textContent = text;
  el.className = kind ? `feedback ${kind}` : 'feedback';
}

function parseTagsInput(raw: string): string[] {
  return raw
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

function renderMetadataPreview(preview: ExtractedPageResponse): void {
  const titleEl = getEl<HTMLParagraphElement>('doc-title');
  const metaEl = getEl<HTMLParagraphElement>('doc-meta');
  const badgesEl = getEl<HTMLDivElement>('doc-badges');
  const quoteEl = getEl<HTMLDivElement>('quote-preview');
  const clipHighlightBtn = getEl<HTMLButtonElement>('clip-highlight-btn');

  const { metadata, input } = preview;
  if (titleEl) titleEl.textContent = metadata.title;

  if (metaEl) {
    const parts: string[] = [];
    if (metadata.authors.length > 0) {
      parts.push(metadata.authors.slice(0, 3).join(', '));
    }
    if (metadata.year) parts.push(String(metadata.year));
    if (metadata.venue) parts.push(metadata.venue);
    metaEl.textContent = parts.join(' · ') || metadata.url;
  }

  if (badgesEl) {
    badgesEl.innerHTML = '';
    const labels: string[] = [];
    if (metadata.doi) labels.push(`DOI: ${metadata.doi}`);
    if (metadata.arxivId) labels.push(`arXiv: ${metadata.arxivId}`);
    if (metadata.pmid) labels.push(`PMID: ${metadata.pmid}`);
    if (metadata.pdfUrl) labels.push('PDF Detected');
    labels.push(metadata.sourceType.toUpperCase());
    for (const label of labels) {
      const span = document.createElement('span');
      span.className = 'badge';
      span.textContent = label;
      badgesEl.appendChild(span);
    }
  }

  const quote = input.selectedText?.trim() || '';
  if (quoteEl) {
    if (quote) {
      quoteEl.hidden = false;
      quoteEl.textContent = `"${quote.slice(0, 220)}"`;
    } else {
      quoteEl.hidden = true;
    }
  }
  if (clipHighlightBtn) {
    clipHighlightBtn.disabled = !quote;
  }
}

async function refreshHealthStatus(): Promise<void> {
  const chromeApi = getChromeApi();
  const pill = getEl<HTMLSpanElement>('health-pill');
  if (!chromeApi || !pill) return;

  const res = await chromeApi.runtime.sendMessage<HealthCheckMessageResponse>({
    type: 'CHECK_HEALTH',
  });
  if (res?.ok && res.health) {
    pill.textContent = `Council v${res.health.version}`;
    pill.className = 'status-pill online';
  } else {
    pill.textContent = 'Offline';
    pill.className = 'status-pill offline';
  }
}

async function triggerClip(mode: ClipperMode): Promise<void> {
  const chromeApi = getChromeApi();
  if (!chromeApi) return;

  const saveBtn = getEl<HTMLButtonElement>('save-library-btn');
  const highlightBtn = getEl<HTMLButtonElement>('clip-highlight-btn');
  const tagsInput = getEl<HTMLInputElement>('tags-input');
  const noteInput = getEl<HTMLTextAreaElement>('note-input');

  if (saveBtn) saveBtn.disabled = true;
  if (highlightBtn) highlightBtn.disabled = true;
  setFeedback(mode === 'highlight' ? 'Clipping highlight...' : 'Saving to Council Library...', '');

  try {
    const res = await chromeApi.runtime.sendMessage<ClipMessageResponse>({
      type: 'CLIP_ACTIVE_TAB',
      mode,
      includePdf: mode !== 'highlight',
      note: noteInput?.value.trim() || undefined,
      tags: parseTagsInput(tagsInput?.value || ''),
    });
    if (!res?.ok || !res.result) {
      setFeedback(res?.error || 'Failed to clip page.', 'err');
      return;
    }
    const statusLabel = res.result.deduplicated ? 'Updated existing item' : 'Saved to Library';
    const pdfSuffix = res.capturedPdf ? ' (PDF captured)' : '';
    const annSuffix = res.result.annotationId ? ' + highlight' : '';
    setFeedback(`${statusLabel}${pdfSuffix}${annSuffix}.`, 'ok');
  } catch (err) {
    setFeedback(err instanceof Error ? err.message : 'Failed to clip page.', 'err');
  } finally {
    if (saveBtn) saveBtn.disabled = false;
    if (highlightBtn) highlightBtn.disabled = false;
  }
}

export async function initPopup(): Promise<void> {
  const chromeApi = getChromeApi();
  if (!chromeApi || typeof document === 'undefined') return;

  const endpointInput = getEl<HTMLInputElement>('endpoint-input');
  const tokenInput = getEl<HTMLInputElement>('token-input');

  const cfgRes = await chromeApi.runtime.sendMessage<ConfigMessageResponse>({
    type: 'GET_CONFIG',
  });
  if (cfgRes?.ok && cfgRes.config) {
    if (endpointInput) endpointInput.value = cfgRes.config.endpoint || DEFAULT_COUNCIL_ENDPOINT;
    if (tokenInput) tokenInput.value = cfgRes.config.token || '';
  }

  void refreshHealthStatus();

  try {
    const preview = await chromeApi.runtime.sendMessage<ExtractedPageResponse>({
      type: 'PREVIEW_ACTIVE_TAB',
    });
    if (preview?.ok) {
      renderMetadataPreview(preview);
    }
  } catch (err) {
    setFeedback(err instanceof Error ? err.message : 'Unable to inspect tab.', 'err');
  }

  getEl<HTMLButtonElement>('save-library-btn')?.addEventListener('click', () => {
    void triggerClip('pdf');
  });

  getEl<HTMLButtonElement>('clip-highlight-btn')?.addEventListener('click', () => {
    void triggerClip('highlight');
  });

  getEl<HTMLButtonElement>('save-config-btn')?.addEventListener('click', () => {
    const endpoint = endpointInput?.value.trim() || DEFAULT_COUNCIL_ENDPOINT;
    const token = tokenInput?.value.trim() || undefined;
    if (!isLoopbackEndpoint(endpoint)) {
      setFeedback('Endpoint must be a loopback address (127.0.0.1, localhost, or ::1).', 'err');
      return;
    }
    void chromeApi.runtime
      .sendMessage<ConfigMessageResponse>({
        type: 'SAVE_CONFIG',
        config: { endpoint, token },
      })
      .then((res) => {
        if (res?.ok) {
          setFeedback('Connection settings saved.', 'ok');
          void refreshHealthStatus();
        } else {
          setFeedback(res?.error || 'Unable to save settings.', 'err');
        }
      });
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    void initPopup();
  });
}
